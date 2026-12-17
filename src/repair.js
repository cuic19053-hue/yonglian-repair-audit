import './yl-third.js'
import './handoff.js'
import { bindReplies } from "./reply-dialog.js";
import { bindKit, kitHandoff } from "./kit-dialog.js";
import { bindSettlement, settlementHandoff } from "./settlement-dialog.js";
import { archiveLabel, bindVehicleHistory, demoVehicle } from "./vehicle-history.js";
import { historyList } from "./workspace-history.js";
import { auditRepair, evaluateRequote, demoRepairs, demoContract, formulaText } from "./repair-audit.js";
import { labels, isOpen, isPending, money, totalText, changeText, periodText, rateStatus, rateEvidence,
  sourcePrice, quoteBasis, contractLabel, currentReply,
  lineLedger, registerQuote, eventText, totals, openSummary, exportLine, ocrEvidence, carryForward, responseText } from "./repair-ledger.js";
import { openWorkspace } from './workspace-store.js';
import { createRepairImport, asDataUrl } from "./repair-import.js";
import { evidencePlan, detailsCsv, buildEvidencePack } from "./repair-pack.js";
import { contractKeys, contractName } from "./repair-sources.js";
import reviewStyles from "./repair-review.css?inline";
import { sampleReceipt } from "./repair-sample.js";
import { icon, drawPart } from "./repair-art.js";
import { createEvidenceDesk, readPosition, transition } from "./repair-evidence.js";

const $ = (id) => document.getElementById(id);
for (const holder of document.querySelectorAll("[data-icon]")) holder.append(icon(holder.dataset.icon));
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
  photoUrl = null;
let visibleIndices = [];
const drafts = new Map();
const evidenceDesk = createEvidenceDesk({
  select(i) {
    if (!inFilter(i)) {
      updateQuery("");
      filter = "all";
      selected = i;
      drawList();
    }
    selectRow(i);
    if (!matchMedia("(max-width: 760px)").matches) itemButton(i)?.focus({preventScroll:true});
  },
  openPhoto: () => $("photo-frame").click(),
  openCatalog,
  showProof: () => {
    $("evidence").focus({preventScroll:true});
    $("evidence-title").scrollIntoView({block:"start"});
  },
});

function showNavigation() {
  const position = visibleIndices.indexOf(selected);
  $("prev-row").disabled = position < 1;
  $("next-row").disabled = position<0 || position+1>=visibleIndices.length;
  $("row-position").textContent = (position+1)+" / "+visibleIndices.length;
  $("part-art").hidden = position < 0;
  $("vehicle-strip").hidden = !vehicle || position < 0;
}

function showRow() {
  const row = repairs[selected],
    result = audits[selected];
  $("detail").hidden = !row;
  $("empty").hidden = Boolean(row);
  $("detail-title").textContent = row ? row.name || "未读出配件名" : "配件核对";
  $("detail-state").replaceChildren(...(result ? [badge(result.status)] : []));
  showNavigation();
  if (!row) return;
  showSettlement();
  drawPart($("part-art"),row.name);
  $("part-meta").textContent = [`明细 ${String(selected+1).padStart(2,"0")}`, row.spec || "规格待核",
    row.qty == null ? "数量待核" : `${row.qty} ${row.unit}`.trim(), row.tax || "税口径待核"].join("   ·   ");
  evidenceDesk.show(row, result, Boolean(photoUrl), photoKind==="sample");
  $("quoted-price").textContent = sourcePrice(row);
  $("agreed-price").textContent = money(result.match?.price);
  $("unit-delta").textContent = result.match ? money(result.unitDelta) : "—";
  $("line-excess").textContent = result.match ? money(result.excess) : "—";
  $("price-qty").textContent = result.match ? " · "+row.qty+" "+row.unit : "";
  $("desk-delta").hidden = !result.match;
  $("ask-for-proof").hidden = !!result.match;
  // The calculation always names the matching source, including while the
  // reviewer is paging elsewhere or inspecting a different contract version.
  const basis = $("calc-basis");
  const rate = result.match;
  const multiple = result.candidates.length>1;
  basis.dataset.versions = String(multiple);
  basis.title = rate?.source || "";
  if (rate) {
    const pos = readPosition(rate);
    const source = multiple ? rate.source : ["合同"+pos.location,pos.cell].filter(Boolean).join(" · ");
    basis.textContent = [contractLabel(rate),source,row.asOf,row.tax].filter(Boolean).join(" · ");
  } else basis.textContent = "存疑 · 暂不计入差额";
  document.querySelector(".comparison").dataset.status = result.status;
  $("finding").textContent = result.reason;
  $("match-path").textContent = [row.asOf || "基准日待补", row.tax || "税口径待补",
    rate ? [contractLabel(rate), rate.source].filter(Boolean).join(" · ") : "暂不计差额"].join("  /  ");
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
  $("follow-status").value = record?.status ?? "待处置";
  $("follow-note").value = record?.note ?? "";
  showResponses(record);
  $("follow-hint").textContent = record ? "处置状态和备注随核价明细一起导出。" : "本行符合合同价，无需处置。";
  showRequote();
  $("contract-heading").textContent = !result.match && result.candidates?.length ? "候选合同条目 · 待核" : "合同价目依据";
  $("repair-row").replaceChildren(
    node("p", row.name, "doc-name"),
    fields([
      ["规格", row.spec || "待核"],
      ["数量", row.qty == null ? "待核" : `${row.qty} ${row.unit}`.trim()],
      ["维修单价", sourcePrice(row)],
      ...(quoteBasis(row) ? [["报价依据", quoteBasis(row)]] : []),
      ...("amount" in row ? [["原单行金额", row.amount || "待补"]] : []),
      ["核价基准日", row.asOf || "待补"], ["税口径", row.tax || "待补"],
      ...(row.formulas ? [["公式待核", formulaText(row)]] : []),
      ...(row.supplement ? [["补入依据", row.supplement]] : []),
    ]),
    node("p", row.source, "source"),
    ...(row.ocr ? [node("p", ocrEvidence(row), "ocr-evidence")] : []),
  );
  $("repair-image").hidden = !photoUrl;
  if (photoUrl && $("photo").getAttribute("src") !== photoUrl)
    $("photo").src = photoUrl;
  if (!photoUrl) $("photo").removeAttribute("src");
  const box = row.ocr?.cells?.price?.bbox ?? row.bbox;
  $("photo-mark").hidden = !photoUrl || !box;
  if (box)
    Object.assign($("photo-mark").style, {
      left: box.x * 100 + "%",
      top: box.y * 100 + "%",
      width: box.w * 100 + "%",
      height: box.h * 100 + "%",
    });
  const targets = result.candidates;
  $("contract-row").replaceChildren();
  if (!targets.length) $("contract-row").append(node("p", "没有可用于本行比价的合同条目", "doc-note"));
  for (const item of targets) {
    const section = node("div", null, "candidate");
    section.dataset.matched = String(item === result.match);
    section.append(
      node("b", rateStatus(row, item, result), "rate-status"),
      node("p", item.name || "名称待核", "doc-name"),
      fields([
        ["合同编号", item.contractId || "未列"],
        ...(item.version ? [["合同版本", item.version]] : []),
        ...("currency" in item ? [["币种", item.currency || "待核"]] : []),
        ["有效期", periodText(item)],
        ["税口径", item.tax || "待补"],
        ["合同规格", item.spec || "未列"],
        ["计价单位", item.unit || "待补"],
        ["合同单价", sourcePrice(item)],
        ...(item.formulas ? [["公式待核", formulaText(item)]] : []),
        ...(item.aliases?.length ? [["别名", item.aliases.join("、")]] : []),
        ...(item.supplement ? [["补入依据", item.supplement]] : []),
      ]),
      node("p", item.source, "source"),
    );
    if (item.contractKey) {
      const original = activeOriginals[item.contractKey];
      const button = node("button","下载" + contractName(item.contractKey,true) + "原件","contract-download");
      button.type = "button";
      button.disabled = !original?.file;
      button.onclick = () => downloadOriginal(original.file);
      section.append(button);
    }
    if (item === result.match) $("contract-row").prepend(section);
    else $("contract-row").append(section);
  }
}

