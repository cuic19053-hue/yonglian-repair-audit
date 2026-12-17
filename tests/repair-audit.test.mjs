import test from "node:test";
import assert from "node:assert/strict";
import {
  auditRepair, parseRepairTable, parseContractTable, demoRepairs, demoContract,
} from "../src/repair-audit.js";

const repairHeader = ["配件名称", "规格", "单位", "数量", "维修单价"];
const contractHeader = ["配件名称", "规格", "单位", "合同单价", "别名"];
const rawQuote = { name: "蓄电池", spec: "A-01", unit: "块", qty: 2, price: 520, source: "报价 第2行" };
const rawRate = { name: "蓄电池", spec: "A-01", unit: "块", price: 480, aliases: ["主电池"], source: "合同 第2行" };
const quote = { ...rawQuote, asOf: "2026-11-24", tax: "含税" };
const rate = { ...rawRate, start: "2026-01-01", end: "2026-12-31", tax: "含税" };
const check = (changes = {}, contracts = [rate]) => auditRepair([{ ...quote, ...changes }], contracts)[0];

function uncertain(result, status, candidates) {
  assert.equal(result.status, status, result.reason);
  assert.ok(result.reason.trim());
  assert.equal(result.match, null);
  assert.equal(result.unitDelta, null);
  assert.equal(result.excess, null);
  assert.equal(result.candidates.length, candidates.length);
  candidates.forEach((row, index) => assert.equal(result.candidates[index], row));
}

test("one synthetic social-service vehicle group demonstrates four outcomes and 80 yuan of confirmed excess", () => {
  const lines = auditRepair(demoRepairs, demoContract);
  assert.deepEqual(demoRepairs.map((row) => row.name), ["车辆启动蓄电池", "空气滤芯", "雨刷连杆", "刹车片"]);
  assert.deepEqual(demoContract.map((row) => row.name), ["车辆启动蓄电池", "空气滤芯", "制动衬片", "机油滤芯"]);
  assert.deepEqual(lines.map((row) => row.status), ["over", "spec", "outside", "ok"]);
  assert.deepEqual(lines.map((row) => row.excess), [80, null, null, 0]);
  assert.deepEqual([demoRepairs[0].price, lines[0].match.price, lines[0].unitDelta, demoRepairs[0].qty], [520, 480, 40, 2]);
  assert.equal(lines[0].match, demoContract[0]);
  assert.equal(demoRepairs[0].spec, "12V 60Ah");
  uncertain(lines[1], "spec", [demoContract[1]]);
  assert.deepEqual([demoRepairs[1].spec, demoContract[1].spec], ["AF-20", "AF-10"]);
  uncertain(lines[2], "outside", []);
  assert.equal(lines[3].match, demoContract[2]);
  assert.ok(lines[3].match.aliases.includes(demoRepairs[3].name));
  for (const row of [...demoRepairs, ...demoContract]) {
    assert.match(row.source, /合成示例-社会服务车辆-DEMO-SS02/);
    assert.match(row.source, /同一含税口径/);
  }
  for (const { bbox: { x, y, w, h } } of demoRepairs) {
    assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1 && y + h <= 1);
  }
});

test("UTF-8 CSV cells and typed XLSX cells yield the same items with physical row sources", () => {
  const [repair] = parseRepairTable([
    ["备注", "维修单价（元）", "\uFEFF 配件名称 ", "数量", "单位", "规格"],
    [null, null], [], ["", " 520.00 ", " 蓄电池 ", "02.00", "块", "A-01"],
  ], "报价.csv");
  assert.deepEqual(repair, { ...rawQuote, source: "报价.csv 第4行" });
  assert.deepEqual(parseRepairTable([repairHeader, ["蓄电池", "A-01", "块", 2, 520]], "报价.xlsx"), [
    { ...repair, source: "报价.xlsx 第2行" },
  ]);
  const [contract] = parseContractTable([
    contractHeader, [], ["蓄电池", "A-01", "块", 480, "主电池；备用件、乙,\n甲"],
  ], "合同.xlsx");
  assert.deepEqual(contract, { ...rawRate, aliases: ["主电池", "备用件", "乙", "甲"], source: "合同.xlsx 第3行" });
  uncertain(auditRepair([repair], [contract])[0], "review", [contract]);
  const supplemented = { ...rate, ...contract };
  assert.equal(auditRepair([{ ...quote, ...repair }], [supplemented])[0].match, supplemented);
  const noAliases = parseContractTable([contractHeader.slice(0, 4), ["蓄电池", 12, "块", "0.00"]], "合同.csv");
  assert.deepEqual(noAliases[0], { ...rawRate, spec: "12", price: 0, aliases: [], source: "合同.csv 第2行" });
});

