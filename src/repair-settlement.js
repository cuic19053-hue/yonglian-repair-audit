import Papa from "papaparse";
import { centsOf, isYuan, taxBasis } from "./repair-audit.js";
import { lineLedger, contractLabel, periodText } from "./repair-ledger.js";
import { decimalText } from "./repair-kit.js";

export const maxLines = 50;
export const fields = {bill:"结算单号",line:"行号",name:"配件名称",spec:"规格",unit:"单位",qty:"数量",price:"维修单价",tax:"税口径"};
export const blankLine = () => Object.fromEntries(Object.keys(fields).map(key => [key,""]));
export const emptyPlan = () => ({order:"",allowed:"",change:"",extra:"0",receipt:"",received:"",expected:"",same:false,lines:[]});
const clean = v => String(v ?? "").normalize("NFKC").trim().replace(/\s+/gu," ");
const id = v => clean(v).toUpperCase().replace(/[\s\p{Cf}]/gu,"");
const missing = v => /^(?:[-—?/]+|无|不详|未知|待核|待补|待定|待确认|未确认|N\/?A|NULL)?$/.test(id(v));
const count = v => /^(?:0|[1-9]\d{0,7})$/.test(clean(v)) ? Number(clean(v)) : null;
const lineKey = l => !missing(l.bill) && /^[0-9]{1,8}$/.test(clean(l.line)) && +clean(l.line)>0
  ? id(l.bill)+"#"+Number(clean(l.line)) : null;
const cash = v => /^\d{1,10}(?:\.\d{1,2})?$/.test(clean(v)) ? centsOf(clean(v)) : null;

export function readBills(text, filename, asOf) {
  const {data,errors} = Papa.parse(text.replace(/\r\n?/g,"\n"),{delimiter:",",skipEmptyLines:"greedy"});
  const [header,...rows] = data;
  const titles = [...Object.values(fields),"币种","核价基准日"];
  if (errors.length || !header || header.length!==titles.length || titles.some(k=>!header.includes(k)))
    throw Error("表头或格式不符，请按模板另存 UTF-8 CSV，保留全部列。");
  if (!rows.length || rows.length>maxLines) throw Error("每项请提供 1 至 "+maxLines+" 行结算明细。");
  return rows.map((r,i)=>{
    const get = k => r[header.indexOf(k)]?.trim();
    const fail = reason => { throw Error("数据第 "+(i+1)+" 条"+reason+"，请核对原件后重试。"); };
    if (r.length!==titles.length || r.some(v=>v.length>120 || /[\r\n\u0000\uFFFD]/.test(v))) fail("列数、编码或长度异常");
    if (!isYuan({currency:get("币种")}) || !asOf || get("核价基准日")!==asOf) fail("须为人民币且核价基准日与本行一致");
    const line = Object.fromEntries(Object.entries(fields).map(([key,title])=>[key,get(title)]));
    return {...line,source:filename+" · 数据第 "+(i+1)+" 条",original:JSON.stringify(line)};
  });
}

// Index by document AND physical line. A split can be legitimate. The same
// physical line cannot silently support two items in the applied order.
export function billIndex(plans) {
  const owners = new Map();
  for (const [index,plan] of Object.entries(plans)) {
    for (const l of plan.lines) {
      const key = lineKey(l);
      if (!key) continue;
      if (!owners.has(key)) owners.set(key,[]);
      owners.get(key).push(Number(index));
    }
  }
  return owners;
}

// No ordering assumption about which billed units lack support. Both extremes
// are attainable for integer quantities. Never add the two shortfalls together.
function bounds(lines, gap) {
  const byPrice = [...lines].sort((a,b)=>a.price<b.price ? -1 : a.price>b.price ? 1 : 0);
  function allocate(parts) {
    let left = gap, total = 0n;
    for (const l of parts) {
      const n = Math.min(left,l.qty);
      total += BigInt(n)*l.price;
      left -= n;
    }
    return decimalText(total);
  }
  return [allocate(byPrice),allocate(byPrice.reverse())];
}

