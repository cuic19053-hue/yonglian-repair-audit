import test from "node:test";
import assert from "node:assert/strict";
import { auditRepair, demoRepairs, demoContract, evaluateRequote } from "../src/repair-audit.js";
import { totals, registerQuote, lineLedger, exportLine, openSummary, carryForward } from "../src/repair-ledger.js";

const results = auditRepair(demoRepairs,demoContract);
const record = () => ({status:"待处置",note:""});
test("the latest supplier response replaces one amount, not the original or previous evidence",()=>{
  const records = [record(),record(),record(),null];
  const [item] = records;
  const add = (price, source) => registerQuote(item,evaluateRequote(results[0],2,price),source);
  assert.equal(add(500,"函一"),true);
  assert.equal(add(500,"函一"),false);
  assert.equal(add(490,"函二"),true);
  const summary = () => totals(demoRepairs,results,records,true);
  assert.deepEqual(summary(),{count:1,pending:2,over:1,original:80,latest:20,split:""});
  const exported = exportLine(demoRepairs[0],results[0],item,0);
  assert.equal(exported.差额变化_最新减首次,-60);
  assert.equal(exported.复报出处,"函二");
  assert.match(exported.复报记录,/函一.*函二/);
  assert.match(exported.最新算式,/490.*480.*2.*20/);
  item.status="已核实";
  assert.deepEqual(summary(),{count:0,pending:2,over:0,original:0,latest:0,split:""});
  assert.equal(totals(demoRepairs,results,records).latest,20);
  assert.equal(exportLine(demoRepairs[0],results[0],item,0).未核实超价差额,"");
  item.status="待处置";
  add(450,"函三");
  assert.equal(summary().latest,0);
  assert.match(lineLedger(demoRepairs[0],results[0],item).after,/取 0.*0.00/);
  registerQuote(item,null,"");
  assert.equal(summary().latest,80);
  assert.equal(item.events.length,4);
  assert.match(exportLine(demoRepairs[0],results[0],item,0).复报记录,/函三.*撤销登记/);
  assert.equal(add(535,"函四"),true);
  assert.equal(summary().latest,110);
});

test("legacy quote with no current match stays visible but cannot affect totals",()=>{
  const legacy = {status:"待处置",revisedPrice:490};
  const x=exportLine(demoRepairs[1],results[1],legacy,1);
  assert.equal(x.维修方复报单价,"");
  assert.equal(x.最新差额,"");
  assert.match(x.复报记录,/旧版登记/);
  assert.equal(totals([demoRepairs[1]],[results[1]],[legacy],true).latest,0);
});

test("a sum past the exact cent limit is reported for recalculation in both ledgers",()=>{
  const rows = Array.from({length:10},(_,i)=>({...demoRepairs[0],name:"件"+i,source:"报价"+i,qty:1,price:10_000_000_000_000}));
  const rates=rows.map((r,i)=>({...demoContract[0],name:r.name,source:"合同"+i,price:0}));
  const checks=auditRepair(rows,rates);
  assert.ok(checks.every(x=>x.status==="over"));
  for (const onlyOpen of [true,false]) {
    const sum=totals(rows,checks,rows.map(record),onlyOpen);
    assert.equal(sum.latest,null);
    assert.match(openSummary(sum),/原超价 需复算.*需复算/);
  }
});

test("same file and current evidence only, never a reused row offset or a different vehicle",()=>{
  const originals={repair:{ref:{id:"one"}},contract:{ref:{id:"two"}}};
  const previous={originals,vehicle:{code:"模拟甲",date:"2026-01-05"},repairRows:demoRepairs,audits:results,
    followUps:[{...record(),revisedPrice:490},{...record(),note:"原行待补"},record(),null]};
  const next=structuredClone(previous);
  const check = doc => carryForward(previous,doc,auditRepair(doc.repairRows,demoContract));
  next.repairRows.reverse();
  assert.equal(check(next).kept,2);
  assert.equal(check(next).followUps[3].revisedPrice,490);
  next.repairRows[3].price=530;
  assert.equal(check(next).kept,1);
  assert.equal(check(next).followUps[3],null);
  next.vehicle.code="模拟乙";
  assert.equal(check(next).reset,2);
  next.vehicle=previous.vehicle;
  next.originals.contract.ref.id="different";
  assert.equal(check(next).kept,0);
});
