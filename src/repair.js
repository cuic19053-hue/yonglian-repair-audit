import { archiveLabel, bindVehicleHistory, demoVehicle } from "./vehicle-history.js";
import { historyList } from "./workspace-history.js";
import { auditRepair, evaluateRequote, matchedExcessTotal, demoRepairs, demoContract } from "./repair-audit.js";
import { openWorkspace } from './workspace-store.js';
import { createRepairImport, asDataUrl } from "./repair-import.js";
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
    ? (value < 0 ? "−¥" : "¥") +
      Math.abs(value).toLocaleString("zh-CN", {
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
  followUps = [],
  selected = -1,
  filter = "all",
  searchTerms = [],
  searchIndex = [],
  totalExcess,
  photoUrl = null;
function showRow() {
  const row = repairs[selected],
    result = audits[selected];
  $("detail").hidden = !row;
  $("empty").hidden = Boolean(row);
  $("detail-title").textContent = row ? row.name || "未读出配件名" : "配件核对";
  $("detail-state").replaceChildren(...(result ? [badge(result.status)] : []));
  if (!row) return;
  $("part-meta").textContent = [`明细 ${selected + 1} / ${repairs.length}`, row.spec || "规格待核",
    row.qty == null ? "数量待核" : `${row.qty} ${row.unit}`.trim()].join(" · ");
  $("quoted-price").textContent = money(row.price);
  $("agreed-price").textContent = money(result.match?.price);
  $("unit-delta").textContent = result.match ? money(result.unitDelta) : "—";
  $("line-excess").textContent = result.match ? money(result.excess) : "—";
  document.querySelector(".comparison").dataset.status = result.status;
  $("finding").textContent = result.reason;
  const formula = $("formula");
  formula.hidden = !result.match;
  if (result.match) {
    formula.textContent = result.unitDelta < 0
      ? `每${row.unit}低于合同价 ${money(-result.unitDelta)}，本行超价差额为 ${money(result.excess)}`
      : `（${money(row.price)} − ${money(result.match.price)}）× ${row.qty} = ${money(result.excess)}`;
  } else {
    formula.textContent = "";
  }
  const record = followUps[selected];
  document.querySelector(".follow-fields").hidden = !record;
  showRequote();
  $("follow-status").value = record?.status ?? "待处置";
  $("follow-note").value = record?.note ?? "";
  $("follow-hint").textContent = record ? "处置状态和备注随核价明细一起导出。" : "本行符合合同价，无需处置。";
  $("contract-heading").textContent = !result.match && result.candidates?.length ? "候选合同条目 · 待核" : "合同价目依据";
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
  const targets = contractEvidence(result);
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
}

function currentRequote(i) {
  return evaluateRequote(audits[i], repairs[i].qty, followUps[i]?.revisedPrice);
}

function showRequote() {
  const result = audits[selected];
  $("requote-form").hidden = result.status !== "over";
  if (result.status !== "over") return;
  const quote = currentRequote(selected);
  $("requote-unit").textContent = repairs[selected].unit;
  $("requote-price").value = quote ? String(quote.price) : "";
  $("requote-price").setCustomValidity("");
  $("clear-requote").hidden = !quote;
  $("requote-result").textContent = quote
    ? "已登记 " + money(quote.price) + " / " + repairs[selected].unit + " · 复报后本行超价 " + money(quote.excess)
    : "收到维修方新报价后登记，可与首次报价对照。";
}

function latestQuoteSummary() {
  let count = 0;
  const latest = audits.map((result, i) => {
    const quote = currentRequote(i);
    if (!quote) return result;
    count++;
    return {status: "over", excess: quote.excess};
  });
  const total = matchedExcessTotal(latest);
  return count ? "已复报 " + count + " 行 · 按最新报价已匹配超价 " + (total === null ? "需复算" : money(total)) : "";
}

function refreshLatest() {
  const summary = latestQuoteSummary();
  for (const id of ["latest-total", "review-latest"]) {
    $(id).textContent = summary;
    $(id).hidden = !summary;
  }
}

$("requote-price").oninput = () => $("requote-price").setCustomValidity("");
$("requote-form").onsubmit = event => {
  event.preventDefault();
  const input = $("requote-price");
  const quote = evaluateRequote(audits[selected], repairs[selected].qty, input.value.trim());
  if (!quote) {
    input.setCustomValidity("请输入可精确到分的非负单价，且行金额须在可计算范围内。");
    input.reportValidity();
    return;
  }
  followUps[selected].revisedPrice = quote.price;
  showRequote();
  refreshLatest();
  save("登记维修方复报价");
};
$("clear-requote").onclick = () => {
  delete followUps[selected].revisedPrice;
  showRequote();
  refreshLatest();
  save("撤销维修方复报价");
};
function contractEvidence(result) {
  return result.match ? [result.match] : result.candidates || [];
}

function normalizeSearch(text) {
  return text.normalize("NFKC").toLowerCase().replace(/第\s*(\d+)\s*行/gu, "第$1行").trim();
}

function updateQuery(value) {
  $("line-query").value = value;
  searchTerms = normalizeSearch(value).split(/\s+/u).filter(Boolean);
  $("clear-query").hidden = !value;
}

function inFilter(i) {
  const statusMatches = filter === "all" || (filter === "pending" ? isPending(audits[i]) : audits[i].status === filter);
  return statusMatches && (!searchTerms.length || searchIndex[i].some(source => searchTerms.every(term => source.includes(term))));
}

$("line-query").oninput = event => {
  updateQuery(event.target.value);
  drawList();
  save("定位维修明细");
};
$("clear-query").onclick = () => {
  updateQuery("");
  drawList();
  save("清除明细搜索");
  $("line-query").focus();
};

function isOpen(record) {
  return record != null && record.status !== "已核实";
}

function nextOpen() {
  for (let step = 1; step < followUps.length; step++) {
    const i = (selected + step) % followUps.length;
    if (isOpen(followUps[i]) && (!searchTerms.length || inFilter(i))) return i;
  }
  return -1;
}

function updateQueue() {
  const count = followUps.filter(isOpen).length;
  $("remaining").textContent = `本单待处置 ${count} 项`;
  const next = $("next-open");
  next.disabled = nextOpen() < 0;
  next.textContent = !count ? "已无待处置项" : next.disabled ? (searchTerms.length ? "当前结果无其他待处置项" : "仅本行待处置") : "下一条待处置";
}

function itemButton(i) {
  return $("items").querySelector(`[data-row="${i}"]`);
}

function updateListRecord(button, record) {
  const status = button.querySelector(".item-status");
  status.textContent = record?.status ?? "无需处置";
  status.dataset.closed = String(record?.status === "已核实");
  const note = button.querySelector(".item-note");
  note.textContent = record?.note ?? "";
  note.hidden = !note.textContent.trim();
}

function selectRow(i) {
  itemButton(selected)?.setAttribute("aria-pressed", "false");
  selected = i;
  if (!inFilter(i)) {
    filter = "all";
    drawList();
  } else {
    itemButton(i)?.setAttribute("aria-pressed", "true");
    showRow();
    updateQueue();
  }
  save("选择维修明细");
  const mobile = matchMedia("(max-width: 760px)").matches;
  const priceBox = $("quoted-price").getBoundingClientRect();
  if (mobile) $("detail-title").focus({ preventScroll: true });
  if (mobile || priceBox.top < 0 || priceBox.bottom > window.innerHeight)
    document.querySelector(".proof").scrollIntoView({ block: "start" });
}

function drawList() {
  const fragment = document.createDocumentFragment();
  let first = -1;
  repairs.forEach((row, i) => {
    if (!inFilter(i)) return;
    if (first === -1) first = i;
    const button = node("button", null, "item");
    button.dataset.row = i;
    const heading = node("span", null, "item-heading");
    heading.append(node("strong", row.name || "待核配件"), badge(audits[i].status));
    const sub = node("small");
    sub.append(node("span", row.spec || "规格待核"), node("span", null, "item-status"));
    if (audits[i].status === "over") {
      sub.prepend(node("b", "+" + money(audits[i].excess), "item-excess"));
    }
    button.append(heading, sub, node("span", null, "item-note"));
    updateListRecord(button, followUps[i]);
    button.onclick = () => selectRow(i);
    fragment.append(button);
  });
  if (selected < 0 || !inFilter(selected)) selected = first;
  $("result-count").textContent = fragment.childElementCount + " / " + repairs.length + " 行";
  if (first < 0) fragment.append(node("p", "当前筛选为 0 项", "doc-note list-empty"));
  $("items").replaceChildren(fragment);
  for (const button of $("items").querySelectorAll(".item"))
    button.setAttribute("aria-pressed", String(Number(button.dataset.row) === selected));
  for (const b of document.querySelectorAll("[data-filter]"))
    b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
  for (const b of document.querySelectorAll("[data-summary-filter]"))
    b.setAttribute("aria-pressed", String(b.dataset.summaryFilter === filter));
  if (selected < 0) {
    $("part-meta").textContent = "";
    $("back-to-items").hidden = true;
  } else {
    $("back-to-items").hidden = false;
  }
  showRow();
  updateQueue();
}

$("follow-status").onchange = (event) => {
  const record = followUps[selected];
  if (!record) return;
  record.status = event.target.value;
  save("更新处置状态");
  updateListRecord(itemButton(selected), record);
  updateQueue();
};
$("follow-note").oninput = (event) => {
  const record = followUps[selected];
  if (!record) return;
  record.note = event.target.value;
  save("填写跟进备注");
  updateListRecord(itemButton(selected), record);
};
$("next-open").onclick = () => {
  const next = nextOpen();
  if (next >= 0) selectRow(next);
};
$("clear-filter").onclick = () => {
  updateQuery("");
  filter = "all";
  drawList();
  save("清除明细筛选");
  itemButton(selected)?.focus();
};
$("back-to-items").onclick = () => {
  itemButton(selected)?.focus({ preventScroll: true });
  itemButton(selected)?.scrollIntoView({ block: "center" });
};
let documentLabel, activeOriginals = {}, photoKind, vehicle;
function load({ repairRows, contractRows, sourceLabel, photoUrl: photo, originals = {}, vehicle: linkedVehicle, view = {} }) {
  const checked = auditRepair(repairRows, contractRows);
  repairs = repairRows;
  catalog = contractRows;
  audits = checked;
  // Match the filename and row number against the same piece of evidence.
  searchIndex = repairs.map((row, i) =>
    [row, ...contractEvidence(checked[i])].map(item =>
      normalizeSearch([row.name, row.spec, item.name, item.spec, item.source].join(" "))));

  updateQuery(typeof view.query === "string" ? view.query : "");
  // The import order is stable within a document, including duplicate part names.
  followUps = checked.map(result => result.status === "ok" ? null : { status: "待处置", note: "" });
  activeOriginals = originals;
  documentLabel = sourceLabel;
  vehicle = linkedVehicle ?? (photo === sampleImage ? demoVehicle : null);
  $("vehicle-strip").hidden = !vehicle;
  $("vehicle-info").textContent = vehicle ? vehicle.code + " · " + vehicle.date : "";
  photoKind = view.photoKind ?? (photo === sampleImage ? "sample" : photo ? "original" : null);
  photoUrl = photo || null;
  selected = audits.findIndex((item) => item.status === "over");
  if (Number.isInteger(view.selected) && view.selected >= -1 && view.selected < repairs.length)
    selected = view.selected;
  filter = ["over", "pending", "ok"].includes(view.filter) ? view.filter : "all";
  followUps = followUps.map((record, index) => record && (view.followUps?.[index] || record));
  drawOriginals();
  $("source").textContent = sourceLabel + " · " + repairs.length + " 行";
  totalExcess = matchedExcessTotal(audits);
  refreshLatest();
  $("excess").textContent = totalExcess === null ? "需复算" : money(totalExcess);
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
    save("筛选维修明细");
  };
for (const button of document.querySelectorAll("[data-summary-filter]")) {
  button.onclick = () => {
    updateQuery("");
    filter = button.dataset.summaryFilter;
    drawList();
    $("audit-lines").focus();
    save("按整单核价结果定位明细");
  };
}
const sampleImage = sampleReceipt(demoRepairs, demoVehicle);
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
  const viewport = document.querySelector(".photo-viewport");
  viewport.classList.remove("zoomed");
  $("photo-zoom").setAttribute("aria-pressed", "false");
  $("photo-zoom").textContent = "放大原图";
  $("photo-detail").showModal();
  viewport.scrollTo(0, 0);
};
$("photo-zoom").onclick = () => {
  const viewport = document.querySelector(".photo-viewport");
  const zoomed = viewport.classList.toggle("zoomed");
  $("photo-zoom").setAttribute("aria-pressed", String(zoomed));
  $("photo-zoom").textContent = zoomed ? "适应宽度" : "放大原图";
  const box = repairs[selected]?.bbox;
  if (zoomed && box) {
    const sheet = viewport.querySelector(".large-sheet");
    viewport.scrollTo(
      (box.x + box.w / 2) * sheet.offsetWidth - viewport.clientWidth / 2,
      (box.y + box.h / 2) * sheet.offsetHeight - viewport.clientHeight / 2,
    );
  } else viewport.scrollTo(0, 0);
};
$("close-photo").onclick = () => $("photo-detail").close();
$("photo-detail").onclose = () => $("large-photo").removeAttribute("src");
function reviewLine(result, i) {
  const row = repairs[i];
  const line = node("article", null, "review-line");
  const head = node("div", null, "review-line-title");
  head.append(node("h3", row.name || "配件名称待核"), badge(result.status));
  line.append(head, node("p", [
    row.spec || "规格待核", row.qty == null ? "数量待核" : `数量 ${row.qty} ${row.unit}`.trim(),
    "维修单价 " + money(row.price),
  ].join(" · ")));
  const evidence = [["维修单原行", row.source || "来源待补"]];
  if (result.match) {
    line.append(node("p", `（维修价 ${money(row.price)} − 合同价 ${money(result.match.price)}）× ${row.qty} = ${money(result.excess)}`, "line-calculation"));
    evidence.push(["匹配合同原行", result.match.source + " · " + result.match.name + " · " + result.match.spec + " · " + result.match.unit]);
  } else {
    evidence.push(["待核理由", result.reason]);
    for (const item of contractEvidence(result)) {
      evidence.push(["候选合同原行", [item.source || "来源待补", item.name || "名称待核",
        item.spec || "规格待核", money(item.price) + " / " + (item.unit || "单位待核")].join(" · ")]);
    }
    if (!result.candidates.length) evidence.push(["合同依据", "暂无对应的合同条目"]);
  }
  const quote = currentRequote(i);
  if (quote) evidence.push(["维修方复报单价", money(quote.price)], ["复报后本行超价", money(quote.excess)]);
  evidence.push(["处置状态", followUps[i].status], ["跟进备注", followUps[i].note || "暂无备注"]);
  line.append(fields(evidence));
  return line;
}

function renderReview() {
  const over = [], pending = [];
  audits.forEach((result, i) => {
    if (result.status === "over") over.push(reviewLine(result, i));
    else if (isPending(result)) pending.push(reviewLine(result, i));
  });
  $("review-document").textContent = documentLabel;
  $("review-amount").textContent = totalExcess === null ? "需复算" : money(totalExcess);
  $("review-counts").textContent = `全单 ${repairs.length} 行 · 已匹配超价 ${over.length} 项 · 人工待核 ${pending.length} 项`;
  const sections = [];
  for (const [title, lines] of [["已匹配超价", over], ["人工待核", pending]]) {
    if (!lines.length) continue;
    const section = node("section", null, "review-group");
    section.append(node("h2", title + " · " + lines.length + " 项"));
    for (const line of lines) section.append(line);
    sections.push(section);
  }
  $("review-lines").replaceChildren(...(sections.length ? sections : [node("p", "本单无异常，全部维修明细均符合合同价。", "review-empty")]));
}

const auditTitle = document.title;
let auditScroll = 0;
$("open-review").onclick = () => {
  renderReview();
  auditScroll = window.scrollY;
  document.body.classList.add("reviewing");
  document.title = $("review-title").textContent;
  $("review-title").focus({ preventScroll: true });
  window.scrollTo(0, 0);
};
function closeReview() {
  document.body.classList.remove("reviewing");
  document.title = auditTitle;
  $("open-review").focus({ preventScroll: true });
  window.scrollTo(0, auditScroll);
}
$("close-review").onclick = closeReview;
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && document.body.classList.contains("reviewing")) closeReview();
});
$("print-review").onclick = () => window.print();
$("export-audit").onclick = () => {
  const rows = audits.map((result, i) => {
    const row = repairs[i];
    const quote = currentRequote(i);
    return {
      核对结果: labels[result.status],
      处置状态: followUps[i]?.status ?? "无需处置", 处置备注: followUps[i]?.note ?? "",
      配件名称: row.name, 规格: row.spec, 单位: row.unit, 数量: row.qty,
      维修单价: row.price, 匹配合同单价: result.match?.price ?? "",
      维修方复报单价: quote?.price ?? "", 复报后本行超价: quote?.excess ?? "",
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
bindVehicleHistory({
  current: () => ({ vehicle, ref: activeOriginals.repair?.ref, row: repairs[selected] }),
  money, node, download: downloadOriginal,
  database: async () => { await lastSave; return store; },
});
const importer = createRepairImport({ onApply: load, onChange: save, registerOriginal, downloadOriginal });
let store, ready = false, status = "正在读取工作区…", loadFailure = "", saveFailure = "";
let lastSave = Promise.resolve(), saveNumber = 0;
const originalSet = () => new Set([...Object.values(activeOriginals), ...importer.originals()].filter(Boolean));

function displayStatus(message) {
  if (message) {
    status = message;
    if (message === "已保存到数据库") saveFailure = "";
    if (!ready) $("startup-status").textContent = message;
  }
  $("retry-save").hidden = $("import-retry-save").hidden = !saveFailure;
  const originals = [...originalSet()];
  const failed = originals.filter(item => item.issue);
  const pending = originals.some(item => !item.ref);
  const warnings = failed.map(item => item.issue);
  if (pending && !loadFailure) warnings.push("原件保存完成后将同步当前进度。");
  const summary = [loadFailure, ...warnings, saveFailure, status].filter(Boolean).join(" ");
  $("workspace-status").textContent = summary;
  $("import-storage").textContent = summary;
  $("retry-originals").hidden = $("import-retry").hidden = !failed.length || !ready;
}

function downloadOriginal(file) {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement("a"), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function drawOriginals() {
  const links = [];
  for (const [side, original] of Object.entries(activeOriginals)) {
    if (!original) continue;
    const name = original.file?.name || original.ref?.name;
    const b = node("button", "下载" + (side === "repair" ? "维修单" : "合同") + "原件 · " + name);
    b.disabled = !original.file;
    b.onclick = () => downloadOriginal(original.file);
    links.push(b);
  }
  $("originals").replaceChildren(...links);
}

function save(label) {
  displayStatus();
  if (!ready || [...originalSet()].some(item => !item.ref)) return;
  const state = structuredClone({
    version: 1, repairRows: repairs, contractRows: catalog, sourceLabel: documentLabel,
    originals: { repair: activeOriginals.repair?.ref, contract: activeOriginals.contract?.ref },
    vehicle, photoKind, followUps, filter, selected, query: $("line-query").value, draft: importer.snapshot(),
  });
  const id = ++saveNumber;
  const sheet = activeOriginals.repair?.file?.name || activeOriginals.repair?.ref?.name;
  lastSave = store.save(state, archiveLabel(vehicle, activeOriginals.repair?.ref, sheet ? label + " · " + sheet : label)).then(() => {
    if (id === saveNumber) saveFailure = "";
  }, () => {
    if (id === saveNumber) saveFailure = "本次进度未保存，可继续操作或重试保存。";
  }).then(() => displayStatus());
}

async function upload(original) {
  original.issue = "";
  try {
    original.ref = await store.putFile(original.file);
  } catch {
    original.issue = original.file.name + " 原件上传失败，当前进度只在本页保留。";
  }
  if (originalSet().has(original)) save("保存原件与当前进度");
}

function registerOriginal(file) {
  const original = { file };
  if (ready) void upload(original);
  return original;
}

async function fetchOriginal(original) {
  try {
    original.file = await store.getFile(original.ref);
    if (original.isPhoto) original.preview = await asDataUrl(original.file);
    original.issue = "";
  } catch {
    original.issue = original.ref.name + " 原件读取失败。";
  }
}

async function retryOriginals() {
  await Promise.all([...originalSet()].filter(item => item.issue).map(item =>
    item.ref ? fetchOriginal(item) : upload(item)));
  if (photoKind === "original" && activeOriginals.repair?.preview) photoUrl = activeOriginals.repair.preview;
  drawOriginals();
  showRow();
  importer.updateOriginals();
  displayStatus();
}

async function restore(state, isCurrent = () => true) {
  if (state?.version !== 1 || !Array.isArray(state.repairRows) || !Array.isArray(state.contractRows))
    throw new Error("无法打开此版本的核价记录。");
  const cache = new Map();
  function collect(ref, isPhoto) {
    if (!ref) return;
    const original = cache.get(ref.id) || { ref };
    original.isPhoto ||= isPhoto;
    cache.set(ref.id, original);
  }
  collect(state.originals?.repair, state.photoKind === "original");
  collect(state.originals?.contract);
  collect(state.draft?.repair?.ref, state.draft?.repair?.isPhoto);
  collect(state.draft?.contract?.ref);
  await Promise.all([...cache.values()].map(fetchOriginal));
  if (!isCurrent()) return false;
  const lookup = ref => cache.get(ref?.id);
  const originals = { repair: lookup(state.originals?.repair), contract: lookup(state.originals?.contract) };
  load({ ...state, originals, view: state,
    photoUrl: state.photoKind === "sample" ? sampleImage : originals.repair?.preview });
  importer.restore(state.draft, lookup);
  displayStatus();
  return true;
}

$("sample").onclick = () => {
  importer.restore();
  demo();
  save("重载模拟单");
};
$("retry-originals").onclick = $("import-retry").onclick = retryOriginals;
$("retry-save").onclick = $("import-retry-save").onclick = () => save("重试保存当前进度");

const historyDialog = $("workspace-history");
const versions = $("history-versions");
const restoreButton = $("history-restore");
let historyRequest = 0;
const history = historyList({
  host: historyDialog.querySelector(".history-body"), select: versions, open: restoreButton,
  message: $("history-message"), readyText: "恢复后可接续办理，现有已保存版本仍可打开。",
  read: async options => {
    await lastSave;
    const rows = await store.history(options);
    return rows.map(entry => ({ ...entry, label: entry.label.replace(/^(车档〔[^〕]+〕 \d{4}-\d{2}-\d{2}) [a-f0-9]{64} /u, "$1 · ") }));
  },
});
$("open-history").onclick = () => {
  historyRequest++;
  historyDialog.showModal();
  return history.show();
};
historyDialog.onclose = () => { historyRequest++; history.pause(); };
restoreButton.onclick = async () => {
  const request = ++historyRequest;
  const current = () => request === historyRequest && historyDialog.open;
  const revision = Number(versions.value);
  history.pause();
  restoreButton.disabled = true;
  versions.disabled = true;
  $("history-message").textContent = "正在读取单据和原件…";
  try {
    const state = await store.readRevision(revision);
    if (!current() || !await restore(state, current)) return;
    historyDialog.close();
    save("恢复历史版本 " + revision);
  } catch {
    if (current()) {
      $("history-message").textContent = "此版本读取失败，可重试。";
      restoreButton.disabled = false;
    }
  } finally {
    if (current()) { versions.disabled = false; history.resume(); }
  }
};
$("history-close").onclick = () => historyDialog.close();

async function initialize() {
  try {
    store = openWorkspace("repair", displayStatus);
    const state = await store.load();
    if (state === null) demo();
    else await restore(state);
    ready = true;
  } catch {
    importer.restore();
    demo();
    loadFailure = "工作区未能载入，当前操作仅留在本页，可导出核价明细。";
  } finally {
    $("open-history").disabled = !ready;
    displayStatus();
    document.querySelector("main").inert = false;
    $("startup-status").hidden = true;
  }
}
void initialize();
