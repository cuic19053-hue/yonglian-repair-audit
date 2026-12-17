import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import Papa from "papaparse";
import {auditRepair, parseRepairTable, parseContractTable, matchedExcessTotal} from "../src/repair-audit.js";
import {auditKit, kitDraft, kitExport, decimalText} from "../src/repair-kit.js";

function fixture() {
  const read = kind => Papa.parse(readFileSync(new URL("../samples/模拟套件-"+kind+".csv",import.meta.url),"utf8"),
    {delimiter:",",skipEmptyLines:true}).data;
  const repairs = parseRepairTable(read("报价"),"测试报价.csv");
  const catalog = parseContractTable(read("价目"),"测试合同.csv");
  return {repairs,catalog,draft:kitDraft(true)};
}
function run({repairs,catalog,draft}) {
  return auditKit(draft,{repairs,catalog,audits:auditRepair(repairs,catalog)});
}

test("SS02 两套按一次基准复算，保留原行、原核价和独立复报口径",()=>{
  const data = fixture(), before = structuredClone(data);
  const r = run(data);
  assert.deepEqual([r.base,r.naive,r.total,r.delta,r.revised,r.after,r.change],
    [64000n,-125000n,67000n,3000n,60000n,-4000n,-7000n]);
  assert.deepEqual(data,before);
  assert.equal(matchedExcessTotal(auditRepair(data.repairs,data.catalog)),0);
  const exported = kitExport(data.draft,data,r);
  assert.match(exported[0].合同行,/第3行/);
  assert.equal(exported[0].首报减合同,"30.00");
  assert.equal(exported[1].首报减合同,"");
  assert.equal(exported[1].复报行额,"100.00");
});

test("SS02 引用冲突全组暂停，包括全角、空格、零宽字符，缺行单列",()=>{
  for (const byIndex of [false,true]) {
    const data = fixture();
    if (byIndex) data.draft.parts[1].index = 0;
    else {
      data.repairs[0].source = "Q1";
      data.repairs[1].source = " ｑ\u200b１";
    }
    const r = run(data);
    assert.deepEqual([r.dup,r.gap,r.ok,r.total,r.change],[1,1,0,null,null]);
    assert.ok(r.rows.every(row=>row.reasons.join().includes("重复引用")));
  }
  const data = fixture();
  data.draft.parts.pop();
  const r = run(data);
  assert.deepEqual([r.gap,r.ok,r.delta,r.naive],[1,1,null,-72000n]);
});

test("SS02 缺规格、占位规格、换算依据、非正整数和错误件数均不得判整套",()=>{
  for (const edit of [
    d=>d.draft.basis=" ", d=>d.draft.basis="待确认", d=>d.draft.expected="1",
    d=>d.draft.sets="0",d=>d.draft.sets="1.5", d=>d.draft.parts[0].per="3",
    d=>d.draft.parts[1].per="0.5", d=>d.draft.parts[1].name="错件",
    d=>d.draft.parts[0].index=null,d=>d.draft.parts[0].spec="",
    d=>d.repairs[0].spec=d.draft.parts[0].spec="待确认",d=>d.repairs[1].spec="",
    d=>d.repairs[0].unit="只",d=>d.draft.rate=null,
  ]) {
    const d=fixture(); edit(d);
    const r=run(d);
    assert.equal(r.delta,null,String(edit));
    assert.equal(r.after,null);
    assert.ok(r.issues.length);
  }
});

test("SS02 原单证据检查、有效版本、税口径和独立单价匹配不可绕过",()=>{
  for(const edit of [
    d=>d.catalog[1].hiddenSheet=true, d=>d.repairs[0].hiddenEvidence="隐藏行",
    d=>d.catalog[1].formulas={price:"E1"},d=>d.repairs[1].formulas={qty:"D3"},
    d=>d.repairs[0].amount="56",d=>d.draft.rate=0,d=>d.catalog[0].end="2026-12-31",
    d=>d.repairs[0].contractId="错误编号",d=>d.repairs[0].version="A",
    d=>d.repairs[0].tax="未税", d=>d.repairs[1].asOf="2026-11-25",
    d=>d.repairs[0].price=0, d=>d.catalog[1].price=0,
    d=>d.catalog.push({...d.catalog[1],name:"摩擦片",spec:"F8",unit:"件",price:120}),
  ]) {
    const d=fixture(); edit(d);
    const r=run(d);
    assert.equal(r.total,null,String(edit));
    assert.ok(r.rows.some(row=>row.reasons.length));
  }
  const d=fixture();
  d.repairs[0].currency="USD";
  assert.equal(run(d).rows[0].first,null);
  d.catalog[1].currency="USD";
  assert.equal(run(d).base,null);
});

test("SS02 复报缺出处、缺行或多于两位小数，保留可核首报，不沿用旧价",()=>{
  for (const text of ["","0","0.001","1e2","-3","=1+2",null]) {
    const d=fixture();
    if (text === null) d.draft.reply="";
    else d.draft.parts[0].revised=text;
    const r=run(d);
    assert.deepEqual([r.delta,r.revised,r.change,r.after],[3000n,null,null,null]);
    assert.ok(r.rows[0].replyIssue);
  }
});

function independent(sets,price,items) {
  const {repairs:[quote],catalog:[,rate]}=fixture();
  const repairs = items.map(([per,cost],i)=>({...quote,name:"部件"+i,spec:"T"+i,qty:sets*per,price:cost,
    amount:(sets*per*cost).toFixed(2),source:"模拟变体 第"+(i+2)+"行"}));
  const parts = repairs.map(({name,spec},index)=>({name,spec,index,per:String(items[index][0]),revised:String(items[index][2])}));
  return run({repairs,catalog:[{...rate,price}],draft:{rate:0,sets:String(sets),expected:String(parts.length),parts,basis:"合成清单 T",reply:"合成复报价 R"}});
}

test("SS02 留出变体，4 套三种件，首报高 0.80，复报低 1.20",()=>{
  const r=independent(4,60,[[2,16.45,16.40],[3,2.30,2.25],[1,20.40,20.15]]);
  assert.deepEqual([r.naive,r.delta,r.after,r.change].map(decimalText),["-1199.20","0.80","-1.20","-2.00"]);
});

test("SS02 持平与反例，恰好一套一件时两种计算一致",()=>{
  const equal=independent(3,127.45,[[4,12.35,12.30],[2,28.75,28.60],[1,20.55,21.05]]);
  assert.deepEqual([equal.naive,equal.delta,equal.after],[-229410n,0n,0n]);
  const r=independent(3,100,[[1,105,101]]);
  assert.deepEqual([r.naive,r.delta,r.after],[1500n,1500n,300n]);
});
