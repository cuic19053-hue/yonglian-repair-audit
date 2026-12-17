import { centsOf, isYuan, kitRateCheck } from "./repair-audit.js";
import { contractLabel, periodText } from "./repair-ledger.js";

const key = text => String(text ?? "").normalize("NFKC").replace(/[\s\p{Cf}]/gu,"").toUpperCase();
const missing = value => /^(?:[-—?/]+|无|未知|待核|待补|待定|待确认|未确认|N\/?A|NULL)?$/.test(key(value));
const count = value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(+value) ? +value : null;
const at = (rows, index) => Number.isInteger(index) && index >= 0 ? rows[index] : undefined;
const amount = (price, qty) => price > 0n && qty ? price * BigInt(qty) : null;
const sum = values => values.length && values.every(v => v != null) ? values.reduce((a,b) => a+b,0n) : null;
export function decimalText(cents) {
  if (cents == null) return "";
  const n = cents < 0n ? -cents : cents;
  return (cents < 0n ? "-" : "") + n/100n + "." + String(n%100n).padStart(2,"0");
}

export const blankPart = () => ({index:null, name:"", spec:"", per:"", revised:""});

export function kitDraft(example) {
  if (!example) return {rate:null, sets:"", expected:"", basis:"", reply:"", parts:[blankPart()]};
  return {
    rate:1, sets:"2", expected:"2", basis:"模拟装箱单 A7 · 同车型、同税，均不含工时", reply:"模拟复报 B2",
    parts:[
      {index:0, name:"摩擦片", spec:"F8", per:"2", revised:"125"},
      {index:1, name:"卡簧", spec:"C1", per:"1", revised:"50"},
    ],
  };
}

// The ordinary per-line audit remains authoritative. A kit is an independent,
// signed what-if comparison. Never add it to matchedExcessTotal or the journal.
export function auditKit(draft, {repairs, catalog, audits}) {
  const rate = at(catalog,draft.rate);
  const sets = count(draft.sets), expected = count(draft.expected);
  const unit = rate && isYuan(rate) ? centsOf(rate.price) : null, base = amount(unit,sets);
  const common = [];
  if (rate && !isYuan(rate)) common.push("合同币种不明或非人民币");
  else if (rate?.unit !== "套" || missing(rate.name) || missing(rate.spec) || !(unit > 0n))
    common.push("请选择有名称、规格和有效套价的合同行");
  if (!sets) common.push("套数应为正整数");
  if (missing(draft.basis)) common.push("请补换算依据并确认同一计价范围");
  const check = rate && kitRateCheck(rate,catalog);
  const refs = new Map(), dates = new Set();
  for (const part of draft.parts) {
    const row = at(repairs,part.index);
    const id = key(row?.source);
    if (id) refs.set(id,(refs.get(id) || 0)+1);
    if (row?.asOf) dates.add(row.asOf);
  }
  if (dates.size > 1) common.push("散件核价基准日不一致");
  const dup = [...refs.values()].reduce((s,n) => s+n-1,0);
  const gap = expected ? Math.max(0,expected-refs.size) : null;
  const rows = draft.parts.map(part => {
    const row = at(repairs,part.index), audit = at(audits,part.index);
    const reasons = [...common];
    const per = count(part.per), qty = count(row?.qty);
    const need = per && sets ? BigInt(per)*BigInt(sets) : null;
    if (!per) reasons.push("每套件数应为正整数");
    if (!row || !audit) reasons.push("请选择报价原行");
    else {
      if (refs.get(key(row.source)) > 1) reasons.push("重复引用，同源行全部暂停");
      if (row.unit !== "件") reasons.push("仅支持按件报价");
      if (missing(part.name) || key(part.name) !== key(row.name)) reasons.push("清单名称缺失或不符");
      if (missing(part.spec) || missing(row.spec) || part.spec.trim() !== row.spec) reasons.push("规格缺失或不符");
      if (!qty) reasons.push("原报价件数须为正整数");
      else if (need && need !== BigInt(qty)) reasons.push("件数不符，应报 " + need + " 件，原报 " + qty + " 件");
      if (audit.match) reasons.push("原单已有独立件价匹配，须人工排除重复计价");
      else if (audit.status === "review") reasons.push(audit.reason);
      if (row.photo && row.amount == null) reasons.push("照片报价须补原单行金额");
      const issue = check?.(row);
      if (issue) reasons.push(issue);
    }
    const first = row && isYuan(row) ? amount(centsOf(row.price),qty) : null;
    if (row && !(centsOf(row.price) > 0n)) reasons.push("首报单价无效或为零，请人工核查");
    const later = row && isYuan(row) && /^\d+(\.\d{1,2})?$/.test(part.revised.trim()) ? amount(centsOf(part.revised),qty) : null;
    const replyIssue = missing(draft.reply) ? "缺复报出处" : later == null ? "补正复报单价或件数" : "";
    const naive = first != null && unit > 0n ? first - unit*BigInt(qty) : null;
    return {part, row, need, first, later, naive, reasons, replyIssue};
  });
  const ok = rows.filter(r => !r.reasons.length).length;
  const issues = [...common];
  if (!expected || draft.parts.length !== expected) issues.push("请按独立清单核对部件行数");
  const bad = rows.findIndex(r=>r.reasons.length);
  if (dup) issues.push("重复引用 " + dup + " 次，请检查清单第 " +
    rows.flatMap((r,i)=>refs.get(key(r.row?.source)) > 1 ? [i+1] : []).join("、") + " 行");
  else if (bad !== -1 && !common.length) issues.push("清单第 " + (bad+1) + " 行 · " + rows[bad].reasons[0]);
  const total = issues.length ? null : sum(rows.map(r=>r.first));
  const revised = total == null || rows.some(r=>r.replyIssue) ? null : sum(rows.map(r=>r.later));
  return {rate, rows, gap, dup, ok, issues, base, total, revised,
    naive:sum(rows.map(r=>r.naive)), delta:total == null ? null : total-base,
    after:revised == null ? null : revised-base, change:revised == null ? null : revised-total};
}

