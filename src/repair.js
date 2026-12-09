import { auditRepair, demoRepairs, demoContract } from "./repair-audit.js";
import { createRepairImport } from "./repair-import.js";
import Papa from "papaparse";
import { sampleReceipt } from "./repair-sample.js";

const $ = (id) => document.getElementById(id);
const labels = {
  over: "超合同价",
  ok: "符合合同价",
  spec: "规格待核",
  outside: "目录外",
  review: "待复核",
};
const money = (value) =>
  typeof value === "number" && Number.isFinite(value)
    ? "¥" +
      value.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    : "待核";
const isPending = (row) => ["spec", "outside", "review"].includes(row.status);
function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function badge(status) {
  const n = node("b", labels[status], "flag");
  n.dataset.status = status;
  return n;
}
function fields(pairs) {
  const dl = node("dl");
  for (const [label, value] of pairs)
    dl.append(node("dt", label), node("dd", value));
  return dl;
}
let repairs = [],
  catalog = [],
  audits = [],
  selected = -1,
  filter = "all",
  photoUrl = null;
function showRow() {
  const row = repairs[selected],
    result = audits[selected];
  $("detail").hidden = !row;
  $("empty").hidden = Boolean(row);
  $("detail-title").textContent = row ? row.name || "未读出配件名" : "配件核对";
  $("detail-state").replaceChildren(...(result ? [badge(result.status)] : []));
  if (!row) return;
  $("repair-row").replaceChildren(
    node("p", row.name, "doc-name"),
    fields([
      ["规格", row.spec || "待核"],
      ["数量", row.qty == null ? "待核" : `${row.qty} ${row.unit}`.trim()],
      ["维修单价", money(row.price)],
    ]),
    node("p", row.source, "source"),
  );
  $("repair-image").hidden = !photoUrl;
  if (photoUrl && $("photo").getAttribute("src") !== photoUrl)
    $("photo").src = photoUrl;
  if (!photoUrl) $("photo").removeAttribute("src");
  const box = row.bbox;
  $("photo-mark").hidden = !photoUrl || !box;
  if (box)
    Object.assign($("photo-mark").style, {
      left: box.x * 100 + "%",
      top: box.y * 100 + "%",
      width: box.w * 100 + "%",
      height: box.h * 100 + "%",
    });
  const targets = result.match ? [result.match] : result.candidates || [];
  $("contract-row").replaceChildren();
  if (!targets.length)
    $("contract-row").append(
      node("p", "没有可用于本行比价的合同条目", "doc-note"),
    );
  for (const item of targets) {
    const section = node("div", null, "candidate");
    section.append(
      node("p", item.name, "doc-name"),
      fields([
        ["合同规格", item.spec || "未列"],
        ["计价单位", item.unit],
        ["合同单价", money(item.price)],
      ]),
      node("p", item.source, "source"),
    );
    $("contract-row").append(section);
  }
  $("finding-title").textContent = labels[result.status];
  $("finding").textContent = result.reason;
  $("finding").parentElement.dataset.status = result.status;
  $("formula").textContent =
    result.status === "over"
      ? `（${money(row.price)} − ${money(result.match.price)}）× ${row.qty} = ${money(result.excess)}`
      : "";
}
function drawList() {
  const fragment = document.createDocumentFragment();
  const visible = [];
  audits.forEach((result, i) => {
    if (
      filter === "all" ||
      (filter === "over" && result.status === "over") ||
      (filter === "pending" && isPending(result))
    )
      visible.push(i);
  });
  if (!visible.includes(selected)) selected = visible[0] ?? -1;
  for (const i of visible) {
    const row = repairs[i],
      b = node("button", null, "item");
    b.setAttribute("aria-pressed", String(i === selected));
    const sub = node("small");
    sub.append(node("span", row.spec || "规格待核"), badge(audits[i].status));
    b.append(node("span", row.name || "待核配件"), sub);
    b.onclick = () => {
      selected = i;
      drawList();
    };
    fragment.append(b);
  }
  if (!visible.length)
    fragment.append(node("p", "没有符合筛选条件的明细。", "doc-note"));
  $("items").replaceChildren(fragment);
  for (const b of document.querySelectorAll("[data-filter]"))
    b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
  showRow();
}
function load({ repairRows, contractRows, sourceLabel, photoUrl: photo }) {
  const checked = auditRepair(repairRows, contractRows);
  repairs = repairRows;
  catalog = contractRows;
  audits = checked;
  photoUrl = photo || null;
  selected = audits.findIndex((item) => item.status === "over");
  filter = "all";
  $("source").textContent = sourceLabel + " · " + repairs.length + " 行";
  const totalCents = audits.reduce(
    (sum, item) =>
      sum + (item.status === "over" ? Math.round(item.excess * 100) : 0),
    0,
  );
  $("excess").textContent = Number.isSafeInteger(totalCents)
    ? money(totalCents / 100)
    : "需复算";
  $("over-count").textContent =
    audits.filter((x) => x.status === "over").length + " 项";
  $("review-count").textContent = audits.filter(isPending).length + " 项";
  $("ok-count").textContent =
    audits.filter((x) => x.status === "ok").length + " 项";
  drawList();
}
$("show-contract").onclick = () => {
  const result = audits[selected];
  const hits = result.match ? [result.match] : result.candidates;
  const sourceKeys = new Set(hits?.map((r) => r.source));
  $("catalog-rows").replaceChildren(
    ...catalog.map((r) => {
      const div = node("div");
      if (sourceKeys.has(r.source)) div.className = "highlight";
      div.append(
        node("b", r.name + " · " + r.spec),
        node("strong", money(r.price) + " / " + r.unit),
        node("small", r.source),
      );
      return div;
    }),
  );
  $("catalog").showModal();
  $("catalog-rows")
    .querySelector(".highlight")
    ?.scrollIntoView({ block: "nearest" });
};
$("catalog-close").onclick = () => $("catalog").close();
for (const b of document.querySelectorAll("[data-filter]"))
  b.onclick = () => {
    filter = b.dataset.filter;
    drawList();
  };