test("missing, swapped and conflicting headers cannot silently select a price or quantity", () => {
  for (const [parse, header] of [[parseRepairTable, repairHeader], [parseContractTable, contractHeader]]) {
    for (const field of header.filter((field) => field !== "别名")) {
      assert.throws(() => parse([header.filter((key) => key !== field)], "明细.xlsx"), /明细\.xlsx.*缺少/);
    }
    assert.throws(() => parse([[...header, "单价"]], "明细.xlsx"), /重复/);
    assert.throws(() => parse([], "明细.xlsx"), /表头/);
    assert.throws(() => parse([header, "bad"], "明细.xlsx"), /明细.xlsx 第2行/);
    assert.throws(() => parse([header, [...header, "偏移"]], "明细.xlsx"), /明细.xlsx 第2行/);
    assert.throws(() => parse([header], " "), /来源/);
  }
  assert.throws(() => parseRepairTable([contractHeader], "合同.csv"), /数量.*维修单价/);
  assert.throws(() => parseContractTable([repairHeader], "维修.csv"), /合同单价/);
});

test("invalid numeric cells remain local to the physical row and cannot become valid after parsing", () => {
  const repairs = parseRepairTable([
    repairHeader, ["蓄电池", "A-01", "块", 1, "480.000000000000001"],
    ["主电池", "B-01", "块", "0.10000000000000001", 520],
  ], "维修.csv");
  assert.equal(repairs[0].price, null);
  assert.equal(repairs[1].qty, null);
  for (const line of auditRepair(repairs, [rate])) uncertain(line, "review", [rate]);
  const contracts = parseContractTable([contractHeader, ["蓄电池", "A-01", "块", false]], "合同.xlsx");
  uncertain(check({}, contracts), "review", contracts);
});

test("only explicit names and aliases match, with complete spec and unit evidence", () => {
  const other = { ...rate, spec: "B-01", source: "合同 第3行" };
  const competingName = { ...rate, name: "主电池", aliases: [], unit: "箱" };
  const accepted = check({ name: " 主电池 ", spec: "Ａ－０１" }, [other, rate, competingName]);
  assert.equal(accepted.status, "over");
  assert.equal(accepted.match, rate);
  assert.deepEqual(accepted.candidates, [rate]);
  uncertain(check({ name: "电池" }), "outside", []);
  uncertain(check({ name: "蓄电池组" }), "outside", []);
  uncertain(check({ spec: "A01" }, [rate, other]), "spec", [rate, other]);
  uncertain(check({ unit: "箱" }), "spec", [rate]);
  const highVoltage = { ...rate, spec: "5MV" };
  uncertain(check({ spec: "5mV" }, [highVoltage]), "spec", [highVoltage]);
});

test("duplicate or potentially conflicting contract lines retain every viable source for review", () => {
  for (const change of [{}, { price: 540 }, { spec: "" }, { unit: null }, { name: "电池总成", aliases: ["蓄电池"] }]) {
    const second = { ...rate, ...change, source: "合同 第3行" };
    uncertain(check({}, [rate, second]), "review", [rate, second]);
  }
  const unnamed = { ...rate, name: "" };
  uncertain(check({}, [rate, unnamed]), "review", [rate, unnamed]);
  for (const change of [{ spec: " " }, { unit: null }, { source: "" }, { price: -5 }]) {
    const invalid = { ...rate, ...change };
    uncertain(check({}, [invalid]), "review", [invalid]);
  }
  uncertain(check({}, []), "review", []);
  assert.deepEqual(auditRepair([], []), []);
});

