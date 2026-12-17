import { difference, evaluateRequote, matchedExcessTotal, periodCheck, taxBasis, formulaText, isYuan } from "./repair-audit.js";
import { contractKeys, contractName } from "./repair-sources.js";

export const labels = { over: "超合同价", ok: "符合合同价", spec: "规格待核", outside: "目录外", review: "待复核" };
export const isPending = result => !result.match;
export const isOpen = record => record != null && record.status !== "已核实";
const currency = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = value => Number.isFinite(value)
  ? (value < 0 ? "−¥" : "¥") + currency.format(Math.abs(value)) : "待核";
export const totalText = value => value == null ? "需复算" : money(value);
export function sourcePrice(row) {
  if (isYuan(row)) return money(row.price);
  return (Number.isFinite(row.price) ? currency.format(row.price) : "待核") + " " + (row.currency || "币种待核");
}

export function quoteBasis(row) {
  return [row.contractId && "引用合同 " + row.contractId, row.version && "引用版本 " + row.version,
    "currency" in row && "币种 " + (row.currency || "待核")].filter(Boolean).join(" · ");
}

export function contractLabel(item) {
  return [item.contractId, item.version && "版本 " + item.version].filter(Boolean).join(" · ");
}

export function changeText(original, latest) {
  const change = difference(latest, original);
  if (change === null) return "变化需复算";
  return change === 0 ? "差额不变" : "差额" + (change < 0 ? "减少 " : "增加 ") + money(Math.abs(change));
}

export function calculation(price, agreed, qty, excess) {
  const expr = "（" + money(price) + " − " + money(agreed) + "）";
  const term = price < agreed ? "取 0 与 " + expr + " 的较大值" : expr;
  return term + " × " + qty + " = " + money(excess);
}

export function periodText(rate) {
  return (rate.start || "起日待补") + " 至 " + ((rate.expires ?? rate.end) || "止日待补") +
    ("expires" in rate ? "（失效日）" : "");
}

export function rateStatus(row, item, result) {
  if (result.match === item) return "本次匹配";
  if (result.status === "spec") return "规格或单位不符";
  const period = periodCheck(item, row.asOf);
  return period.excluded || period.issue || "待核候选";
}

export function rateEvidence(row, item, result) {
  return [item.source, rateStatus(row, item, result), contractLabel(item) || "编号未列", periodText(item),
    item.name || "名称待核", item.aliases?.length ? "别名 " + item.aliases.join("、") : "",
    item.spec || "规格待核", sourcePrice(item) + " / " + (item.unit || "单位待核"),
    item.currency && isYuan(item) ? "币种 " + item.currency : "",
    item.tax || "税口径待补", item.supplement,
    item.formulas ? "公式待核 " + formulaText(item) : ""].filter(Boolean).join(" · ");
}

export function quoteHistory(record) {
  if (record?.events?.length) return record.events;
  return record?.revisedPrice != null ? [{ price: record.revisedPrice, source: "旧版登记" }] : [];
}

// The current price is retained for version-1 snapshots. The journal is evidence,
// never a list of amounts to aggregate.
export function registerQuote(record, quote, source, at = new Date().toISOString(), replyId) {
  const event = { price: quote?.price ?? null, source: source.trim(), at };
  if (replyId) event.replyId = replyId;
  const last = quoteHistory(record).at(-1);
  if (last?.price === event.price && last.source === event.source && (!replyId || replyId === last.replyId)) return false;
  delete record.replyKey;
  record.events = [...quoteHistory(record), event];
  if (quote) record.revisedPrice = quote.price;
  else delete record.revisedPrice;
  return true;
}

const localTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone:"Asia/Shanghai", dateStyle:"short", timeStyle:"medium",
});
export function eventText(event) {
  const at = Date.parse(event.at);
  return [Number.isFinite(at) ? localTime.format(at) + " 北京时间" : "未记时间", event.price === null ? "撤销登记" : "登记 " + money(event.price),
    event.source || (event.price === null ? "" : "出处待补"),
    event.replyId && "原件 " + event.replyId.slice(0,12)].filter(Boolean).join(" · ");
}