const ledger = i => lineLedger(repairs[i], audits[i], followUps[i]);
// A partially entered reply is local to the active row in the current page.
// It never touches the ledger, snapshots, handoff, supplier form or export.
function markDraft() {
  $("draft-state").hidden = !drafts.has(selected);
  itemButton(selected)?.classList.toggle("has-draft",drafts.has(selected));
}
function keepDraft() {
  const current = ledger(selected);
  const price = $("requote-price").value, source = $("requote-source").value;
  if (price === (current.quote ? String(current.price) : "") &&
      source === (current.reference === "出处待补" ? "" : current.reference)) {
    drafts.delete(selected);
  } else {
    drafts.set(selected,{price,source,version:current.history.length,
      inherited:$("requote-source").dataset.inherited});
  }
  markDraft();
}
function showRequote() {
  const result = audits[selected];
  const record = followUps[selected];
  const {quote, history, after, reference, attachment} = ledger(selected);
  $("revised-cell").hidden = $("after-formula").hidden = !quote;
  $("revised-cell").dataset.direction = !quote ? "" : quote.excess>result.excess ? "up" : quote.excess<result.excess ? "down" : "same";
  $("revised-excess").textContent = quote ? money(quote.excess) : "";
  const grid = document.querySelector(".price-grid");
  grid.classList.toggle("long-prices",Array.from(grid.querySelectorAll("dd")).some(dd=>dd.textContent.length>=10));
  $("after-formula").textContent = quote ? "复报后 "+after : "";
  const state = $("detail-state");
  state.querySelector(".work-state")?.remove();
  if (record && record.status!=="待处置") state.append(node("span",record.status,"work-state"));
  $("finding").hidden = Boolean(quote);
  $("quote-trace").hidden = !quote;
  $("quote-trace").textContent = quote ? [changeText(result.excess,quote.excess)+"（仅供核对）",
    reference,attachment ? "回函原件 "+attachment.slice(0,12) : "未附回函原件"].join(" · ") : "";
  const response = attachment && currentReply(record);
  const responseRow = response && $("response-evidence").children[record.responses.indexOf(response)];
  for (const entry of $("response-evidence").children) entry.classList.toggle("active-reply",entry===responseRow);
  if (responseRow) {
    const jump = node("button","定位这份回函","trace-response");
    jump.type = "button";
    jump.onclick = () => {
      responseRow.scrollIntoView({block:"center"});
      responseRow.querySelector("button")?.focus({preventScroll:true});
      transition(responseRow,[{backgroundColor:"#c2d6ff"},{backgroundColor:"#edf3ff"}],520);
    };
    $("quote-trace").append(" ",jump);
  }
  $("requote-form").hidden = result.status !== "over";
  $("go-requote").hidden = result.status!=="over";
  $("go-requote").firstChild.nodeValue = quote || !isOpen(record) ? "复报记录" : "登记复报";
  if (result.status !== "over") {
    if (record?.revisedPrice != null)
      $("follow-hint").textContent = "旧版复报价 " + money(record.revisedPrice) + " 已留档，当前证据不足，未计入。";
    return;
  }
  const locked = !isOpen(record);
  for (const field of $("requote-form").querySelectorAll("input,button")) field.disabled = locked;
  $("requote-unit").textContent = repairs[selected].unit;
  $("requote-price").value = quote ? String(quote.price) : "";
  $("requote-source").value = quote && reference !== "出处待补" ? reference : "";
  $("requote-source").dataset.inherited = String(Boolean($("requote-source").value));
  if (locked || drafts.get(selected)?.version !== history.length) drafts.delete(selected);
  const draft = drafts.get(selected);
  if (draft) {
    $("requote-price").value = draft.price;
    $("requote-source").value = draft.source;
    $("requote-source").dataset.inherited = draft.inherited;
  }
  markDraft();
  $("requote-price").setCustomValidity("");
  $("clear-requote").hidden = !quote;
  const status = quote ? "复报后 " + after + " · " + changeText(result.excess, quote.excess) +
    " · " + reference + (attachment ? " · 回函原件 " + attachment.slice(0,12) : " · 未附回函原件") +
    "。仅供复核，差额变化不代表已节省。" : "仅登记同规格、同单位、同税口径的复报。";
  $("requote-result").textContent = status + (locked ? " 已核实，如需修改请先恢复待处置。" : "");
  $("requote-log").hidden = !history.length;
  $("requote-log").querySelector("summary").textContent = "登记与撤销记录 · " + history.length + " 条";
  $("requote-log").querySelector("ol").replaceChildren(...history.map(item => node("li", eventText(item))));
}

