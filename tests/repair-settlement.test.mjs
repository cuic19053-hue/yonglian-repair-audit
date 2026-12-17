import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import Papa from "papaparse";
import {auditRepair,demoRepairs,demoContract} from "../src/repair-audit.js";
import {readBills,emptyPlan,blankLine,reconcile,settlementRecords} from "../src/repair-settlement.js";
import {detailsCsv} from "../src/repair-pack.js";

const bills = readFileSync(new URL("../samples/模拟结算拆行.csv",import.meta.url),"utf8");
const data = {repairs:demoRepairs,audits:auditRepair(demoRepairs,demoContract),followUps:[{revisedPrice:490}],settlements:{}};
function plan(patch={}) {
  return {...emptyPlan(),order:"WT-1#2",allowed:"2",receipt:"YS-1#4",received:"3",expected:"2",same:true,
    lines:readBills(bills,"模拟结算拆行.csv",demoRepairs[0].asOf),...patch};
}
const run = p=>reconcile(data,0,p);
function frozen(p,pattern) {
  const r = run(p);
  assert.match(r.issues.join(),pattern);
  assert.deepEqual([r.total,r.cap,r.gap,r.low,r.high],[null,null,null,"",""]);
  for(const l of settlementRecords(data,0,p,r)) assert.ok(!l.缺证数量&&!l.结算合计&&!l.涉及上限元);
}

