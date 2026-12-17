import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Papa from "papaparse";
import { auditRepair, evaluateRequote, matchedExcessTotal, parseContractTable, parseRepairTable, withBasis } from "../src/repair-audit.js";

function sample(letter) {
  const rows = kind => Papa.parse(readFileSync(new URL("../samples/模拟"+letter+"-"+kind+".csv",import.meta.url),"utf8"),
    {delimiter:",",skipEmptyLines:true}).data;
  const quotes = parseRepairTable(rows("报价"), "报价.csv");
  const rates = parseContractTable(rows("价目"), "价目.csv");
  return {quotes, rates, results:auditRepair(quotes,rates)};
}
const {quotes, rates, results} = sample("A");
const [row] = quotes, [contract] = rates;
const check = (change = {}, options = [contract]) => auditRepair([{...row,...change}], options)[0];

test("A rejects non-comparable amounts and keeps the single effective version", ()=>{
  assert.deepEqual(results.map(x=>x.status), ["over","spec","spec","review","review","review","review","review","review","review","ok","outside"]);
  assert.equal(matchedExcessTotal(results),80);
  assert.deepEqual(evaluateRequote(results[0],2,490),{price:490,excess:20});
  assert.equal(results[10].match.source,"价目.csv 第13行");
  assert.equal(results[10].candidates.length,2);
  for (const x of results.filter(r=>!r.match)) {
    assert.equal(x.excess,null);
    assert.equal(evaluateRequote(x,2,490),null);
  }
  assert.match(results[7].reason,/第10行/);
  assert.match(results[8].reason,/第9行/);
  assert.match(results[9].reason,/520.*5200.*小数点/);
  const adjusted = rates.map((r,i)=>i===4?{...r,start:"2026-12-01"}:r);
  assert.equal(matchedExcessTotal(auditRepair(quotes,adjusted)),105);
});

test("B checks both ends inclusive, expired alias, rounding, blank tax, invalid and future dates", ()=>{
  const {results}=sample("B");
  assert.deepEqual(results.map(x=>x.excess),[23.33,.01,null,null,0,null]);
  assert.equal(results[0].match.name,"发电机");
  assert.equal(results[0].match.contractId,"T-11");
  assert.equal(matchedExcessTotal(results),23.34);
});

test("no date guessing, no cheapest/last or tax-based tie break on overlapping rows", ()=>{
  for(const value of ["","2026-02-29","2026-13-12","2026-01-32","0000-01-01","2026/2-20","2026-11-20T00:00:00Z"])
    assert.equal(check({asOf:value}).match,null);
  for(const change of [{start:""},{end:"2025-09-30"},{tax:"未税"},{price:0},{start:"2026-11-24"}]){
    const second = {...contract,...change,source:"价目 第3行"};
    for(const options of [[contract,second],[second,contract]]) assert.equal(check({},options).match,null);
  }
  const {end, ...otherwise} = contract;
  assert.match(check({},[{...otherwise,expires:row.asOf}]).reason,/失效日/);
  const [dated]=parseContractTable([["名称","规格","单位","单价","生效日期","有效期至","是否含税"],
    [row.name,row.spec,row.unit,480,new Date("2026-01-01T00:00:00Z"),"2026年12月31日","是"]],"合同.xlsx");
  assert.equal(check({},[dated]).match,dated);
  assert.equal(check({tax:"含税?"}).match,null);
  assert.equal(check({tax:"未税"}).match,null);
  assert.equal(check({tax:"否"},[{...contract,tax:"不含税"}]).excess,80);
});

test("legacy supplements cannot override an explicit unknown or a source amount conflict", ()=>{
  const basis = {asOf:row.asOf, tax:"含税", start:contract.start,end:contract.end};
  const {asOf,tax,...legacy} = row;
  const recovered = withBasis(legacy,true,basis);
  assert.match(recovered.supplement,/人工补列/);
  assert.equal(check(recovered).excess,80);
  assert.equal(withBasis({...legacy,tax:""},true,basis).tax,"");
  assert.equal(withBasis({...contract, start:"不明"},false,basis).start,"不明");
  for (const amount of ["","1.0001","0","1040.01","-1"]) assert.match(check({amount}).reason,/行金额/);
  assert.equal(check({amount:"1040.00"}).excess,80);
  assert.throws(()=>parseContractTable([["名称","规格","单位","单价","生效日","有效期自"]],"表"),/重复/);
  assert.throws(()=>parseContractTable([["名称","规格","单位","单价","失效日","有效期至"]],"表"),/截止/);
});

test("same physical source cannot be counted twice even when part text changes",()=>{
  const changed={...row,name:"更名配件"};
  const results=auditRepair([row,changed],[contract,{...contract,name:changed.name,source:"其他合同 第2行"}]);
  assert.deepEqual(results.map(r=>r.status),["review","review"]);
  assert.equal(matchedExcessTotal(results),0);
});

