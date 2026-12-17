import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import Papa from "papaparse";
import { buildEvidencePack, evidencePlan, detailsCsv } from "../src/repair-pack.js";
import { currentReply, registerQuote } from "../src/repair-ledger.js";

const hash = value => createHash("sha256").update(value).digest("hex");
function item(name, text) {
  const type = "text/csv", lastModified = 12345;
  const file = new File([text],name,{type,lastModified});
  const id = hash(JSON.stringify([name,type,lastModified,hash(text)]));
  return {file,ref:{id,name,type,size:file.size,lastModified}};
}
const repair = item("../模拟报价.csv","电瓶,2,520");
const contract = item("=合同.csv","电瓶,480");
const reply = item("回函.csv","电瓶,490");
const files = new Map([repair,contract,reply].map(x=>[x.ref.id,x.file]));
const retrieve = ref=>files.get(ref.id);
const live = {price:490,at:"2026-12-17T00:00:00Z",source:"回函.csv 第3行",ref:reply.ref};
const record = {events:[{price:490,source:live.source,at:live.at,replyId:reply.ref.id}], revisedPrice:490, responses:[live]};
const plan = evidencePlan({repair,contract},[record,{responses:[{...live,source:"回函.csv 第2行",price:null}]}]);
const options = {plan, retrieve, report:"内部全单",details:detailsCsv([{单价:490,评语:" =2+2"}])};

test("one local archive preserves all three originals and maps both responses without duplicating their file", async ()=>{
  const zip = await buildEvidencePack(options);
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.equal(Object.keys(entries).length,8);
  assert.equal(strFromU8(entries["原件/01-维修单.csv"]),"电瓶,2,520");
  assert.ok(Object.keys(entries).every(path=>!path.includes("..") && !path.includes("=")));
  assert.equal(strFromU8(entries["原件/03-回函.csv"]),"电瓶,490");
  assert.ok(strFromU8(entries["核价明细.csv"]).includes("' =2+2"));
  const index = Papa.parse(strFromU8(entries["原件索引.csv"]),{header:true}).data;
  assert.equal(index.length,3);
  assert.equal(index[1].原文件名,"'=合同.csv");
  assert.equal(index[2].当前复报明细,"1");
  assert.equal(index[2].原件标识,reply.ref.id);
  assert.match(index[2].关联明细与出处,/明细 1 .*第3行.*明细 2 .*第2行/);
  const lines=strFromU8(entries["SHA256SUMS.txt"]).trim().split("\n");
  assert.equal(lines.length,7);
  for(const line of lines){
    const [sha,path] = line.split("  ");
    assert.equal(sha,hash(entries[path]));
  }
});

test("missing files, wrong contents of the same size and stale metadata cannot be packaged",async ()=>{
  assert.throws(()=>evidencePlan({repair},[]),/合同/);
  assert.throws(()=>evidencePlan({repair,contract},[{responses:[{}]}]),/回函/);
  await assert.rejects(buildEvidencePack({...options,retrieve:r=>r===reply.ref?null:retrieve(r)}),/回函原件读取失败/);
  const changed = item("回函.csv","电瓶,400");
  await assert.rejects(buildEvidencePack({...options,retrieve:r=>r===reply.ref?changed.file:retrieve(r)}),/回函原件与存档标识不符/);
  const wrongName = {...contract,ref:{...contract.ref,name:"其他合同.csv"}};
  const wrongPlan = evidencePlan({repair,contract:wrongName},[]);
  await assert.rejects(buildEvidencePack({...options,plan:wrongPlan}),/合同原件与存档标识不符/);
});

test("same filename, source row and price in a second reply point to the new attachment, never to a manual quote",()=>{
  const next = structuredClone(record);
  next.responses.push({...live,price:null,source:"附注",at:"2026-12-17T00:00:01Z"});
  assert.equal(currentReply(next).ref.id,reply.ref.id);
  const ref = item("回函.csv","电瓶,490,确认为原规格").ref;
  const at = "2026-12-17T00:00:02Z";
  assert.equal(registerQuote(next,{price:490},live.source,at,ref.id),true);
  next.responses.push({...live,ref,at});
  assert.equal(currentReply(next).ref.id,ref.id);
  assert.equal(registerQuote(next,{price:490},live.source),false);
  registerQuote(next,{price:485},live.source);
  assert.equal(currentReply(next),null);
  assert.match(evidencePlan({repair,contract},[next]).summary,/明细 1.*手填/);
  registerQuote(next,null,"");
  assert.equal(currentReply(next),null);
});