test("委托含追加与验收取较小数量，重叠缺口只算一次，价差独立",()=>{
  const p=plan({received:"2"});
  const r=run(p);
  assert.deepEqual([r.total,r.cap,r.gap,r.low,r.high,r.priceAlerts],[3,2,1,"480.00","480.00",0]);
  assert.deepEqual([data.audits[0].excess,r.ledger.latest],[80,20]);
  assert.match(r.action,/超委托.*超验收/);
  const a=run({...p,extra:"1",change:"Z1#3"});
  assert.match(a.action,/^超验收/);
  assert.equal(a.gap,1);
  const b=run({...p,extra:"1",change:"Z1#3",received:"3"});
  assert.deepEqual([b.state,b.gap,b.low],["fit",0,""]);
});
test("无出处、无确认、无原行或有占位符时不以报价数量代填",()=>{
  for(const [patch,re] of [
    [{lines:[]},/添加/],[{lines:[blankLine()]},/行号/],[{same:false},/勾选/],[{expected:"3"},/应有行数/],
    [{allowed:""},/委托/],[{order:" 待 补 "},/委托/],[{received:"-1"},/验收/],[{receipt:"—"},/验收/],
    [{change:"Z1"},/追加/],[{extra:"1"},/追加/],[{extra:"",change:"Z1"},/追加/],
    [{receipt:"ｗｔ-1 #2"},/重复/],[{extra:"1",change:"Ys-1#4"},/重复/],
  ]) frozen(plan(patch),re);
});
test("不同结算原行允许拆行，零填充、全角、跨明细重复均冻结双方",()=>{
  const p=plan();
  p.lines[0].line="０８";
  p.lines[0].bill="js-07 ";
  frozen(p,/重复/);
  assert.ok(run(p).rows.every(l=>l.problems[0].includes("重复")));
  p.lines[0].bill="JS-08";
  assert.equal(run(p).total,3);
  const d={...data,settlements:{0:plan(),3:p}};
  assert.match(reconcile(d,0,d.settlements[0]).issues.join(),/也见报价明细 4/);
  assert.match(reconcile(d,3,p).issues.join(),/也见报价明细 1/);
  assert.equal(reconcile(d,0,plan({lines:[]})).total,null);
});
test("严格核对原件身份、口径、数量和精度，任何一行存疑不出合计",()=>{
  for(const [k,v,re] of [["spec","12V 65Ah",/规格/],["unit","盒",/单位/],["name","启动蓄电池",/名称/],
    ["tax","",/税/],["tax","未税",/税/],["qty","0",/数量/],["qty","100000000",/数量/],["line","0",/行号/],
    ["qty","1.1",/数量/],["bill","未知",/单号/],["price","0.001",/单价/],["price","1e4",/单价/],["price","-1",/单价/]]) {
    const p=plan();
    p.lines[1][k]=v;
    frozen(p,re);
  }
  const d={...data,audits:auditRepair(demoRepairs,[...demoContract,demoContract[0]])};
  assert.match(reconcile(d,0,plan()).action,/交叠/);
  assert.equal(reconcile(data,1,plan()).gap,null);
});
test("两行结算异价时按缺口取上下限且与行序无关，单价提醒另列",()=>{
  const p=plan({allowed:"1"});
  p.lines[0].price="430.09";
  p.lines[1].price="487.11";
  for(let i=0;i<2;i++) {
    const r=run(p);
    assert.deepEqual([r.low,r.high,r.priceAlerts],["917.20","974.22",1]);
    assert.deepEqual(r.rows[1-i].flags,["高于合同"]);
    p.lines.reverse();
  }
  const d={...data,followUps:[{revisedPrice:420}]};
  assert.equal(reconcile(d,0,p).priceAlerts,2);
});
test("独立样本多批次 9 件，异价含零元件，用枚举所有分配核对每个缺口",()=>{
  const row={...demoRepairs[0],name:"回油管",spec:"V-8",unit:"件",qty:9,price:16.3};
  const rate={...demoContract[0],name:row.name,spec:row.spec,unit:row.unit,price:18};
  const d={repairs:[row],audits:auditRepair([row],[rate]),followUps:[null]};
  const lines=[["4","16.35"],["2","0"],["3","12.70"]].map(([qty,price],i)=>({
    bill:"D-8",line:String(i+2),name:row.name,spec:row.spec,unit:row.unit,qty,price,tax:"含税"}));
  for(let gap=0;gap<=9;gap++) {
    const p=plan({allowed:"9",received:String(9-gap),expected:"3",lines});
    const r=reconcile(d,0,p);
    assert.equal(r.gap,gap);
    if(!gap) continue;
    const options=[];
    for(let a=0;a<=4;a++) for(let b=0;b<=2;b++) for(let c=0;c<=3;c++)
      if(a+b+c===gap) options.push(a*1635+c*1270);
    assert.equal(r.low,(Math.min(...options)/100).toFixed(2));
    assert.equal(r.high,(Math.max(...options)/100).toFixed(2));
  }
});
test("数量未超也须提示余量或单价反弹，大额整件按分准确",()=>{
  const p=plan({allowed:"4"});
  assert.match(run(p).action,/余量/);
  p.lines[0].price="491";
  assert.equal(run(p).title,"数量未超 · 单价待核");
  p.allowed="0";
  for(const l of p.lines) Object.assign(l,{qty:"99999999",price:"9999999999.99"});
  assert.equal(run(p).low,"1999999979998000000.02");
});
test("混合换行、编码与结构错误、跨日期和币种、空文件和批量上限",()=>{
  const parse = value => readBills(value,"x.csv","2026-11-24");
  assert.equal(parse("\uFEFF"+bills.trim().replace(/\r?\n/g,"\n")+"\r\n").length,2);
  for(const raw of ["",bills.replace("币种","单位"),bills.replace("CNY","USD"),bills.replace("11-24","11-23"),
    bills.replace("12V","\ufffd"),bills.split("\n")[0],bills+Array(52).fill(bills.split("\n")[1]).join("\n")])
    assert.throws(()=>parse(raw));
});
test("交接 CSV 转义公式、保留导入原值、结算汇总仅写首行",()=>{
  const p=plan({order:"=1+1"});
  p.lines[0].price="470";
  const csv=detailsCsv(settlementRecords(data,0,p,run(p)));
  const rows=Papa.parse(csv,{header:true}).data;
  assert.equal(rows[0].委托原行,"'=1+1");
  assert.equal(rows[1].结算合计,"");
  assert.equal(rows[0].缺证数量,"1");
  assert.equal(JSON.parse(rows[0].导入原值).price,"480");
  assert.equal(rows[0].结算单价,"470");
});
