// Independent checks on the actual downloads and captured evidence.
// Intentionally do not import the application's ledger or reconciliation code.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile, readdir, stat} from "node:fs/promises";
import {resolve, sep} from "node:path";
import {chromium} from "playwright-core";
import Papa from "papaparse";

const root = "output/结算核对/";
const body = file => readFile(root+file,"utf8");
const json = async file => JSON.parse(await body(file));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const home = digest(await readFile("index.html"));
const after = await json("after/checks.json");
assert.equal(after.home,home);
assert.equal((await json("clear-check/checks.json")).home,home);
assert.deepEqual(after.errors,[]);
assert.equal(after.checks.length,9);
const files = {};
const pngs = [];
for (const folder of ["before","after"]) {
  for (const file of await readdir(root+folder)) {
    const path = folder+"/"+file;
    if (file.endsWith(".png")) pngs.push(path);
    if (!file.endsWith(".csv")) continue;
    const text = await body(path);
    const {data,errors} = Papa.parse(text,{header:true,skipEmptyLines:true});
    assert.deepEqual(errors,[],path);
    assert.ok(data.length,path);
    files[path] = data;
  }
}
for (const name of ["quote","split"]) {
  const columns = ["配件名称","规格","单位","数量","维修单价","匹配合同单价","核对结果","原单价差","已匹配超价差额","维修方复报单价","最新差额"];
  const sample = stage => files[stage+"/"+name+".csv"].map(row=>columns.map(k=>row[k]));
  assert.deepEqual(sample("before"),sample("after"));
}
const cents = token => {
  assert.match(token,/^\d+(\.\d{1,2})?$/);
  const [a,b=""] = token.split(".");
  return Number(a)*100+Number(b.padEnd(2,"0"));
};
const [q] = files["after/quote.csv"];
assert.equal((cents(q.维修单价)-cents(q.匹配合同单价))*Number(q.数量),cents(q.已匹配超价差额));
assert.equal((cents(q.维修方复报单价)-cents(q.匹配合同单价))*Number(q.数量),cents(q.最新差额));
for (const name of ["缺证","异价","补证后","本单导入","手录"]) {
  const rows = files["after/"+name+".csv"];
  const first = rows[0];
  const prices = [];
  for (const r of rows) {
    assert.ok(+r.数量>0 && +r.数量<=100); // Small synthetic fixtures only.
    prices.push(...Array(+r.数量).fill(cents(r.结算单价)));
    assert.equal(r.复核号,first.复核号);
  }
  const n = prices.length;
  const gap = Math.max(0,n-Number(first.委托量)-Number(first.追加量),n-Number(first.验收量));
  assert.equal(first.缺证数量,String(gap));
  assert.equal(first.结算合计,String(n));
  assert.equal(first.数量依据上限,String(Math.min(+first.委托量 + +first.追加量,+first.验收量)));
  prices.sort((a,b)=>a-b);
  if (gap) {
    const sum = a => a.reduce((total,p)=>total+p,0);
    assert.equal(cents(first.涉及下限元),sum(prices.slice(0,gap)));
    assert.equal(cents(first.涉及上限元),sum(prices.slice(-gap)));
  } else assert.equal(first.涉及上限元+first.涉及下限元,"");
  for (const r of rows.slice(1)) assert.equal(r.结算合计+r.缺证数量+r.涉及上限元+r.涉及下限元+r.数量依据上限,"");
}
for (const name of ["冲突","单位不符"]) {
  for (const r of files["after/"+name+".csv"]) {
    assert.equal(r.结论,"暂停合计");
    assert.equal(r.结算合计+r.数量依据上限+r.缺证数量+r.涉及下限元+r.涉及上限元,"");
  }
}
const handoff = await body("after/交接单.txt");
assert.ok(handoff.includes(files["after/缺证.csv"][0].复核号));
assert.ok(handoff.includes("JS-07#3、JS-07#8"));
assert.doesNotMatch(await body("clear-check/清空后交接.txt"),/扩展 · 结算核对/);
const links = new Set();
for (const doc of ["第二轮五维实证.md","README.md","开发进度.md"]) {
  const full = await readFile(doc,"utf8");
  const section = doc==="README.md" ? full.split("### 首轮")[0] :
    doc==="开发进度.md" ? full.split("## 2026-12-17 · 第二轮").at(-1) : full;
  for (const match of section.matchAll(/\]\(([^)]*)\)/g)) {
    const path = match[1].split("#")[0];
    if (!path || /^https?:/.test(path)) continue;
    assert.ok(resolve(path).startsWith(resolve(".")+sep),path);
    assert.ok((await stat(path)).isFile(),path);
    links.add(path);
  }
}
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
try {
  const p = await browser.newPage({serviceWorkers:"block"});
  await p.route("**/*",r=>r.abort());
  const frames = new Set();
  for (const file of pngs) {
    const bytes = await readFile(root+file);
    const size = await p.evaluate(async data=>{
      const img = new Image();
      img.src = "data:image/png;base64,"+data;
      await img.decode();
      return [img.naturalWidth,img.naturalHeight];
    },bytes.toString("base64"));
    const expected = file.endsWith("phone-320.png") ? [320,640] : /\/(mobile|phone)/.test(file) ? [390,844] : [1440,940];
    assert.deepEqual(size,expected,file);
    if (file.includes("/frame-")) frames.add(digest(bytes));
  }
  assert.equal(frames.size,3);
  console.log({home,chrome:browser.version(),csv:Object.keys(files).length,decoded:pngs.length,frames:frames.size,links:links.size});
} finally {
  await browser.close();
}
