import Papa from "papaparse";
import { evaluateRequote, taxBasis } from "./repair-audit.js";
import { isOpen, money, registerQuote } from "./repair-ledger.js";

const headers = ["回填码","明细序号","配件名称","规格","单位","数量","报价税口径","需回复事项","复报单价","补充说明","回函编号"];
const fixed = headers.slice(0,8);
const escape = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u;
const clean = value => String(value ?? "").trim();
function requestText(result) {
  if (result.status === "over") return "请按相同规格、数量、单位和税口径复报单价（元）";
  if (result.status === "spec") return "请补型号、包装规格及计价单位依据";
  if (result.reason.includes("币种")) return "请明确原报价币种，附人民币报价凭据";
  if (result.reason.includes("报价引用")) return "请补原报价对应的合同编号及版本依据";
  if (result.reason.includes("隐藏")) return "请提供可见的配件、规格、数量及单价依据";
  if (result.reason.includes("公式")) return "请核对原始数值并附重算后的数值凭据";
  if (result.reason.includes("税口径")) return "请说明含税或未税口径，附同口径报价依据";
  if (result.reason.includes("重复报价")) return "请逐行说明维修工单号及实际使用数量";
  if (/金额|单价|小数点/.test(result.reason)) return "请确认数量、单价、行金额并附原单依据";
  return "请提供配件适用依据及对应凭据";
}

function fields(row, result, i) {
  return [String(i+1),row.name,row.spec,row.unit,row.qty,taxBasis(row.tax) ?? "待核",requestText(result)]
    .map(value => escape.test(clean(value)) ? "'" + clean(value) : clean(value));
}

export function requestRows({repairs, audits, followUps}) {
  return repairs.flatMap((row,i) => isOpen(followUps[i])
    ? [{ i, key: followUps[i].replyKey, values:fields(row,audits[i],i) }] : []);
}

export function createRequest(state, selected) {
  const rows = requestRows(state).filter(item => selected.has(item.i));
  if (!rows.length) throw Error("请选择要回填的明细。");
  const data = rows.map(({i,values}) => {
    const key = state.followUps[i].replyKey ??= "R-" + crypto.randomUUID();
    return [key,...values,"","",""];
  });
  return "\uFEFF" + Papa.unparse([headers,...data], {escapeFormulae:true});
}

export function inspectReplies(state, csv, name) {
  const {data,errors} = Papa.parse(csv, {delimiter:","});
  if (errors.length || !data[0] || data[0].length !== headers.length ||
      data[0].some((value,i)=>clean(value) !== headers[i])) throw Error("回填表头或格式不符，请使用当前工作区下载的 UTF-8 CSV。");
  const available = new Map(requestRows(state).filter(x=>x.key).map(x=>[x.key,x]));
  const counts = new Map();
  for (const row of data.slice(1)) {
    const key = clean(row[0]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const entries = [];
  for (let index=1;index<data.length;index++) {
    const cells = data[index].map(clean);
    if (cells.every(x=>!x)) continue;
    const [key, number, part, , , , , , price, note, reference] = cells;
    const original = available.get(key);
    const line = {line:index+1, label:"明细 " + (number || "待核") + " · " + (part || "未列名称")};
    entries.push(line);
    if (cells.length !== headers.length) line.error = "列数不符";
    else if (!original) line.error = "回填码过期、已核实或不属于当前单";
    else if (counts.get(key)>1) line.error = "回填码重复，相关行全部暂缓";
    else if (fixed.slice(1).some((_,i)=>cells[i+1] !== original.values[i])) line.error = "原行内容有变，请核对序号、配件、规格、单位、数量与税口径";
    else if (!price && !note) line.empty = true;
    else if (note.length > 800 || reference.length > 160) line.error = "说明不能超过 800 字，回函编号不能超过 160 字";
    else {
      const {i} = original;
      const result = state.audits[i];
      if (price && result.status !== "over") line.error = "待核行只收补充说明，请清空单价后重试";
      else {
        const quote = price ? evaluateRequote(result,state.repairs[i].qty,price) : null;
        if (price && !quote) line.error = "复报单价须为非负数，至多两位小数且在可计算范围内";
        else {
          const source = name + " 第" + line.line + "行" + (reference ? " · " + reference : "");
          Object.assign(line,{i,key,quote,note,source,reference});
          const record = state.followUps[i];
          line.info = [quote ? "单价 " + money(record.revisedPrice ?? state.repairs[i].price) + " → " + money(quote.price) +
            "，复报后差额 " + money(quote.excess) : "只登记说明，仍需人工核实", note, reference].filter(Boolean).join(" · ");
        }
      }
    }
  }
  if (!entries.length) throw Error("未找到回填行。");
  return entries;
}

export function applyReplies(state, entries, ref) {
  const keys = new Set();
  for (const entry of entries) {
    const record = state.followUps[entry.i];
    if (!entry.key || keys.has(entry.key) || !isOpen(record) || record.replyKey !== entry.key ||
        (entry.quote && state.audits[entry.i].status !== "over")) throw Error("当前单已变化，请重新核对回填表。");
    keys.add(entry.key);
  }
  const at = new Date().toISOString();
  for (const {i,key,source,note,quote} of entries) {
    const record = state.followUps[i];
    if (quote) registerQuote(record, quote, source, at, ref?.id);
    (record.responses ??= []).push({key,source,note,price:quote?.price ?? null,at,ref});
    delete record.replyKey;
  }
}