function renderAmounts({repairs, audits, followUps}, amount, latest, queue, tax) {
  const all = totals(repairs, audits, followUps);
  amount.textContent = totalText(all.original);
  queue.textContent = openSummary(totals(repairs, audits, followUps, true));
  latest.textContent = all.count ? "全单已复报 " + all.count + " 行 · 最新差额 " + totalText(all.latest) +
    " · " + changeText(all.original, all.latest) + "，不代表已节省" : "";
  latest.hidden = !all.count;
  tax.textContent = all.split ? "全单最新" + all.split + "。合计仅供逐行核对。" : "";
  tax.hidden = !all.split;
}
function refreshLatest() {
  renderAmounts(activeReview(), $("excess"), $("latest-total"), $("queue-total"), $("tax-totals"));
}

function updateQuote(quote) {
  const record = followUps[selected];
  if (!isOpen(record) || audits[selected].status !== "over") return;
  const changed = registerQuote(record, quote, quote ? $("requote-source").value : "");
  drafts.delete(selected);
  showRequote();
  if (!changed) return;
  transition(quote ? $("revised-cell") : $("line-excess"),
    [{transform:"translateY(6px)",opacity:.5},{transform:"none",opacity:1}],340);
  updateListRecord(itemButton(selected), record);
  refreshLatest();
  showSettlement();
  saveChange((quote ? "登记" : "撤销") + "维修方复报价 · 明细 " + (selected + 1) + " · " + repairs[selected].name);
}

$("requote-source").oninput = () => { $("requote-source").dataset.inherited = "false"; keepDraft(); };
$("requote-price").oninput = () => {
  $("requote-price").setCustomValidity("");
  const source = $("requote-source");
  if (source.dataset.inherited === "true") source.value = "";
  keepDraft();
};
$("requote-form").onsubmit = event => {
  event.preventDefault();
  const input = $("requote-price");
  const quote = evaluateRequote(audits[selected], repairs[selected].qty, input.value.trim());
  if (!quote) {
    input.setCustomValidity("请用数字填写非负单价，最多两位小数，不用科学计数法。行金额须在可计算范围内。");
    input.reportValidity();
    return;
  }
  updateQuote(quote);
};
$("clear-requote").onclick = () => updateQuote(null);
$("go-requote").onclick = event => {
  event.preventDefault();
  const input = $("requote-price");
  if (input.disabled || !$("clear-requote").hidden) {
    if (!$("requote-log").hidden) $("requote-log").open = true;
  } else {
    input.focus({preventScroll:true});
  }
  const calculation = document.querySelector(".comparison");
  const form = $("requote-form");
  if (form.getBoundingClientRect().bottom-calculation.getBoundingClientRect().top < innerHeight-85)
    calculation.scrollIntoView({block:"start"});
  else form.scrollIntoView({block:"center"});
};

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
  saveView("定位维修明细");
};
$("clear-query").onclick = () => {
  updateQuery("");
  drawList();
  saveView("清除明细搜索");
  $("line-query").focus();
};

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

function keepPickedLineVisible() {
  const button = itemButton(selected);
  if (!button) return;
  const list = $("items"), bounds = list.getBoundingClientRect(), rect = button.getBoundingClientRect();
  if (rect.top < bounds.top) list.scrollTop += rect.top-bounds.top;
  else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom-bounds.bottom;
}

function updateListRecord(button, record) {
  const status = button.querySelector(".item-status");
  status.textContent = record?.status ?? "无需处置";
  status.dataset.closed = String(record?.status === "已核实");
  status.dataset.open = String(record?.status === "待处置");
  const i = Number(button.dataset.row);
  const amount = button.querySelector(".item-excess");
  if (amount) {
    const { quote, latest } = ledger(i);
    amount.textContent = money(audits[i].excess) + (quote ? " → " + money(latest) : "");
  }
  const note = button.querySelector(".item-note");
  note.textContent = record?.note ?? "";
  note.hidden = !note.textContent.trim();
}

function selectRow(i) {
  if (selected===i) evidenceDesk.jump();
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
  saveView("选择维修明细");
  keepPickedLineVisible();
  revealSelection();
}

function revealSelection() {
  const proof = $("audit-proof");
  const top = proof.getBoundingClientRect().top;
  if (matchMedia("(max-width: 760px)").matches && !document.activeElement?.closest(".stepper"))
    $("detail-title").focus({preventScroll:true});
  // A visible stepper must not jump under the finger after the first tap.
  if (top < -20 || top > window.innerHeight/2) proof.scrollIntoView({block:"start"});
}

