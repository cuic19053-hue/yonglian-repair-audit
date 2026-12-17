"""Recalculate replay exports without loading app code, fixtures or its totals."""
import argparse
import csv
import hashlib
from io import StringIO
from zipfile import ZipFile
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
import re


def rounded(value):
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def verify_csv(folder, sample):
    with (folder / f"{sample}.csv").open(encoding="utf-8-sig", newline="") as source:
        rows = list(csv.DictReader(source))
    expected_matches = {"A": {1: 2, 11: 13}, "B": {1: 3, 2: 4, 5: 7}}[sample]
    assert len(rows) == {"A": 12, "B": 6}[sample]
    assert len({row["维修单来源"] for row in rows}) == len(rows)
    code = rows[0]["复核号"]
    assert re.fullmatch(r"FH-[0-9A-F]{16}", code)
    assert all(row["复核号"] == code and not row["历史复算"] for row in rows)
    assert all(not row[key] for row in rows for key in ("关联车辆", "维修单日期", "车档来源"))
    handoff = (folder / f"{sample}.txt").read_text(encoding="utf-8-sig")
    assert f"复核号 {code}" in handoff
    if rows[0]["回函原件标识"]:
        request = (folder / "request.csv").read_text(encoding="utf-8-sig")
        assert all(key not in request for key in (code, "复核号", "关联车辆", "维修单日期", "合同单价"))
    for key in ("维修原件标识", "合同原件标识"):
        assert len({row[key] for row in rows}) == 1
        assert re.fullmatch("[a-f0-9]{64}", rows[0][key])
    first = latest = Decimal(0)
    tax_totals = {}
    for i, row in enumerate(rows, 1):
        assert int(row["明细序号"]) == i
        assert row["维修单来源"] == f"模拟{sample}-报价.csv 第{i+1}行"
        assert "不代表已节省" in row["复算说明"]
        if i not in expected_matches:
            assert row["核对结果"] in ("待复核", "规格待核", "目录外")
            assert row["依据"]
            for key in ("匹配合同来源", "匹配合同单价", "原单价差", "已匹配超价差额", "首次算式",
                        "维修方复报单价", "复报后本行超价", "最新核对单价", "最新差额", "最新算式",
                        "差额变化_最新减首次", "未核实超价差额"):
                assert row[key] == "", (i, key)
            continue
        assert row["匹配合同来源"] == f"模拟{sample}-价目.csv 第{expected_matches[i]}行"
        assert row["合同编号"] and row["配件名称"] in (row["合同配件名"], row["合同别名"])
        assert row["规格"] == row["合同规格"] and row["单位"] == row["合同单位"]
        tax = row["报价税口径"]
        assert tax == row["合同税口径"] and tax in ("含税", "未税")
        start, end = map(date.fromisoformat, row["合同有效期"].split(" 至 "))
        assert start <= date.fromisoformat(row["核价基准日"]) <= end
        qty = Decimal(row["数量"])
        unit = Decimal(row["维修单价"])
        contract = Decimal(row["匹配合同单价"])
        assert qty > 0 and rounded(qty * unit) == Decimal(row["原单行金额"])
        assert unit - contract == Decimal(row["原单价差"])
        revised = Decimal(row["维修方复报单价"] or row["维修单价"])
        original = rounded(qty * max(Decimal(0), unit - contract))
        current = rounded(qty * max(Decimal(0), revised - contract))
        assert Decimal(row["已匹配超价差额"]) == original
        assert Decimal(row["最新核对单价"]) == revised and Decimal(row["最新差额"]) == current
        assert Decimal(row["差额变化_最新减首次"]) == current - original
        assert row["首次算式"].endswith(f"= ¥{original:.2f}")
        assert row["最新算式"].endswith(f"= ¥{current:.2f}")
        if unit > contract:
            assert row["核对结果"] == "超合同价" and Decimal(row["未核实超价差额"]) == current
        else:
            assert row["核对结果"] == "符合合同价" and not row["未核实超价差额"]
        if sample == "A" and i == 1:
            assert (unit, contract, qty, revised) == (520, 480, 2, 490)
            assert Decimal(row["复报后本行超价"]) == current
            assert "R-02" in row["复报出处"] and row["复报出处"] in row["复报记录"]
        else:
            assert not row["维修方复报单价"] and not row["复报后本行超价"]
        first += original
        latest += current
        tax_totals[tax] = tax_totals.get(tax, Decimal(0)) + current
    if sample == "A":
        assert (first, latest) == (80, 20)
        assert "已过期" in rows[10]["合同候选与排除依据"]
        assert "第5行" in rows[3]["待核对合同候选"] and "第6行" in rows[3]["待核对合同候选"]
    else:
        assert first == latest == Decimal("23.34")
        assert tax_totals == {"含税": Decimal("0.01"), "未税": Decimal("23.33")}
    print(f"{sample}: {len(expected_matches)} matched / {len(rows)} rows, {first:.2f} -> {latest:.2f}")
    return rows


