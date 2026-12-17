import Papa from "papaparse";
import { Zip, ZipPassThrough, strToU8 } from "fflate";
import { currentReply } from "./repair-ledger.js";
import { contractKeys, contractName } from "./repair-sources.js";

export const detailsCsv = rows => "\uFEFF" + Papa.unparse(rows, { escapeFormulae: /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u });
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
  byte => byte.toString(16).padStart(2,"0")).join("");

// Only the applied order is in scope. Ignore import drafts, other vehicles,
// session credentials, history snapshots and unrelated workspace files.
export function evidencePlan(originals, records) {
  const files = [];
  const add = (role, ref) => {
    if (!ref?.id) throw Error(role + "缺少存档原件。请返回核价，导入两份原件并确认保存成功。");
    // User filenames are metadata only. All archive paths are generated here.
    const ext = role === "回函" ? "csv" : /\.(csv|xlsx|png|jpe?g)$/i.exec(ref.name)?.[1].toLowerCase();
    if (!ext) throw Error(role + "的文件格式无法核实，请检查原件。");
    const path = "原件/" + String(files.length+1).padStart(2,"0") + "-" + role + "." + ext;
    const item = {role,ref,path,lines:[],current:[]};
    files.push(item);
    return item;
  };
  add("维修单",originals.repair?.ref);
  const keys = contractKeys(originals);
  if (!originals.contract) throw Error("合同缺少存档原件。请返回核价，导入两份原件并确认保存成功。");
  for (const key of keys) add(contractName(key,keys.length > 1), originals[key].ref);
  const replies = new Map(), manual = [];
  records.forEach((record,index)=>{
    const live = currentReply(record);
    if (record?.revisedPrice != null && !live) manual.push(index+1);
    for (const response of record?.responses ?? []) {
      const ref = response.ref;
      if (!replies.has(ref?.id)) replies.set(ref?.id,add("回函",ref));
      const item = replies.get(ref.id);
      item.lines.push("明细 " + (index+1) + " · " + response.source);
      if (live === response) item.current.push(index+1);
    }
  });
  const summary = "维修单 1 份，合同 " + keys.length + " 份，回函 " + replies.size + " 份。"+
    (manual.length ? "明细 " + manual.join("、") + " 的复报为手填或未附原件。" : "");
  return {files, summary};
}

async function verifiedBytes(item, retrieve) {
  const {ref, role} = item;
  let file, bytes;
  try {
    file = await retrieve(ref);
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw Error(role + "原件读取失败。请检查工作区后重试。");
  }
  const hash = await digest(bytes);
  // Same file identity as backend/service.mjs. The raw content hash is also
  // recorded separately so an offline reviewer can check each extracted file.
  const id = await digest(strToU8(JSON.stringify([file.name,file.type,file.lastModified,hash])));
  if (id !== ref.id || bytes.length !== ref.size || file.name !== ref.name ||
      file.type !== ref.type || file.lastModified !== ref.lastModified)
    throw Error(role + "原件与存档标识不符。请检查文件后重试。");
  return {bytes,hash};
}

export async function buildEvidencePack({plan, details, report, retrieve, progress, reviewCode = "", revision}) {
  const chunks = [], index = [], hashes = [];
  // Pass through one verified original at a time without recompressing photos
  // or workbooks. No download is offered until the last file is verified.
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(new Blob([chunk]));
  });
  function append(path, bytes, hash) {
    const part = new ZipPassThrough(path);
    zip.add(part);
    part.push(bytes,true);
    hashes.push(hash + "  " + path);
  }
  async function textFile(path, text) {
    const bytes = strToU8(text);
    append(path,bytes,await digest(bytes));
  }
  for (const [i,item] of plan.files.entries()) {
    progress?.(i+1,plan.files.length);
    const {ref,path,role} = item;
    const {bytes,hash} = await verifiedBytes(item,retrieve);
    append(path,bytes,hash);
    index.push({
      材料:role, 包内路径:path, 原文件名:ref.name, 原件标识:ref.id, 文件内容SHA256:hash,
      复核号:reviewCode, 历史版本:revision ?? "",
      字节数:ref.size, 类型:ref.type, 原修改时间戳毫秒:ref.lastModified,
      关联明细与出处:item.lines.join(" | ") || "全单", 当前复报明细:item.current.join("、"),
    });
  }
  await textFile("全单复核表.html",report);
  await textFile("核价明细.csv",details);
  await textFile("原件索引.csv",detailsCsv(index));
  await textFile("先读我.txt","\uFEFF"+[
    "一单查价  /  车辆维修全单复核包  /  扩展 SS02 · 原表无直接对应行",
    "仅供内部人工复核。含合同单价、内部意见及整份原件，回函可能含未登记内容。请先核实来源。",
    reviewCode ? "复核号 " + reviewCode + "。请核对同号材料，在原工作区的历史版本中搜索此号可找回已存结果。" : "此记录暂无复核号，请核对原件与记录。",
    ...(revision ? ["历史版本 #" + revision + "。金额按当前规则重算，原始记录以当时保存的凭据为准。"] : []),
    plan.summary,
    "",
    "1. 解压后打开全单复核表.html，可离线阅读或打印。核价明细.csv 可用于逐行重算。",
    "2. 按明细序号、原件标识和原件索引.csv 查找报价、合同及回函。按对应文件的工作表、行号或照片位置核实。",
    "3. 逐行计算超出合同的正单价差乘原数量，四舍五入到分。待核不计，低价不冲抵。复报替代当次单价，不与首次相加。",
    "4. 变化不代表已节省。是否适用合同、回函真实性及最终处置仍需人工裁定。",
    "5. SHA256SUMS.txt 按解压后的原始字节列出摘要。可用于比对文件，不能证明签发人身份。",
  ].join("\r\n")+"\r\n");
  const manifest = new ZipPassThrough("SHA256SUMS.txt");
  zip.add(manifest);
  manifest.push(strToU8(hashes.join("\n")+"\n"),true);
  zip.end();
  const suffix = (reviewCode ? "-" + reviewCode : "") + (revision ? "-历史" + revision : "");
  return new File(chunks,"SS02-车辆维修内部复核包" + suffix + ".zip",{type:"application/zip"});
}
