import { test } from "node:test";
import assert from "node:assert/strict";
import Papa from "papaparse";
import { auditRepair, demoRepairs, demoContract } from "../src/repair-audit.js";
import { createRequest, inspectReplies, applyReplies } from "../src/repair-replies.js";
import { registerQuote, totals } from "../src/repair-ledger.js";

function fixture(){
  const repairs = structuredClone(demoRepairs);
  const audits = auditRepair(repairs,demoContract);
  const followUps = audits.map(result=>result.status==="ok"?null:{status:"待处置",note:"内部采购意见"});
  const state = {repairs,audits,followUps};
  const csv=createRequest(state,new Set([0,1,2,3]));
  const [headers,...rows] = Papa.parse(csv).data;
  return {state,csv,rows,headers,read:data=>inspectReplies(state,Papa.unparse([headers,...data]),"模拟-回函.csv")};
}

test("outbound columns omit internal fields, reordered responses attach to their physical records and replay is blocked",()=>{
  const {state,rows,read,csv}=fixture();
  assert.doesNotMatch(rows.map(row=>row.slice(1).join(",")).join("\n"),/内部采购意见|合同|480|520\.00|DEMO|\.xlsx|\.csv|示范车/);
  assert.equal(rows.length,3);
  rows[0][8]="490.00";
  rows[0][10]="函 01";
  rows[1][9]="补 AF-20 型号照片";
  const incoming=[rows[1],rows[2],rows[0]];
  const entries=read(incoming);
  assert.ok(entries[1].empty);
  assert.equal(entries[0].i,1);
  assert.equal(entries[2].i,0);
  assert.match(entries[2].source,/第4行.*函 01/);
  const valid = entries.filter(e=>e.key);
  applyReplies(state,valid,{id:"sample",name:"模拟-回函.csv"});
  assert.equal(state.followUps[0].revisedPrice,490);
  assert.equal(state.followUps[1].responses[0].note,"补 AF-20 型号照片");
  assert.equal(state.followUps[1].note,"内部采购意见");
  assert.equal(state.followUps[1].status,"待处置");
  assert.ok(!state.followUps[1].revisedPrice);
  assert.equal(totals(state.repairs,state.audits,state.followUps).latest,20);
  assert.match(read(incoming)[2].error,/过期/);
  assert.throws(()=>applyReplies(state,valid,{}),/变化/);
});

test("duplicates, altered unit/specification, mixed tax, pending price and invalid decimals are held back",()=>{
  const {rows,read,state}=fixture();
  rows[0][8]="490";
  const [first,second]=read([rows[0],rows[0]]);
  assert.ok(first.error && second.error);
  for(const col of [1,2,3,4,5,6,7]) {
    const changed=rows[0].slice();
    changed[col]+="变";
    assert.match(read([changed])[0].error,/内容有变/);
  }
  for(const price of ["-1","49e1","490.001","=1+1","480元"]) {
    rows[0][8]=price;
    assert.match(read([rows[0]])[0].error,/单价/);
  }
  rows[1][8]="100";
  assert.match(read([rows[1]])[0].error,/待核/);
  assert.throws(()=>inspectReplies(state,"回填码,错误列\n1,2","foo.csv"),/表头/);
  assert.equal(state.followUps[0].revisedPrice,undefined);
});

test("stale quotes and verified records are rejected before any mutation, the same line cannot be applied twice",()=>{
  const {rows,read,state}=fixture();
  rows[0][8]="490";
  rows[1][9]="需补型号";
  const entries=read(rows).slice(0,2);
  assert.throws(()=>applyReplies(state,[entries[0],entries[0]],{}),/变化/);
  state.followUps[1].status="已核实";
  assert.throws(()=>applyReplies(state,entries,{}),/变化/);
  assert.equal(state.followUps[0].revisedPrice,undefined);
  registerQuote(state.followUps[0],{price:485},"新回函");
  assert.match(read(rows)[0].error,/过期/);
  assert.equal(state.followUps[0].revisedPrice,485);
});