def verify_pdf(folder, sample, rows):
    import fitz  # Optional, only for the print check.

    with fitz.open(folder / f"{sample}.pdf") as pdf:
        pages = ["".join(page.get_text().split()) for page in pdf]
    for number, page in enumerate(pages, 1):
        assert f"{number}/{len(pages)}" in page and "维修单原行" in page
        assert "SS02/全单/复核号" + rows[0]["复核号"] + "/人工复核" in page
    for role, scope in (("offline", "全单"), ("exceptions", "仅异常")):
        with fitz.open(folder / f"{sample}-{role}.pdf") as pdf:
            other = ["".join(page.get_text().split()) for page in pdf]
        assert other
        for number, page in enumerate(other, 1):
            assert f"{number}/{len(other)}" in page
            assert f"SS02/{scope}/复核号" + rows[0]["复核号"] + "/人工复核" in page
        for row in rows:
            key = "明细" + row["明细序号"] + row["配件名称"]
            included = scope == "全单" or row["核对结果"] != "符合合同价"
            assert "".join(other).count(key) == int(included)
    text = "".join(pages)
    assert "复核号" + rows[0]["复核号"] in text
    assert "车辆维修全单复核表" in text and "定位明细" not in text and "不代表已节省" in text
    for key in ("维修原件标识", "合同原件标识"):
        assert rows[0][key][:12] in text
    for row in rows:
        marker = "明细" + row["明细序号"] + row["配件名称"]
        assert text.count(marker) == 1
        page = next(p for p in pages if marker in p)
        assert row["维修单来源"].replace(" ", "") in page
        if row["匹配合同来源"]:
            assert row["匹配合同来源"].replace(" ", "") in page
            assert row["合同编号"] in page
        else:
            assert "".join(row["依据"].split()) in page
    if sample == "A":
        assert "¥520.00−合同价¥480.00）×2=¥80.00" in text
        assert "¥490.00−¥480.00）×2=¥20.00" in text
        assert "R-02" in text and "第3行" in text and "已过期" in text
    else:
        assert "未税¥23.33" in text and "含税¥0.01" in text
    print(f"{sample}: PDF, {len(pages)} pages, all rows present")


def verify_zip(folder, sample, rows):
    def records(raw):
        return list(csv.DictReader(StringIO(raw.decode("utf-8-sig"))))

    with ZipFile(folder / f"{sample}.zip") as package:
        assert package.testzip() is None
        names = package.namelist()
        manifest = package.read("SHA256SUMS.txt").decode().splitlines()
        assert len(names) == len(set(names)) == len(manifest) + 1
        assert {line[66:] for line in manifest} == set(names) - {"SHA256SUMS.txt"}
        for line in manifest:
            sha, path = line.split("  ", 1)
            assert sha == hashlib.sha256(package.read(path)).hexdigest()
        assert package.read("核价明细.csv") == (folder / f"{sample}.csv").read_bytes()
        report = package.read("全单复核表.html").decode("utf-8")
        assert "<script" not in report.lower() and "车辆维修全单复核表" in report
        index = records(package.read("原件索引.csv"))
        code = rows[0]["复核号"]
        assert code in report and code in package.read("先读我.txt").decode("utf-8-sig")
        assert all(item["复核号"] == code and not item["历史版本"] for item in index)
        assert len(index) == (3 if rows[0]["回函原件标识"] else 2)
        originals = {}
        for item in index:
            data = package.read(item["包内路径"])
            assert hashlib.sha256(data).hexdigest() == item["文件内容SHA256"]
            assert int(item["字节数"]) == len(data)
            originals[item["原件标识"]] = records(data)
        # All replay sources have one header, no physical blank rows.
        def locate(row, ref, source):
            line = int(re.search(r" 第(\d+)行", row[source])[1])
            return originals[row[ref]][line - 2]

        for row in rows:
            q = locate(row, "维修原件标识", "维修单来源")
            assert q["配件名称"] == row["配件名称"] and q["规格"] == row["规格"]
            assert Decimal(q["维修单价"]) == Decimal(row["维修单价"])
            if row["匹配合同来源"]:
                c = locate(row, "合同原件标识", "匹配合同来源")
                assert c["合同编号"] == row["合同编号"]
                assert Decimal(c["合同单价"]) == Decimal(row["匹配合同单价"])
            if row["回函原件标识"]:
                response = locate(row, "回函原件标识", "回函与补证")
                assert response["配件名称"] == row["配件名称"]
                assert response["明细序号"] == row["明细序号"]
                assert response["回函编号"] == "R-02"
                if response["复报单价"]:
                    assert row["最新复报原件标识"] == row["回函原件标识"]
                    assert response["复报单价"] == row["维修方复报单价"]
                else:
                    assert response["补充说明"] in row["回函与补证"]
        print(f"{sample}: ZIP, {len(index)} originals, {len(manifest)} hashes, references checked")


def verify_long_print(folder):
    import fitz
    code = "".join((folder / "long-code.txt").read_text(encoding="utf-8").split())
    assert re.fullmatch("复核号FH-[0-9A-F]{16}", code)
    with fitz.open(folder / "long.pdf") as pdf:
        pages = ["".join(page.get_text().split()) for page in pdf]
    seen = []
    for number, page in enumerate(pages, 1):
        assert f"{number}/{len(pages)}" in page and code in page
        numbers = re.findall(r"明细(\d+)模拟配件\1超合同价", page)
        assert numbers, (number, page[:160])
        for item in numbers:
            line = int(item) + 1
            assert f"模拟长报价.csv第{line}行" in page
            assert f"模拟长价目.csv第{line}行" in page
            seen.append(int(item))
    assert seen == list(range(1, 121))
    print(f"Long print: {len(pages)} pages, {len(seen)} rows, all paired with both originals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path, nargs="?", default=Path("test-results/ss02-1217/current"))
    parser.add_argument("--pdf", action="store_true")
    parser.add_argument("--zip", action="store_true")
    parser.add_argument("--long-only", action="store_true")
    args = parser.parse_args()
    if not __debug__:
        parser.error("Use Python with assertions enabled")
    if args.long_only:
        verify_long_print(args.folder)
        parser.exit()
    for label in "AB":
        data = verify_csv(args.folder, label)
        if args.pdf:
            verify_pdf(args.folder, label, data)
        if args.zip:
            verify_zip(args.folder, label, data)