function stepRow(amount, focusButton = false) {
  const i = visibleIndices[visibleIndices.indexOf(selected)+amount];
  if (i === undefined) return;
  selectRow(i);
  if (focusButton) itemButton(i)?.focus({preventScroll:true});
}
$("prev-row").onclick = () => stepRow(-1);
$("next-row").onclick = () => stepRow(1);
$("mobile-pending").onclick = () => {
  updateQuery("");
  filter=filter==="pending" ? "all" : "pending";
  drawList();
  saveView(filter==="all" ? "查看全单明细" : "按整单核价结果定位明细");
  revealSelection();
};
$("items").onkeydown = event => {
  if (!["ArrowUp","ArrowDown"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  stepRow(event.key==="ArrowUp" ? -1 : 1,true);
};

function drawList() {
  const fragment = document.createDocumentFragment();
  visibleIndices = [];
  let first = -1;
  repairs.forEach((row, i) => {
    if (!inFilter(i)) return;
    visibleIndices.push(i);
    if (first === -1) first = i;
    const button = node("button", null, "item");
    button.dataset.row = i;
    button.dataset.status = audits[i].status;
    button.classList.toggle("has-draft",drafts.has(i));
    button.append(node("span",String(i+1).padStart(2,"0"),"line-number"));
    const heading = node("span", null, "item-heading");
    heading.append(node("strong", row.name || "待核配件"), badge(audits[i].status));
    const sub = node("small");
    sub.append(node("span", row.spec || "规格待核"), node("span", null, "item-status"));
    if (audits[i].status === "over") {
      sub.prepend(node("b", "+" + money(audits[i].excess), "item-excess"));
    }
    button.append(heading, sub);
    if (isPending(audits[i])) button.append(node("span", audits[i].reason, "item-reason"));
    button.append(node("span", null, "item-note"));
    updateListRecord(button, followUps[i]);
    button.onclick = () => selectRow(i);
    fragment.append(button);
  });
  if (selected < 0 || !inFilter(selected)) selected = first;
  $("result-count").textContent = fragment.childElementCount + " / " + repairs.length + " 行";
  if (first < 0) fragment.append(node("p", "当前筛选为 0 项", "doc-note list-empty"));
  $("items").replaceChildren(fragment);
  $("mobile-pending").textContent = filter==="pending" ? "全部 "+repairs.length : "待核 "+audits.filter(isPending).length;
  $("mobile-pending").disabled = filter!=="pending" && !audits.some(isPending);
  for (const button of $("items").querySelectorAll(".item"))
    button.setAttribute("aria-pressed", String(Number(button.dataset.row) === selected));
  for (const b of document.querySelectorAll("[data-filter]"))
    b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
  for (const b of document.querySelectorAll("[data-summary-filter]"))
    b.setAttribute("aria-pressed", String(b.dataset.summaryFilter === filter));
  if (selected < 0) $("part-meta").textContent = "";
  showRow();
  updateQueue();
  keepPickedLineVisible();
}

$("follow-status").onchange = (event) => {
  const record = followUps[selected];
  if (!record) return;
  record.status = event.target.value;
  if (!isOpen(record)) delete record.replyKey;
  refreshLatest();
  showRequote();
  saveChange("更新处置状态");
  updateListRecord(itemButton(selected), record);
  updateQueue();
};
$("follow-note").oninput = (event) => {
  const record = followUps[selected];
  if (!record) return;
  record.note = event.target.value;
  saveChange("填写跟进备注");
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
  saveView("清除明细筛选");
  itemButton(selected)?.focus();
};
$("back-to-items").onclick = () => {
  const target = itemButton(selected) ?? $("line-query");
  target.focus({preventScroll:true});
  target.scrollIntoView({block:"center"});
};
let documentLabel, activeOriginals = {}, photoKind, vehicle, kitPlan;
let settlements = {};
// An internal reference for a particular review, independent of file hashes,
// workspace credentials, supplier reply keys and navigation-only revisions.
let reviewCode = "";
const validReviewCode = value => typeof value === "string" && /^FH-[0-9A-F]{16}$/.test(value) ? value : "";
function setReviewCode(value) {
  reviewCode = validReviewCode(value);
  $("review-code").textContent = reviewCode ? "复核号 " + reviewCode : "";
  $("review-code").hidden = !reviewCode;
}
function issueReviewCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  setReviewCode("FH-" + Array.from(bytes, n => n.toString(16).padStart(2,"0")).join("").toUpperCase());
}
const recordsFor = (checked, saved) => checked.map((result, i) =>
  result.status === "ok" ? null : saved?.[i] || {status:"待处置", note:""});
function load({ repairRows, contractRows, sourceLabel, photoUrl: photo, originals = {}, vehicle: linkedVehicle, view = {} }) {
  const checked = auditRepair(repairRows, contractRows);
  setReviewCode(view.reviewCode);
  repairs = repairRows;
  catalog = contractRows;
  kitPlan = view.kitPlan;
  settlements = view.settlements ?? {};
  drafts.clear();
  evidenceDesk.reset(repairs,catalog);
  audits = checked;
  // Match the filename and row number against the same piece of evidence.
  searchIndex = repairs.map((row, i) =>
    [row, ...checked[i].candidates].map(item =>
      normalizeSearch([row.name, row.spec, item.name, item.spec, item.source, contractLabel(item),
        item.currency, item.unit, checked[i].reason].join(" "))));

  updateQuery(typeof view.query === "string" ? view.query : "");
  // The import order is stable within a document, including duplicate part names.
  followUps = recordsFor(checked,view.followUps);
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
  drawOriginals();
  $("source").textContent = sourceLabel + " · " + repairs.length + " 行";
  $("source").classList.toggle("clipped",sourceLabel.length>58);
  $("expand-source").hidden = sourceLabel.length<=58;
  $("expand-source").setAttribute("aria-expanded","false");
  $("expand-source").textContent = "展开完整来源";
  refreshLatest();
  $("over-count").textContent =
    audits.filter((x) => x.status === "over").length + " 项";
  $("review-count").textContent = audits.filter(isPending).length + " 项";
  $("ok-count").textContent =
    audits.filter((x) => x.status === "ok").length + " 项";
  drawList();
}
$("expand-source").onclick = () => {
  const clipped = $("source").classList.toggle("clipped");
  $("expand-source").setAttribute("aria-expanded",String(!clipped));
  $("expand-source").textContent = clipped ? "展开完整来源" : "收起来源";
};
$("show-contract").onclick = () => openCatalog();
function openCatalog(preferred) {
  const result = audits[selected];
  const hits = result.match ? [result.match] : result.candidates;
  const targets = new Set(preferred ? [preferred] : hits);
  $("catalog-rows").replaceChildren(
    ...catalog.map((r) => {
      const div = node("div");
      if (targets.has(r)) div.className = "highlight";
      div.append(
        node("b", r.name + " · " + r.spec),
        node("strong", sourcePrice(r) + " / " + r.unit),
        node("small", [contractLabel(r), periodText(r), r.tax || "税口径待补", r.source,
          r.formulas ? "公式待核 " + formulaText(r) : ""].filter(Boolean).join(" · ")),
      );
      return div;
    }),
  );
  $("catalog").showModal();
  $("catalog-rows")
    .querySelector(".highlight")
    ?.scrollIntoView({ block: "nearest" });
}
$("catalog-close").onclick = () => $("catalog").close();
for (const b of document.querySelectorAll("[data-filter]"))
  b.onclick = () => {
    filter = b.dataset.filter;
    drawList();
    saveView("筛选维修明细");
  };
for (const button of document.querySelectorAll("[data-summary-filter]")) {
  button.onclick = () => {
    updateQuery("");
    filter = button.dataset.summaryFilter;
    drawList();
    $("audit-lines").focus();
    saveView("按整单核价结果定位明细");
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
  const box = repairs[selected]?.ocr?.cells?.price?.bbox ?? repairs[selected]?.bbox;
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
  const box = repairs[selected]?.ocr?.cells?.price?.bbox ?? repairs[selected]?.bbox;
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
function activeReview() {
  return {repairs, catalog, audits, followUps, vehicle, reviewCode, activeOriginals, documentLabel, kitPlan, settlements};
}
// Historical review never calls load(), restores a draft or consumes a reply
// key. Read only the saved rows; fetch original bytes only for a requested ZIP.
function savedReview(state, revision) {
  checkSnapshot(state);
  const audits = auditRepair(state.repairRows,state.contractRows);
  const activeOriginals = {};
  for (const side of ["repair",...contractKeys(state.originals)]) {
    const ref = state.originals?.[side];
    if (ref) activeOriginals[side] = {ref};
  }
  return {
    repairs:state.repairRows, audits, followUps:recordsFor(audits,state.followUps),
    catalog:state.contractRows, kitPlan:state.kitPlan, settlements:state.settlements ?? {},
    vehicle:state.vehicle, reviewCode:validReviewCode(state.reviewCode), activeOriginals,
    documentLabel:state.sourceLabel, revision,
    notice:"历史只读 · #" + revision + " · 按当前规则重算存档明细，未切换当前单。",
  };
}
let historical = null;
const visibleReview = () => historical ?? activeReview();
const reviewAnchors = new WeakMap();
function reviewLine(data, i) {
  const row = data.repairs[i], result = data.audits[i], record = data.followUps[i];
  const {quote, history, reference, attachment, before, after} = lineLedger(row,result,record);
  const line = node("article", null, "review-line");
  if (data.revision) reviewAnchors.set(line,JSON.stringify([
    data.activeOriginals.repair?.ref?.id || data.documentLabel,row.source,row.name,row.spec,row.unit,i
  ]));
  const head = node("div", null, "review-line-title");
  head.append(node("small", "明细 " + (i + 1)), node("h3", row.name || "配件名称待核"), badge(result.status));
  line.append(head, node("p", [
    row.spec || "规格待核", row.qty == null ? "数量待核" : `数量 ${row.qty} ${row.unit}`.trim(),
    "维修单价 " + sourcePrice(row),
  ].join(" · ")));
  const evidence = [["维修单原行", row.source || "来源待补"],
    ["核价条件", [row.asOf || "基准日待补", row.tax || "税口径待补", quoteBasis(row), row.supplement,
      "amount" in row ? "原单行金额 " + (row.amount || "待补") : ""].filter(Boolean).join(" · ")]];
  if (row.ocr) evidence.push(["识别原值", ocrEvidence(row)]);
  if (result.match) {
    line.append(node("p", result.status === "ok" ? before :
      `（维修价 ${money(row.price)} − 合同价 ${money(result.match.price)}）× ${row.qty} = ${money(result.excess)}`, "line-calculation"));
    evidence.push(["匹配合同原行", rateEvidence(row, result.match, result)]);
  } else {
    evidence.push(["待核理由", result.reason]);
    if (!result.candidates.length) evidence.push(["合同依据", "暂无对应的合同条目"]);
  }
  for (const item of result.candidates) {
    if (item !== result.match) evidence.push([result.match ? "排除的合同" : "候选合同原行", rateEvidence(row, item, result)]);
  }
  if (quote) evidence.push(["维修方复报单价", money(quote.price) + " · " + reference +
    (attachment ? " · 回函原件 " + attachment.slice(0,12) : " · 未附回函原件")],
    ["复报后本行超价", after + " · " + changeText(result.excess, quote.excess)]);
  if (history.length) evidence.push(["复报记录", history.map(eventText).join("\n")]);
  if (record?.responses?.length) evidence.push(["回函与补证", record.responses.map(responseText).join("\n")]);
  if (record) evidence.push(["处置状态", record.status], ["跟进备注", record.note || "暂无备注"]);
  line.append(fields(evidence));
  if (data.revision) return line;
  const jump = node("button", "定位明细 " + (i + 1) + " 与原件", "review-jump");
  jump.type = "button";
  jump.onclick = () => {
    closeReview();
    updateQuery("");
    filter = "all";
    if (selected===i) evidenceDesk.jump();
    selected = i;
    drawList();
    saveView("从核对单定位明细");
    $("detail-title").focus({preventScroll:true});
    $("audit-proof").scrollIntoView({block:"start"});
  };
  line.append(jump);
  return line;
}

function reviewRefs({activeOriginals, vehicle, reviewCode}) {
  const multiple = contractKeys(activeOriginals).length > 1;
  const refs = Object.entries(activeOriginals).filter(([,file])=>file).map(([side,file])=>
    (side === "repair" ? "报价" : contractName(side,multiple)) + "原件 " + (file.ref?.id?.slice(0,12) || "尚未保存"));
  return [reviewCode && "复核号 " + reviewCode, ...refs,
    vehicle && (vehicle.demo ? "示例车辆 " : "人工关联车辆 ") + vehicle.code + " · 维修单日期 " + vehicle.date,
    "SS02 独立扩展 · 仅供人工复核"].filter(Boolean).join("   /   ");
}
function renderReview(paper = document.querySelector(".review-paper"), all = $("review-all").checked, data = visibleReview()) {
  const {audits, repairs, documentLabel} = data;
  const field = id => paper.querySelector("#" + id);
  const over = [], pending = [], ok = [];
  field("review-history").hidden = !data.notice;
  field("review-history").textContent = data.notice || "";
  field("review-title").textContent = all ? "车辆维修全单复核表" : "车辆维修异常核对单";
  audits.forEach((result, i) => {
    if (result.status === "over") over.push(reviewLine(data, i));
    else if (isPending(result)) pending.push(reviewLine(data, i));
    else if (all) ok.push(reviewLine(data, i));
  });
  field("review-document").textContent = documentLabel;
  field("review-refs").textContent = reviewRefs(data);
  renderAmounts(data,field("review-amount"),field("review-latest"),field("review-queue"),field("review-tax"));
  field("review-counts").textContent = `全单 ${repairs.length} 行 · 可比 ${repairs.length - pending.length} 行 · 已匹配超价 ${over.length} 项 · 人工待核 ${pending.length} 项`;
  const sections = [];
  for (const [title, lines] of [["已匹配超价", over], ["人工待核", pending], ["符合合同价", ok]]) {
    if (!lines.length) continue;
    const section = node("section", null, "review-group");
    section.append(node("h2", title + " · " + lines.length + " 项"));
    for (const line of lines) section.append(line);
    sections.push(section);
  }
  field("review-lines").replaceChildren(...(sections.length ? sections : [node("p", "本单无异常，全部维修明细均符合合同价。", "review-empty")]));
}

// Give every detached print page the same reference and scope. Never put a
// vehicle, a name or free text into the repeating footer or default filename.
function paperIdentity(doc, data, all) {
  const number = validReviewCode(data.reviewCode);
  const old = Number.isSafeInteger(data.revision) ? "历史重算 #" + data.revision : "";
  const label = ["SS02", all ? "全单" : "仅异常", number ? "复核号 " + number : "未编号", old, "人工复核"];
  doc.documentElement.style.setProperty("--ss02-footer",JSON.stringify(label.filter(Boolean).join("  /  ")));
  doc.title = [all ? "车辆维修全单复核表" : "车辆维修异常核对单",number,old].filter(Boolean).join(" · ");
}
const auditTitle = document.title;
let auditScroll, previousPosition;
const readingPositions = new Map();
function rememberReading() {
  const edge = document.querySelector(".review-actions").getBoundingClientRect().bottom;
  const line = Array.from($("review-lines").querySelectorAll(".review-line"))
    .find(item => item.getBoundingClientRect().bottom > edge);
  const top = line?.getBoundingClientRect().top;
  previousPosition = {
    y:window.scrollY, width:innerWidth, all:$("review-all").checked, top,
    anchor:line && top<innerHeight && window.scrollY>0 ? reviewAnchors.get(line) : null,
  };
  readingPositions.set(historical.revision,previousPosition);
  if (readingPositions.size>48) readingPositions.delete(readingPositions.keys().next().value);
}
function resumeReading(saved) {
  const spot = saved ?? previousPosition;
  if (!spot) return;
  const anchor = spot.anchor && Array.from($("review-lines").querySelectorAll(".review-line"))
    .find(item => reviewAnchors.get(item)===spot.anchor);
  if (anchor) {
    window.scrollTo(0,window.scrollY + anchor.getBoundingClientRect().top-spot.top);
  } else if (saved && saved.width===innerWidth) window.scrollTo(0,saved.y);
}
function openReview(previous = null) {
  const saved = previous && readingPositions.get(previous.revision);
  $("review-all").checked = saved?.all ?? Boolean(previous);
  $("history-csv").hidden = !previous;
  $("reading-revision").hidden = !previous;
  $("reading-revision").textContent = previous ? "历史只读 #"+previous.revision : "";
  $("close-review").textContent = previous ? "返回历史版本" : "返回核价";
  $("pack-panel").open = false;
  $("pack-status").textContent = "";
  $("download-pack").disabled = false;
  renderReview(undefined,undefined,previous ?? activeReview());
  historical = previous;
  auditScroll = {y:window.scrollY,list:$("items").scrollTop,rail:$("audit-lines").scrollTop,
    dialog:historyDialog.scrollTop};
  if (historical) historyDialog.close();
  document.body.classList.add("reviewing");
  paperIdentity(document,visibleReview(),$("review-all").checked);
  $("review-title").focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (historical) resumeReading(saved);
}
$("open-review").onclick = () => openReview();
$("review-all").onchange = () => {
  renderReview();
  paperIdentity(document,visibleReview(),$("review-all").checked);
};
function closeReview() {
  packTicket++;
  if (historical) rememberReading();
  document.body.classList.remove("reviewing");
  document.documentElement.style.removeProperty("--ss02-footer");
  document.title = auditTitle;
  if (historical) {
    historical = null;
    historyDialog.showModal();
    history.resume();
    $("history-message").textContent = historyHint;
    $("history-preview").focus({preventScroll:true});
    historyDialog.scrollTop = auditScroll.dialog;
  } else $("open-review").focus({ preventScroll: true });
  $("items").scrollTop = auditScroll.list;
  $("audit-lines").scrollTop = auditScroll.rail;
  window.scrollTo(0, auditScroll.y);
}
$("close-review").onclick = closeReview;
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && document.body.classList.contains("reviewing")) {
    event.preventDefault();
    closeReview();
  }
});
$("print-review").onclick = () => window.print();
const reviewCsv = ({repairs, audits, followUps, activeOriginals, documentLabel, reviewCode, vehicle, notice}) =>
  detailsCsv(audits.map((result, i) => ({
  ...exportLine(repairs[i], result, followUps[i], i, activeOriginals, documentLabel),
  复核号:reviewCode, 关联车辆:vehicle?.code ?? "", 维修单日期:vehicle?.date ?? "",
  车档来源:vehicle ? vehicle.demo ? "内置示例" : "人工关联" : "", 历史复算:notice ?? "",
})));
function downloadCsv(data) {
  const suffix = (data.reviewCode ? "-" + data.reviewCode : "") + (data.revision ? "-历史" + data.revision : "");
  downloadOriginal(new File([reviewCsv(data)],"维修配件核价明细" + suffix + ".csv",{type:"text/csv;charset=utf-8"}));
}
$("export-audit").onclick = () => downloadCsv(activeReview());
$("history-csv").onclick = () => { if (historical) downloadCsv(historical); };