export function responseText(response) {
  return [response.source, response.price != null ? "复报 " + money(response.price) : "", response.note,
    response.ref?.id && "原件 " + response.ref.id.slice(0,12)]
    .filter(Boolean).join(" · ");
}

// Only the event that set the current price may identify its original reply.
// A later note, an earlier price or a manually typed filename is insufficient.
export function currentReply(record) {
  const event = quoteHistory(record).at(-1);
  if (!event?.at || event.price == null || event.price !== record.revisedPrice) return null;
  return record.responses?.find(r => r.at === event.at && r.source === event.source && r.price === event.price &&
    (!event.replyId || r.ref?.id === event.replyId)) ?? null;
}

export function lineLedger(row, result, record) {
  const quote = evaluateRequote(result, row.qty, record?.revisedPrice);
  const history = quoteHistory(record);
  const latest = quote?.excess ?? result.excess;
  const price = quote?.price ?? row.price;
  return {
    quote, history, latest, price, open: isOpen(record),
    reference: quote ? history.at(-1)?.source || "出处待补" : "",
    attachment: quote ? currentReply(record)?.ref?.id : undefined,
    before: result.match ? calculation(row.price, result.match.price, row.qty, result.excess) : "",
    after: result.match ? calculation(price, result.match.price, row.qty, latest) : "",
  };
}

export function totals(repairs, audits, records, onlyOpen = false) {
  const original = [], revised = [], taxGroups = new Map();
  let pending = 0, count = 0;
  audits.forEach((result, i) => {
    if (onlyOpen && !isOpen(records[i])) return;
    if (isPending(result)) { pending++; return; }
    if (result.status !== "over") return;
    const quote = evaluateRequote(result, repairs[i].qty, records[i]?.revisedPrice);
    if (quote) count++;
    const latest = {status:"over", excess:quote?.excess ?? result.excess};
    original.push(result);
    revised.push(latest);
    const tax = taxBasis(result.match.tax);
    if (!taxGroups.has(tax)) taxGroups.set(tax, []);
    taxGroups.get(tax).push(latest);
  });
  const breakdown = [...taxGroups].map(([tax, rows]) => tax + " " + totalText(matchedExcessTotal(rows)));
  return { count, pending, over:original.length, original:matchedExcessTotal(original),
    latest:matchedExcessTotal(revised), split:breakdown.length > 1 ? "分口径明细 " + breakdown.join("、") : "" };
}

export function openSummary(summary) {
  return "未核实超价 " + summary.over + " 行 · 原超价 " + totalText(summary.original) +
    "，按最新复报或原报价 " + totalText(summary.latest) + "，另有 " + summary.pending + " 项存疑未计入" +
    (summary.split ? " · " + summary.split : "");
}

export function ocrEvidence(row) {
  if (!row.ocr) return "";
  const names = {name:"名称",spec:"规格",unit:"单位",qty:"数量",price:"单价",amount:"行金额"};
  const values = Object.entries(row.ocr.values).map(([key, value]) => {
    const score = row.ocr.cells?.[key]?.score;
    return names[key] + " " + (value || "空") +
      (Number.isFinite(score) ? "（" + Math.round(score * 100) + " 分）" : "");
  });
  return "原读值与最低词分 · " + values.join(" / ");
}

