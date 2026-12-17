// Standalone local acceptance. No existing browser profile or remote services.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import Papa from "papaparse";
import { loadDeskFiles } from "./desk-fixture.mjs";

const home = new URL(process.env.TEST_URL || "http://127.0.0.1:4187/");
assert.equal(home.hostname,"127.0.0.1");
const output = new URL("../output/套件试算/",import.meta.url);
await mkdir(output,{recursive:true});
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
const errors = [];
const checks = [];
const capture = (page,name) => page.screenshot({path:resolve("output/套件试算",name+".png")});
async function download(page,selector,name) {
  const [file] = await Promise.all([page.waitForEvent("download"),page.click(selector)]);
  const path = resolve("output/套件试算",name);
  await file.saveAs(path);
  return readFile(path,"utf8");
}
async function kitCsv(page,name) {
  const body = await download(page,"#kit-export",name+".csv");
  assert.ok(body.startsWith("\uFEFF"));
  const {data,errors} = Papa.parse(body,{header:true,skipEmptyLines:true});
  assert.deepEqual(errors,[]);
  assert.equal(data.length,2);
  return data;
}
async function open(width,height) {
  const page = await browser.newPage({viewport:{width,height},serviceWorkers:"block",hasTouch:width<600,isMobile:width<600});
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===home.origin ? r.continue() : r.abort());
  page.setDefaultTimeout(8000);
  const response = await page.goto(home.href);
  assert.equal(response.status(),200);
  const bytes = await response.body();
  assert.ok(bytes.equals(await readFile("index.html")));
  await page.waitForSelector("main:not([inert])");
  return page;
}
async function saved(page) {
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
}
const field = (p,key,i=0) => p.locator('.kit-row [data-field="'+key+'"]').nth(i);
const pair = {repair:resolve("samples/模拟套件-报价.csv"),contract:resolve("samples/模拟套件-价目.csv")};
try {
  const page = await open(1440,980);
  const original = await page.innerText("#excess");
  assert.equal(original,"¥80.00");
  await capture(page,"首页入口");
  await page.click("#open-kit");
  assert.match(await page.innerText("#kit-context"),/独立合成演练/);
  assert.match(await page.innerText("#kit-explain"),/670\.00.*640\.00.*30\.00/);
  assert.match(await page.innerText("#kit-baseline"),/-1250.00/);
  await capture(page,"合成演练");
  await field(page,"per").fill("3");
  assert.match(await page.innerText("#kit-verdict"),/第 1 行.*应报 6 件，原报 4 件/);
  await page.click("#kit-save");
  await saved(page);
  await page.reload();
  await page.click("#open-kit");
  assert.equal(await field(page,"per").inputValue(),"3");
  assert.match(await page.innerText("#kit-verdict"),/暂不可核价/);
  await field(page,"per").fill("2");
  await page.fill("#kit-basis","");
  assert.match(await page.innerText("#kit-verdict"),/补换算依据/);
  await page.click("#kit-close");
  await saved(page);
  assert.equal(await page.innerText("#excess"),original);
  checks.push("首页字节、合成试算、改件数、缺依据、工作区重载、原单80元不变");

  await loadDeskFiles(page,pair);
  assert.equal(await page.innerText("#excess"),"¥0.00");
  await page.click("#open-kit");
  assert.match(await page.innerText("#kit-context"),/当前单据/);
  assert.equal(await page.inputValue("#kit-sets"),"");
  await page.selectOption("#kit-rate","1");
  await page.fill("#kit-sets","2");
  await page.fill("#kit-expected","2");
  await page.fill("#kit-basis","合成装箱单 A7 第1页，同车型含税，不含工时");
  await page.fill("#kit-reply","合成复报 B2");
  await page.click("#kit-add");
  for(const [i,part] of [["摩擦片","F8","2","125"],["卡簧","C1","1","50"]].entries()){
    await field(page,"index",i).selectOption(String(i));
    for(const [j,key] of ["name","spec","per","revised"].entries()) await field(page,key,i).fill(part[j]);
  }
  await page.locator(".kit-body").evaluate(el=>el.scrollTop=0);
  await capture(page,"导入原行");
  const [a,b]=await kitCsv(page,"正常复核");
  assert.match(a.复核号,/^FH-/);
  assert.match(a.合同行,/价目.csv 第3行/);
  assert.match(b.报价原行,/报价.csv 第3行/);
  assert.equal(Number(a.套数)*Number(a.合同单价),640);
  const sum = key=>[a,b].reduce((n,item)=>n+Number(item.报价件数)*Number(item[key]),0);
  assert.equal(sum("首报单价"),670);
  assert.equal(sum("复报单价"),600);
  assert.deepEqual([a.首报减合同,a.复报减合同,a.复报减首报,b.首报减合同],["30.00","-40.00","-70.00",""]);
  await saved(page);
  await page.reload();
  await page.click("#open-kit");
  assert.equal(await field(page,"revised",1).inputValue(),"50");
  await page.locator(".kit-ref button").last().click();
  assert.equal(await page.innerText("#detail-title"),"卡簧");
  await saved(page);
  await page.keyboard.press("Alt+j");
  const text = await download(page,"yl-handoff #save","核价交接.txt");
  assert.match(text,/套件试算/);
  assert.ok(text.includes(a.复核号)&&text.includes("A7")&&text.includes("-70.00"));
  await page.click("yl-handoff #close");
  const ledger = Papa.parse(await download(page,"#export-audit","原核价明细.csv"),{header:true}).data;
  assert.deepEqual(ledger.map(r=>r.已匹配超价差额),["",""]);
  checks.push("真实导入、独立复报 CSV 下载重算、刷新、原行跳转、交接 TXT、原核价 CSV 未混入试算");

  await page.click("#open-kit");
  await field(page,"spec",1).fill("");
  assert.match(await page.innerText("#kit-verdict"),/第 2 行.*规格/);
  assert.match(await page.innerText("#kit-counts"),/1\/2/);
  const [first,second] = await kitCsv(page,"缺规格");
  assert.equal(first.首报减合同,"");
  assert.equal(second.首报检查,"暂不可核价");
  await field(page,"spec",1).fill("C1");
  await field(page,"index",1).selectOption("0");
  assert.match(await page.innerText("#kit-verdict"),/重复引用 1 次.*1、2/);
  assert.match(await page.innerText("#kit-counts"),/0\/2.*缺独立引用 1/);
  await capture(page,"重复引用");
  const rows = await kitCsv(page,"重复引用");
  assert.ok(rows.every(row=>row.待核原因.includes("重复引用") && !row.首报减合同 && !row.复报减首报));
  await field(page,"index",1).selectOption("1");
  assert.equal(await field(page,"revised",1).inputValue(),"");
  assert.match(await page.innerText("#kit-explain"),/暂停复报/);
  await field(page,"revised",1).fill("50");
  await page.selectOption("#kit-rate","0");
  await page.fill("#kit-basis","=合成边界");
  assert.match(await page.innerText("#kit-verdict"),/有效版本/);
  const old = await kitCsv(page,"旧版待核");
  assert.equal(old[0].人工换算依据,"'=合成边界");
  assert.equal(old[0].复报合计,"");
  assert.equal(await page.innerText("#excess"),"¥0.00");
  checks.push("缺规格、同源冲突、改引用清复价、过期版本、CSV 公式防护");

  const phone=await open(390,844);
  await phone.click("#open-kit");
  await field(phone,"per").fill("3");
  await phone.locator(".kit-body").evaluate(el=>el.scrollTop=0);
  await capture(phone,"手机件数待核");
  for (const width of [390,320]){
    await phone.setViewportSize({width,height:780});
    const geometry=await phone.evaluate(()=>["body","#kit-dialog",".kit-body"].map(s=>{
      const el=document.querySelector(s);return el.scrollWidth-el.clientWidth;
    }));
    assert.ok(geometry.every(n=>n<=1),String(geometry));
    assert.match(await phone.innerText("#kit-verdict"),/应报 6 件/);
  }
  await field(phone,"per").fill("2");
  await field(phone,"revised",0).fill("120");
  const [corrected]=await kitCsv(phone,"手机修正");
  assert.equal(corrected.复报减首报,"-90.00");
  await saved(phone);
  await phone.reload();
  await phone.click("#open-kit");
  assert.equal(await field(phone,"revised",0).inputValue(),"120");
  checks.push("390/320 像素触屏模拟、无横向溢出、件数纠正、修改复报价后真实下载与再打开");
  assert.deepEqual(errors,[]);
  const result={home:home.href,sha256:createHash("sha256").update(await readFile("index.html")).digest("hex"),
    browser:browser.version(),checks,errors};
  await writeFile(new URL("验收.json",output),JSON.stringify(result,null,2)+"\n");
  console.log(result);
} finally {await browser.close();}