function offlineReport(data) {
  const paper = document.querySelector(".review-paper").cloneNode(true);
  renderReview(paper,true,data);
  for (const control of paper.querySelectorAll("button")) control.remove();
  // The report consists entirely of local styles and text nodes. Never
  // concatenate notes, names, formulas, or response fields into HTML.
  const report = document.implementation.createHTMLDocument();
  report.documentElement.lang = "zh-CN";
  paperIdentity(report,data,true);
  const charset = report.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = report.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'";
  const viewport = report.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width,initial-scale=1";
  const style = report.createElement("style");
  style.textContent = `
  :root{--line:#d6cec2;--muted:#635a53;color:#302b29;background:#eeeae1;font:14px "Microsoft YaHei",sans-serif}
  *{box-sizing:border-box;margin:0}dl{display:grid;font-size:14px;margin-top:8px}
  .flag{font-size:12px;padding:1px 5px;border:1px solid var(--line)}
  #review-latest{font-weight:bold}#review-latest,#review-tax,#review-queue{margin-top:6px;font-size:13px}
  ${reviewStyles}`;
  report.head.prepend(charset, policy, viewport, style);
  const main = report.createElement("main");
  main.id = "review-sheet";
  main.append(paper);
  report.body.className = "reviewing";
  report.body.append(main);
  return "<!doctype html>\n" + report.documentElement.outerHTML;
}