test("worksheet origin, shared formula references and unreliable contract dates cannot select a stale cache",()=>{
  const header=["配件名称","规格","单位","合同单价","生效日期","有效期至","税口径"];
  const stale=[row.name,row.spec,row.unit,99,"2025-01-01","2025-12-31","含税"];
  const parse=(column,values=stale)=>parseContractTable([header,[],values],"摘录.xlsx",{
    name:"当期",formulas:new Map([[2,new Set([column])]])
  })[0];
  assert.match(parse(4).source,/当期.*第3行.*D3/);
  assert.match(check({},[contract,parse(4)]).reason,/E3.*公式/);
  assert.match(check({},[contract,parse(5)]).reason,/F3.*公式/);
  // A price formula on a definitely expired version cannot override the valid version.
  assert.equal(check({},[contract,parse(3)]).match,contract);
  const current=[...stale];
  current.splice(4,2,"2026-01-01","2026-12-31");
  for (let i=0;i<header.length;i++) {
    assert.equal(check({},[parse(i,current)]).match,null);
  }
  const columns=[...Array(27).fill("其他"),...header];
  const [wide]=parseContractTable([columns,[...Array(27).fill(""),...current]],"宽表.xlsx",{
    name:"第1页", formulas:new Map([[1,new Set([30])]])
  });
  assert.match(wide.formulas.contractPrice,/AE2/);
  assert.throws(()=>parseContractTable([header,stale],"标题.xlsx",{name:"表",formulas:new Map([[0,new Set([2])]])}),/C1.*公式/);
});

test("an explicit currency or contract reference constrains the only active candidate, never breaks a tie",()=>{
  const qHeader=["配件名称","规格","单位","数量","维修单价","核价基准日","税口径","币种","合同编号","合同版本"];
  const cHeader=["配件名称","规格","单位","合同单价","生效日期","有效期至","税口径","币种","合同编号"];
  const refs=[["CNY","H1","B"],["USD","H1","B"],["CNY","H9","B"],["CNY","H1","A"],["","H1","B"]];
  const repairs=parseRepairTable([qHeader,...refs.map((v,i)=>["组件"+i,"S","只",1,520,"2026-12-01","含税",...v])],"引用.csv");
  const rates=refs.map((_,i)=>["组件"+i,"S","只",480,"2026-01-01","2026-12-31","含税","人民币","H1"]);
  const noVersion=auditRepair(repairs,parseContractTable([cHeader,...rates],"价目.csv"));
  assert.ok(noVersion.every(r=>r.status==="review"));
  const current=parseContractTable([[...cHeader,"合同版本"],...rates.map(v=>[...v,"B"])],"版本.csv");
  const compared=auditRepair(repairs,current);
  assert.equal(matchedExcessTotal(compared),40);
  assert.deepEqual(compared.map(r=>r.excess),[40,null,null,null,null]);
  assert.match(compared[1].reason,/币种/);
  assert.match(compared[2].reason,/合同编号/);
  assert.match(compared[3].reason,/合同版本/);
  assert.match(compared[4].reason,/币种/);
  const tie=auditRepair([repairs[0]],[current[0],{...current[0],version:"A",source:"第二条"}]);
  assert.match(tie[0].reason,/交叠/);
  for (const currency of ["美元","JPY","¥","?",""]) {
    assert.equal(check({currency},[{...contract,currency}]).excess,null);
    assert.equal(check({},[{...contract,currency}]).excess,null);
  }
  for (const currency of ["RMB","cny","人民币元","人民币"]) assert.equal(check({currency}).excess,80);
});

test("an expired hidden row stays traceable without stopping a visible match; hiding never breaks a tie",()=>{
  const header=["配件名称","规格","单位","合同单价","生效日期","有效期至","税口径","备注"];
  const rate=[row.name,row.spec,row.unit,475,"2025-01-01","2025-12-31","含税","旧版"];
  function read(values,hiddenRows,hiddenColumns=[]) {
    return parseContractTable([header,[],values],"原件.xlsx",{name:"表",formulas:new Map(),
      hiddenRows:new Set(hiddenRows),hiddenColumns:new Set(hiddenColumns)})[0];
  }
  const prior=read(rate,[2]);
  const result=check({},[prior,contract]);
  assert.equal(result.excess,80);
  assert.match(result.candidates[0].source,/第3行.*D3.*隐藏行 3/);
  const current=[...rate];
  current.splice(4,2,"2026-01-01","2026-12-31");
  assert.match(check({},[read(current,[2]),contract]).reason,/交叠/);
  assert.match(check({},[read(current,[0])]).reason,/隐藏表头/);
  assert.equal(check({},[read(current,[],[7])]).excess,90);
  for (let i=0;i<7;i++) {
    const item=read(current,[],[i]);
    assert.equal(check({},[item]).excess,null);
    assert.match(item.source,/隐藏列 [A-G]3/);
  }
});