const sampleImage = sampleReceipt(demoRepairs);
function demo() {
  load({
    repairRows: demoRepairs,
    contractRows: demoContract,
    sourceLabel: "模拟维修单",
    photoUrl: sampleImage,
  });
}
$("photo-frame").onclick = () => {
  if (!photoUrl) return;
  $("large-photo").src = photoUrl;
  $("photo-title").textContent =
    photoUrl === sampleImage ? "模拟维修报价单" : "上传的维修单原图";
  $("sample-download").hidden = photoUrl !== sampleImage;
  $("sample-download").href = sampleImage;
  const box = repairs[selected]?.bbox;
  $("large-mark").hidden = !box;
  if (box)
    Object.assign($("large-mark").style, {
      left: box.x * 100 + "%",
      top: box.y * 100 + "%",
      width: box.w * 100 + "%",
      height: box.h * 100 + "%",
    });
  $("photo-detail").showModal();
};
$("close-photo").onclick = () => $("photo-detail").close();
$("export-audit").onclick = () => {
  const rows = audits.map((result, i) => {
    const row = repairs[i];
    return {
      核对结果: labels[result.status],
      配件名称: row.name, 规格: row.spec, 单位: row.unit, 数量: row.qty,
      维修单价: row.price, 匹配合同单价: result.match?.price ?? "",
      已匹配超价差额: result.excess ?? "", 依据: result.reason,
      维修单来源: row.source, 匹配合同来源: result.match?.source ?? "",
      待核对合同候选: result.match ? "" : result.candidates.map(item => item.source).join(" / "),
    };
  });
  const csv = Papa.unparse(rows, { escapeFormulae: true });
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { download: "维修配件核价明细.csv", href: url });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$("sample").onclick = demo;
createRepairImport({ onApply: load });
demo();