let packTicket = 0;
function showPackPlan() {
  if (!$("pack-panel").open) return;
  try {
    const {activeOriginals,followUps} = visibleReview();
    $("pack-plan").textContent = evidencePlan(activeOriginals, followUps).summary;
  } catch (error) {
    $("pack-plan").textContent = error.message;
  }
}
$("pack-panel").ontoggle = showPackPlan;
$("download-pack").onclick = async () => {
  const ticket = ++packTicket;
  const status = $("pack-status"), button = $("download-pack");
  button.disabled = true;
  status.textContent = "正在核对本单存档…";
  try {
    await lastSave;
    if (ticket !== packTicket) return;
    if (!ready || loadFailure || (!historical && saveFailure)) throw Error("请返回核价并先恢复工作区保存。");
    const data = visibleReview();
    const {activeOriginals, followUps, reviewCode, revision} = data;
    const plan = evidencePlan(activeOriginals, followUps);
    $("pack-plan").textContent = plan.summary;
    const pack = await buildEvidencePack({
      plan, reviewCode, revision, details:reviewCsv(data), report:offlineReport(data), retrieve:ref => store.getFile(ref),
      progress(i,total) {
        if (ticket !== packTicket) throw Error("已退出预览");
        status.textContent = "正在核验原件 " + i + " / " + total;
      },
    });
    if (ticket !== packTicket) return;
    downloadOriginal(pack);
    status.textContent = "已核验 " + plan.files.length + " 份原件，已发起下载。解压后请先读说明。";
  } catch (error) {
    if (ticket === packTicket) status.textContent = "未生成复核包。" + error.message;
  } finally {
    if (ticket === packTicket) button.disabled = false;
  }
};
bindVehicleHistory({
  current: () => ({ vehicle, ref: activeOriginals.repair?.ref, row: repairs[selected] }),
  sourcePrice, node, download: downloadOriginal,
  database: async () => { await lastSave; return store; },
});
function importImpact(incoming) {
  if (!followUps.some(r => r && (r.note || r.status !== "待处置" || r.replyKey || r.responses?.length || r.events?.length || r.revisedPrice != null))) return null;
  const next = incoming();
  return carryForward({repairRows:repairs, audits, followUps, vehicle, originals:activeOriginals},
    next, auditRepair(next.repairRows, next.contractRows));
}
const importer = createRepairImport({
  onApply(document) {
    const impact = importImpact(() => document);
    load({...document, view:{followUps:impact?.followUps}});
  },
  previewCarry:importImpact, onChange:save, registerOriginal, downloadOriginal,
});
let store, ready = false, status = "正在读取工作区…", loadFailure = "", saveFailure = "";
let lastSave = Promise.resolve(), saveNumber = 0;
const showSettlement = bindSettlement({
  current: () => ({...activeReview(), selected, example:photoKind === "sample"}),
  commit(i,plan) {
    settlements = {...settlements};
    if (plan) settlements[i] = plan;
    else delete settlements[i];
    saveChange((plan ? "结算核对" : "清空本项结算")+" · 明细 "+(i+1)+" · "+repairs[i].name);
  },
  download:downloadOriginal, node,
});
bindKit({
  current: () => ({...activeReview(), example:photoKind === "sample"}),
  savePlan(plan) {
    kitPlan = plan;
    save("保存套件试算");
  },
  locate(index) {
    if (!inFilter(index)) {
      updateQuery("");
      filter = "all";
      drawList();
    }
    selectRow(index);
  },
  download:downloadOriginal,
});
const showResponses = bindReplies({
  current: () => ({repairs, audits, followUps}), save, saveChange, node, download:downloadOriginal,
  archive: async file => {
    if (!ready) throw Error("请先恢复本机工作区以便保存回函原件。");
    return store.putFile(file);
  },
  retrieve:ref => store.getFile(ref),
  rerender(index) {
    selected = index;
    filter = "all";
    updateQuery("");
    refreshLatest();
    drawList();
  },
});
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
  if ($("kit-dialog").open && !$("kit-save").dataset.dirty) $("kit-status").textContent = summary;
  if ($("settle-dialog").open && !$("settle-save").dataset.dirty) $("settle-status").textContent = summary;
  $("workspace-status").dataset.warning = String(Boolean(loadFailure || warnings.length || saveFailure));
  $("import-storage").textContent = summary;
  // The first upload may finish after opening the report. Refresh only its
  // identifiers, leaving the selected scope, scroll and historical view intact.
  if (!historical && document.body.classList.contains("reviewing")) {
    const data = activeReview();
    $("review-refs").textContent = reviewRefs(data);
    paperIdentity(document,data,$("review-all").checked);
    if ($("pack-panel").open) showPackPlan();
  }
  $("retry-originals").hidden = $("import-retry").hidden = !failed.length || !ready;
}