test("duplicate quotes are reviewed on every occurrence, including canonical/alias pairs with different prices", () => {
  const another = { ...rate, spec: "B-01" };
  for (const name of [" 蓄电池 ", "主电池"]) {
    const [first, differentSpec, last] = auditRepair([
      quote, { ...quote, spec: "B-01", source: "报价 第3行" }, { ...quote, name, qty: 3, price: 550, source: "报价 第4行" },
    ], [rate, another]);
    uncertain(first, "review", [rate]);
    uncertain(last, "review", [rate]);
    assert.match(first.reason, /重复/);
    assert.equal(differentSpec.match, another);
    assert.equal(differentSpec.excess, 80);
  }
  for (const line of auditRepair([quote, quote], [{ ...rate, name: "其他", aliases: [] }]))
    uncertain(line, "review", []);
  const sharedAlias = { ...rate, name: "电源模块", source: "合同 第4行" };
  const [canonical, ambiguous] = auditRepair([quote, { ...quote, name: "主电池" }], [rate, sharedAlias]);
  uncertain(canonical, "review", [rate]);
  uncertain(ambiguous, "review", [rate, sharedAlias]);
});

test("unit deltas are signed and line excess rounds half up once in integer cents", () => {
  const cases = [
    [0.30, 0.29, "0.5", "over", 0.01, 0.01],
    [0.30, 0.29, "0.49", "over", 0.01, 0],
    ["0.30", "0.10", "5.025", "over", 0.20, 1.01],
    ["1.00", "0.00", "10.075", "over", 1, 10.08],
    ["1.23", "2.34", 3.75, "ok", -1.11, 0],
    ["0.00", 0, 2, "ok", 0, 0],
  ];
  for (const [price, contractPrice, qty, status, unitDelta, excess] of cases) {
    const line = check({ qty, price }, [{ ...rate, price: contractPrice }]);
    assert.deepEqual([line.status, line.unitDelta, line.excess], [status, unitDelta, excess]);
  }
});

test("incomplete identities, negative or imprecise decimals and unsafe monetary results go to review", () => {
  for (const field of ["name", "spec", "unit", "source"]) assert.equal(check({ [field]: " " }).status, "review");
  for (const invalid of [null, "", " ", true, -1, "12元", "0x10", NaN, Infinity, "1.000000000000000001", "1e999", "1e-999"]) {
    uncertain(check({ price: invalid }), "review", [rate]);
    uncertain(check({ qty: invalid }), "review", [rate]);
    const invalidContract = { ...rate, price: invalid };
    uncertain(check({}, [invalidContract]), "review", [invalidContract]);
  }
  uncertain(check({ price: 0.001 }), "review", [rate]);
  uncertain(check({ qty: 0 }), "review", [rate]);
  uncertain(check({ price: Number.MAX_SAFE_INTEGER }), "review", [rate]);
  uncertain(check({ qty: Number.MAX_SAFE_INTEGER }), "review", [rate]);
  const lowRate = { ...rate, price: 0.01 };
  uncertain(check({ price: 80000000000000 }, [lowRate]), "review", [lowRate]);
});

test("audit is repeatable on frozen rows and returns original evidence objects", () => {
  const contract = Object.freeze({ ...rate, aliases: Object.freeze(["主电池"]) });
  const contracts = Object.freeze([contract]);
  const bbox = Object.freeze({ x: 0.1, y: 0.2, w: 0.8, h: 0.1 });
  const repairs = Object.freeze([Object.freeze({ ...quote, bbox }), Object.freeze({ ...quote, spec: "C", source: "报价 第3行" })]);
  const first = auditRepair(repairs, contracts);
  const second = auditRepair(repairs, contracts);
  assert.deepEqual(first, second);
  assert.equal(first[0].match, contract);
  assert.equal(first[1].candidates[0], contract);
  assert.equal(repairs[0].bbox, bbox);
});