export function exportLine(row, result, record, index, originals, scope = "") {
  const {quote, history, latest, price, open, reference, attachment, before, after} = lineLedger(row, result, record);
  const rate = result.match;
  const candidates = result.candidates.filter(item => item !== rate);
  const multiple = contractKeys(originals).length > 1;
  const id = item => originals?.[item?.contractKey ?? "contract"]?.ref?.id ?? "";
  const candidateIds = new Set(candidates.map(item =>
    contractName(item.contractKey ?? "contract", multiple) + " " + (id(item) || "未附原件")));
  return {
    明细序号: index + 1, 核对结果: labels[result.status], 处置状态: record?.status ?? "无需处置",
    处置备注: record?.note ?? "", 配件名称: row.name, 规格: row.spec, 单位: row.unit, 数量: row.qty,
    维修单价: row.price, 原单行金额: row.amount ?? "", 核价基准日: row.asOf ?? "", 报价税口径: row.tax ?? "",
    报价币种: row.currency ?? "未列（按人民币模板）", 报价引用合同编号: row.contractId ?? "", 报价引用合同版本: row.version ?? "",
    维修单来源: row.source, 报价公式待核: formulaText(row), 报价补列: row.supplement ?? "", 匹配合同来源: rate?.source ?? "",
    合同编号: rate?.contractId ?? "", 合同版本: rate?.version ?? "", 合同有效期: rate ? periodText(rate) : "",
    合同币种: rate ? rate.currency ?? "未列（按人民币模板）" : "",
    合同配件名: rate?.name ?? "", 合同别名: rate?.aliases?.join("、") ?? "", 合同规格: rate?.spec ?? "",
    合同单位: rate?.unit ?? "", 合同税口径: rate?.tax ?? "", 合同补列: rate?.supplement ?? "",
    匹配合同单价: rate?.price ?? "", 原单价差: result.unitDelta ?? "", 已匹配超价差额: result.excess ?? "",
    首次算式: before, 维修方复报单价: quote?.price ?? "", 复报出处: reference, 复报后本行超价: quote?.excess ?? "",
    最新复报原件标识: quote ? attachment || "手填或未附原件" : "",
    最新核对单价: rate ? price : "", 最新差额: latest ?? "", 最新算式: after,
    差额变化_最新减首次: rate ? difference(latest, result.excess) ?? "需复算" : "",
    未核实超价差额: open && rate ? latest : "", 依据: result.reason,
    待核对合同候选: rate ? "" : candidates.map(item => item.source).join(" / "),
    合同候选与排除依据: candidates.map(item => rateEvidence(row, item, result)).join(" | "),
    复报记录: history.map(eventText).join(" | "), 维修原件标识: originals?.repair?.ref?.id ?? "",
    回函与补证: record?.responses?.map(responseText).join(" | ") ?? "",
    回函原件标识: record?.responses?.map(r=>r.ref?.id ?? "未存档").join(" | ") ?? "",
    合同原件标识: rate || !multiple ? id(rate) : "",
    候选与排除合同原件标识: [...candidateIds].join(" | "), 单据范围: scope,
    识别原值与词分: ocrEvidence(row),
    照片原行框_左上归一化: row.ocr?.bbox ? JSON.stringify(row.ocr.bbox) : "",
    照片单价框_左上归一化: row.ocr?.cells?.price ? JSON.stringify(row.ocr.cells.price.bbox) : "",
    复算说明: "人民币元。正单价差乘数量逐行四舍五入到分，低价不冲抵，待核不计。差额变化不代表已节省。",
  };
}

// Preserve work only for the exact same originals and evidence. File names, part
// names or row offsets alone are insufficient, especially after photo edits.
export function carryForward(previous, next, checked) {
  const worked = new Set(previous.followUps.filter(record => record &&
    (record.status !== "待处置" || record.note || record.replyKey || record.responses?.length || quoteHistory(record).length)));
  if (!worked.size) return { kept:0, reset:0 };
  const sameFile = (a,b) => a === b || Boolean(a?.ref?.id && a.ref.id === b?.ref?.id);
  const sides = new Set(["repair",...contractKeys(previous.originals),...contractKeys(next.originals)]);
  const sameFiles = [...sides].every(side => sameFile(previous.originals[side], next.originals[side]));
  const sameVehicle = (previous.vehicle?.code ?? "") === (next.vehicle?.code ?? "") &&
    (previous.vehicle?.date ?? "") === (next.vehicle?.date ?? "");
  const bySource = new Map();
  if (sameFiles && sameVehicle) {
    previous.repairRows.forEach((row,i) => {
      bySource.set(row.source,bySource.has(row.source) ? null : i);
    });
  }
  const key = (row, result) => JSON.stringify([row, result.status, result.reason, result.match, result.candidates]);
  const unique = new Set(next.repairRows.map(row=>row.source)).size === next.repairRows.length;
  let kept = 0;
  const followUps = next.repairRows.map((row,i)=>{
    const old = bySource.get(row.source);
    if (!unique || old == null || !previous.followUps[old] ||
        key(row,checked[i]) !== key(previous.repairRows[old],previous.audits[old])) return null;
    const record = previous.followUps[old];
    if (worked.has(record)) kept++;
    return record;
  });
  return { kept, reset:worked.size - kept, followUps };
}