function downloadOriginal(file) {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement("a"), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function drawOriginals() {
  const links = [];
  const multiple = contractKeys(activeOriginals).length > 1;
  for (const [side, original] of Object.entries(activeOriginals)) {
    if (!original) continue;
    const name = original.file?.name || original.ref?.name;
    const b = node("button", "下载" + (side === "repair" ? "维修单" : contractName(side,multiple)) + "原件 · " + name);
    b.disabled = !original.file;
    b.onclick = () => downloadOriginal(original.file);
    links.push(b);
  }
  $("originals").replaceChildren(...links);
}

function saveView(label) {
  save(label, true);
}
function saveChange(label) {
  issueReviewCode();
  save(label);
}
function save(label, positionOnly = false) {
  displayStatus();
  if (!ready || [...originalSet()].some(item => !item.ref)) return;
  const view = positionOnly && reviewCode && !saveFailure && store.canSaveView()
    ? {filter, selected, query: $("line-query").value} : undefined;
  if (!reviewCode) issueReviewCode();
  const state = view ? undefined : {
    version: 1, reviewCode, repairRows: repairs, contractRows: catalog, sourceLabel: documentLabel,
    originals: Object.fromEntries(Object.entries(activeOriginals).map(([key,file])=>[key,file?.ref])),
    vehicle, photoKind, followUps, kitPlan, settlements, filter, selected, query: $("line-query").value, draft: importer.snapshot(),
  };
  const id = ++saveNumber;
  const sheet = activeOriginals.repair?.file?.name || activeOriginals.repair?.ref?.name;
  const title = reviewCode + " · " + label + (sheet ? " · " + sheet : "");
  lastSave = store.save(state, archiveLabel(vehicle, activeOriginals.repair?.ref, title), view).then(() => {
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

function checkSnapshot(state) {
  if (state?.version !== 1 || !Array.isArray(state.repairRows) || !Array.isArray(state.contractRows))
    throw new Error("无法打开此版本的核价记录。");
}
async function restore(state, isCurrent = () => true) {
  checkSnapshot(state);
  const cache = new Map();
  function collect(ref, isPhoto) {
    if (!ref) return;
    const original = cache.get(ref.id) || { ref };
    original.isPhoto ||= isPhoto;
    cache.set(ref.id, original);
  }
  collect(state.originals?.repair, state.photoKind === "original");
  const keys = contractKeys(state.originals);
  for (const key of keys) collect(state.originals[key]);
  collect(state.draft?.repair?.ref, state.draft?.repair?.isPhoto);
  collect(state.draft?.contract?.ref);
  for (const ref of state.draft?.contract?.moreRefs ?? []) collect(ref);
  await Promise.all([...cache.values()].map(fetchOriginal));
  if (!isCurrent()) return false;
  const lookup = ref => cache.get(ref?.id);
  const originals = { repair: lookup(state.originals?.repair) };
  for (const key of keys) originals[key] = lookup(state.originals[key]);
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
const previewButton = $("history-preview");
const historyHint = "只读查看不改变当前单。主动恢复后旧回填码失效，如需继续询价请重新下载回填表。";
let historyRequest = 0;
const history = historyList({
  host: historyDialog.querySelector(".history-body"), select: versions, open: restoreButton, preview:previewButton,
  message: $("history-message"), readyText: historyHint,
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
historyDialog.onclose = () => {
  if (!historyDialog.open) { historyRequest++; history.pause(); }
};
async function readHistory(readonly) {
  const request = ++historyRequest;
  const current = () => request === historyRequest && historyDialog.open;
  const revision = Number(versions.value);
  history.pause();
  $("history-message").textContent = readonly ? "正在读取历史明细…" : "正在读取单据和原件…";
  try {
    const state = await store.readRevision(revision);
    if (!current()) return;
    if (readonly) {
      openReview(savedReview(state,revision));
      return;
    }
    // This is an explicit historical restore, not a page reload. A later
    // revision may have already consumed any request issued in this snapshot.
    for (const record of state?.followUps ?? []) {
      if (record) delete record.replyKey;
    }
    if (!current() || !await restore(state, current)) return;
    historyDialog.close();
    save("恢复历史版本 " + revision);
  } catch {
    if (current()) {
      $("history-message").textContent = "此版本读取失败，可重试。";
      restoreButton.disabled = false;
    }
  } finally {
    if (current()) history.resume();
  }
}
restoreButton.onclick = () => readHistory(false);
previewButton.onclick = () => readHistory(true);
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

;window.ylHandoff("18 · 一单查价 · 车辆维修核价", (add) => {
  const review = visibleReview();
  const {repairs, audits, followUps, activeOriginals, documentLabel, reviewCode, notice} = review;
  if(!ready||!repairs.length) {
    add('扩展 · 核价','尚无可用核价结果','等待工作区或导入单据。','核对合同和报价表来源。',1)
    return
  }
  const code = [notice,reviewCode && "复核号 " + reviewCode].filter(Boolean).join(" / ");
  if (review.kitPlan) kitHandoff(review, add, code);
  settlementHandoff(review, add, code);
  audits.forEach((r, i) => {
    const f = followUps[i];
    if (!isOpen(f)) return;
    const row = repairs[i];
    const {quote, before, after, reference, attachment} = lineLedger(row,r,f);
    const price = r.status === "over";
    const evidence = price ? ["原超价 " + before,
      quote ? "复报后 " + after + " · " + reference +
        (attachment ? " · 回函原件 " + attachment.slice(0,12) : " · 未附回函原件") : "尚无复报",
      rateEvidence(row, r.match, r)] : [r.reason, ...r.candidates.map(item => rateEvidence(row, item, r))];
    const detail = [code, row.source, row.spec, row.unit, row.asOf, row.tax, quoteBasis(row), ...evidence,
      ...((f.responses ?? []).map(responseText)), f.note ? "备注 " + f.note : ""].filter(Boolean).join(" / ");
    add(price ? "扩展 · 超价" : "扩展 · 存疑", "明细 " + (i+1) + " · " + row.name + " · " + f.status, detail,
      !price ? "按原件补证，暂不计价差。" : quote ? "核实复报与合同并登记处置结果。" : "逐项要求维修方复报。",
      !price || !quote || quote.excess > 0 ? 1 : 2);
  });
  const keys = contractKeys(activeOriginals);
  const scope = keys.length > 1 || documentLabel?.includes("人工确认未纳入") || documentLabel?.includes("仅核首张报价表")
    ? " / " + documentLabel + " / " + keys.map(key => contractName(key,keys.length>1) + "原件 " +
      (activeOriginals[key].ref?.id?.slice(0,12) || "尚未保存")).join("、") : "";
  add("扩展 · 待处置汇总", "全单未核实条目", [code,openSummary(totals(repairs, audits, followUps, true)) + scope].filter(Boolean).join(" / "),
    "保留原单与复报，价差变化不代表实际节省。", 3);
})