export function reconcile(data,index,plan,owners = billIndex({...data.settlements,[index]:plan})) {
  const row = data.repairs[index], audit = data.audits[index];
  const ledger = lineLedger(row,audit,data.followUps[index]);
  const rate = audit.match;
  const issues = [];
  const allowed = count(plan.allowed), extra = count(plan.extra), received = count(plan.received);
  const authorized = allowed===null || extra===null ? null : allowed+extra;
  if (!rate) issues.push("先核对报价原行 · "+audit.reason);
  if (!Number.isSafeInteger(row.qty)) issues.push("仅支持整件计数，请人工核对原报价数量");
  if (!plan.lines.length) issues.push("请导入或添加结算行");
  if (plan.lines.length && count(plan.expected)!==plan.lines.length)
    issues.push("应有行数"+(count(plan.expected) ?? "未填")+"，已录 "+plan.lines.length+" 行，请对照结算原件");
  if (allowed===null || missing(plan.order)) issues.push("补委托单原行和数量");
  if (extra===null || (extra>0 && missing(plan.change)) || (!missing(plan.change) && !extra))
    issues.push("核对追加数量与追加单原行，无追加填 0 并留空出处");
  if (received===null || missing(plan.receipt)) issues.push("补完工验收原行和数量");
  const refs = [plan.order,plan.receipt,...(extra?[plan.change]:[])].filter(v=>!missing(v)).map(id);
  if (new Set(refs).size!==refs.length) issues.push("委托、追加和验收出处重复，请分别标明凭据原行");
  const rows = plan.lines.map((l,i)=>{
    const problems = [];
    const qty = count(l.qty), price = cash(l.price);
    const key = lineKey(l);
    const peers = owners.get(key) ?? [];
    if (!key) problems.push("补结算单号和正整数行号");
    else if (peers.length>1) {
      const other = [...new Set(peers.filter(n=>n!==index).map(n=>n+1))];
      problems.push("结算原行重复"+(other.length?"，也见报价明细 "+other.join("、"):"，请核对行号"));
    }
    for (const k of ["name","spec","unit"]) {
      if (missing(l[k]) || clean(l[k])!==clean(row[k])) problems.push(fields[k]+"须核对「"+(row[k] || "待补")+"」");
    }
    if (!taxBasis(l.tax) || taxBasis(l.tax)!==taxBasis(row.tax)) problems.push("税口径须核对「"+(row.tax || "待补")+"」");
    if (!qty) problems.push("数量须为 1 至 99999999 的整数");
    if (price===null) problems.push("单价须为非负人民币金额，整数最多 10 位，小数最多两位");
    if (problems.length) issues.push("第 "+(i+1)+" 条 · "+problems.join("，"));
    const flags = [];
    if (rate && price!==null && !problems.length) {
      if (price>centsOf(rate.price)) flags.push("高于合同");
      if (price>centsOf(ledger.price)) flags.push(ledger.quote?"高于复报":"高于首报");
    }
    return {qty,price,problems,flags};
  });
  if (!plan.same) issues.push("经办核对同车、同工单、同范围后勾选确认");
  const held = issues.length>0;
  const valid = rows.filter(r=>!r.problems.length).length;
  const total = held ? null : rows.reduce((s,r)=>s+r.qty,0);
  const cap = held ? null : Math.min(authorized,received);
  const gap = held ? null : Math.max(0,total-cap);
  const [low,high] = gap ? bounds(rows,gap) : ["",""];
  const priceAlerts = rows.filter(r=>r.flags.length).length;
  const u = row.unit || "件";
  const reasons = [];
  if (!held) {
    if (total>authorized) reasons.push("超委托 "+(total-authorized)+" "+u+"，补追加依据");
    if (total>received) reasons.push("超验收 "+(total-received)+" "+u+"，查验收记录");
    if (priceAlerts) reasons.push(priceAlerts+" 行需采购复核单价");
    if (total<authorized || total<received) reasons.push("核实分批结算或未完工余量");
  }
  const title = held ? "暂停合计" : gap ? gap+" "+u+" 缺少数量依据" :
    priceAlerts ? "数量未超 · 单价待核" : reasons.length ? "数量未超 · 有余量" : "数量相符";
  const action = held ? issues[0] : reasons.join(" · ") || "请复核岗回查三方原件，确认本次范围";
  return {rows,rate,ledger,allowed,extra,authorized,received,valid,total,cap,gap,low,high,priceAlerts,
    issues,held,title,action,state:held?"hold":reasons.length?"check":"fit"};
}

export function settlementRecords(data,index,plan,r) {
  const row = data.repairs[index], rate = r.rate;
  const ref = k => data.activeOriginals?.[k]?.ref?.id ?? "";
  return (plan.lines.length ? plan.lines : [blankLine()]).map((l,i)=>({
    复核号:data.reviewCode, 单据:data.documentLabel, 关联车档:data.vehicle?.code, 报价明细:index+1,
    报价原行:row.source, 报价原件标识:ref("repair"), 报价名称:row.name, 报价规格:row.spec, 报价单位:row.unit, 报价税口径:row.tax,
    报价数量:row.qty, 首报价:row.price, 最新复报:r.ledger.quote?.price, 复报出处:r.ledger.reference,
    核价基准日:row.asOf, 合同:rate && contractLabel(rate), 合同原行:rate?.source, 合同有效期:rate && periodText(rate),
    合同配件名:rate?.name, 合同规格:rate?.spec, 合同单位:rate?.unit, 最新复报原件标识:r.ledger.attachment,
    合同原件标识:rate && ref(rate.contractKey || "contract"), 合同价:rate?.price, 合同税口径:rate?.tax,
    同车同单同范围:plan.same?"人工已勾选":"待确认", 委托原行:plan.order, 委托量:plan.allowed, 追加原行:plan.change, 追加量:plan.extra,
    验收原行:plan.receipt, 验收量:plan.received, 应有行数:plan.expected,
    来源:l.source || (plan.lines.length?"手录":""), 导入原值:l.original,
    ...Object.fromEntries(Object.entries(fields).map(([k,title])=>[k==="price"?"结算单价":title,l[k]])),
    行核对:[...(r.rows[i]?.problems || []),...(r.rows[i]?.flags || [])].join("；"),
    结算合计:i?"":r.total, 数量依据上限:i?"":r.cap, 缺证数量:i?"":r.gap, 涉及下限元:i?"":r.low, 涉及上限元:i?"":r.high,
    结论:r.title, 复核动作:r.held?r.issues.join(" / "):r.action,
    口径:"人民币。合计仅列首行。缺证数取结算超过委托含追加、超过验收两者中的较大正数。按单价升序及降序依次取缺证数。仅供复核，不计入原价差或付款。"
  }));
}
