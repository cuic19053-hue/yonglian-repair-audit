// Exercise sample A on loopback. Verify real downloads before and after a retry.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import Papa from "papaparse";
import { loadDeskFiles } from "./desk-fixture.mjs";

const url = new URL(process.env.TEST_URL || "http://127.0.0.1:4187/");
assert.ok(["localhost","127.0.0.1","[::1]"].includes(url.hostname));
const run = process.env.DESK_ID || "errors";
assert.match(run,/^[A-Za-z0-9_-]+$/);
const dir = "test-results/desk-1217/" + run + "/";
await mkdir(dir,{recursive:true});
assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()),await readFile("index.html"));
const sample = async key => ({
  name:"模拟A-"+key+".csv", mimeType:"text/csv", buffer:await readFile("samples/模拟A-"+key+".csv"),
});
const pair = {repair:await sample("报价"), contract:await sample("价目")};

async function verify(browser,device,width,height,touch) {
  const errors = [];
  const page = await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch,locale:"zh-CN"});
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  const act = selector => touch ? page.tap(selector) : page.click(selector);
  const saved = () => page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  async function shot(name) {
    await page.waitForFunction(()=>!document.querySelector("#desk-docs").getAnimations({subtree:true}).length);
    await page.screenshot({path:dir+device+"-"+name+".png"});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  async function download(name) {
    const [file] = await Promise.all([page.waitForEvent("download"),act("#export-audit")]);
    const path = dir+device+"-"+name+".csv";
    await file.saveAs(path);
    const result = Papa.parse(await readFile(path,"utf8"),{header:true,skipEmptyLines:true});
    assert.deepEqual(result.errors,[]);
    assert.equal(result.data.length,12);
    return result.data;
  }

  await page.goto(url.href);
  await loadDeskFiles(page,pair);
  await act("#go-requote");
  const field = page.locator("#requote-price");
  await field.fill("490.001");
  await page.fill("#requote-source","模拟回函 F-05 第 9 行");
  await act("#requote-form [type=submit]");
  assert.match(await field.evaluate(i=>i.validationMessage),/最多两位小数/);
  assert.ok(await page.isHidden("#revised-cell"));
  await shot("invalid");
  const before = await download("before");
  assert.equal(before[0].最新差额,"80");
  assert.ok(!JSON.stringify(before).includes("F-05"));

  await act("#go-requote");
  await field.fill("490");
  await act("#requote-form [type=submit]");
  await saved();
  assert.equal(await page.innerText("#revised-excess"),"¥20.00");
  assert.equal(await field.evaluate(i=>i.validationMessage),"");
  await page.waitForFunction(()=>!document.getElementById("revised-cell").getAnimations().length);
  await shot("corrected");
  await page.reload();
  await page.waitForSelector("#audit-main:not([inert]) .item");
  assert.equal(await field.inputValue(),"490");
  assert.equal(await page.inputValue("#requote-source"),"模拟回函 F-05 第 9 行");
  await page.evaluate(()=>scrollTo(0,0));
  if (touch) await act("#tab-rate");

  for (let i=1;i<before.length;i++) {
    await act("#next-row");
    assert.equal(await page.getAttribute('[data-row="'+i+'"]',"aria-pressed"),"true");
    if (i!==10) {
      assert.ok(await page.isHidden("#desk-delta"));
      assert.ok(await page.isHidden("#requote-form"));
    }
    if (i===2) {
      assert.match(await page.innerText("#difference-key"),/盒.*件/);
      await shot("unit");
    } else if (i===3) {
      await page.locator(".rate-chooser select").selectOption("1");
      assert.match(await page.innerText("#finding"),/交叠/);
      assert.equal(await page.innerText("#desk-rate tr[aria-current] th"),"6");
      await shot("overlap");
    } else if (i===4) {
      assert.match(await page.innerText("#difference-key"),/税口径/);
      await shot("tax");
    } else if (i===9) {
      assert.match(await page.innerText("#finding"),/金额/);
      await shot("decimal");
    } else if (i===10) {
      await page.locator(".rate-chooser select").selectOption("1");
      assert.equal(await page.innerText("#agreed-price"),"¥65.00");
      assert.match(await page.innerText("#calc-basis"),/第13行/);
      await shot("other");
      await act(".rate-chooser button");
      assert.equal(await page.innerText("#desk-rate tr[aria-current] th"),"13");
    } else if (i===11) {
      assert.ok(await page.isVisible("#desk-rate .empty-paper"));
      await shot("outside");
    }
  }
  await saved();
  const after = await download("after");
  assert.equal(after[0].已匹配超价差额,"80");
  assert.equal(after[0].最新差额,"20");
  assert.equal(after[10].最新差额,"0");
  assert.match(after[10].匹配合同来源,/第13行/);
  // Registering a quote creates a new document-wide review code, even on unchanged lines.
  const business = ({复核号,...fields}) => fields;
  assert.deepEqual(after.slice(1).map(business),before.slice(1).map(business));
  assert.equal(after.filter(x=>x.最新差额==="").length,10);
  for (const rows of [after,before]) assert.ok(rows.every(r=>r.复核号===rows[0].复核号));
  assert.notEqual(after[0].复核号,before[0].复核号);
  assert.deepEqual(errors,[]);
  console.log(device,"rejected 490.001, retried 490, original 80, latest 20, 11 other lines unchanged, 10 pending");
  await page.close();
}

const browser = await chromium.launch({executablePath:process.env.CHROME_PATH,args:["--disable-gpu"]});
try {
  await verify(browser,"phone",390,844,true);
  await verify(browser,"desktop",1440,900,false);
} finally { await browser.close(); }