// Aggregate fields occur only once, even when a reviewer sums spreadsheet columns.
export function kitExport(draft, data, result) {
  const {rate, rows, issues, gap, dup, base, total, revised, delta, after, change, naive} = result;
  return rows.map(({row,part,need,first,later,reasons,replyIssue},i) => ({
    工作单:data.example ? "独立合成演练" : data.documentLabel, 复核号:data.example ? "" : data.reviewCode,
    口径:"人民币元 · 人工试算，不计入全单，差额不等于节省", 套件:rate?.name, 套件规格:rate?.spec,
    合同行:rate?.source, 合同版本:rate && contractLabel(rate), 有效期:rate && periodText(rate),
    合同税口径:rate?.tax, 合同币种:rate?.currency ?? "模板人民币", 合同单位:rate?.unit, 合同单价:rate?.price, 套数:draft.sets,
    应有行数:draft.expected, 人工换算依据:draft.basis, 清单序号:i+1, 清单部件:part.name,
    清单规格:part.spec, 每套件数:part.per, 应报件数:need?.toString(), 报价原行:row?.source,
    报价部件:row?.name, 报价规格:row?.spec, 报价单位:row?.unit, 基准日:row?.asOf, 报价税口径:row?.tax,
    报价币种:row?.currency ?? "模板人民币", 报价件数:row?.qty, 首报单价:row?.price, 首报行额:decimalText(first), 复报出处:draft.reply,
    复报单价:part.revised, 复报行额:decimalText(later), 复报待补:replyIssue,
    首报检查:reasons.length ? "暂不可核价" : "可核价", 待核原因:reasons.join("；"),
    整套检查:issues.join("；") || "可比，交核价岗复核", 缺少独立引用:i ? "" : gap, 重复多引:i ? "" : dup,
    套价合计:i ? "" : decimalText(base), 首报合计:i ? "" : decimalText(total), 复报合计:i ? "" : decimalText(revised),
    首报减合同:i ? "" : decimalText(delta), 复报减合同:i ? "" : decimalText(after),
    复报减首报:i ? "" : decimalText(change), 错误示范勿使用:i ? "" : decimalText(naive),
  }));
}
