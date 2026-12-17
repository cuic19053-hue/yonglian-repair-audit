import assert from "node:assert/strict";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {createHash} from "node:crypto";
import {chromium} from "playwright-core";
import Papa from "papaparse";
import {loadDeskFiles} from "./desk-fixture.mjs";

const home = new URL(process.env.TEST_URL);
assert.equal(home.hostname,"127.0.0.1");
const mode = process.argv[2];
assert.ok(["after","before","probe","clear-check"].includes(mode));
const dest = resolve("output/结算核对",mode);
await mkdir(dest,{recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
const log = {browser:browser.version(),checks:[],errors:[]};
const shot = async (p,name) => p.screenshot({path:resolve(dest,name+".png")});
const saved = p => p.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
const ready = p => p.waitForSelector("main:not([inert])");
async function open(width,height) {
  const p = await browser.newPage({viewport:{width,height},hasTouch:width<600,isMobile:width<600,serviceWorkers:"block"});
  p.setDefaultTimeout(7000);
  p.on("pageerror",e=>log.errors.push(e.message));
  await p.route("**/*",r=>new URL(r.request().url()).origin===home.origin ? r.continue() : r.abort());
  const response = await p.goto(home.href);
  assert.equal(response.status(),200);
  const bytes = await response.body();
  assert.ok(bytes.equals(await readFile("index.html")));
  log.home = createHash("sha256").update(bytes).digest("hex");
  await ready(p);
  return p;
}
async function download(p,id,name) {
  const [file] = await Promise.all([p.waitForEvent("download"),p.click(id)]);
  const path = resolve(dest,name);
  await file.saveAs(path);
  return readFile(path,"utf8");
}
async function csv(p,id,name) {
  const bytes = await download(p,id,name+".csv");
  const {data,errors}=Papa.parse(bytes,{header:true,skipEmptyLines:true});
  assert.deepEqual(errors,[]);
  return data;
}
const split = resolve("samples/模拟结算拆行.csv");
async function quote(p,value="490") {
  await p.fill("#requote-price",value);
  await p.fill("#requote-source","模拟回函 R-02 第 3 行");
  await p.click("#requote-form [type=submit]");
  await saved(p);
}
async function baseline(p) {
  assert.equal(await p.innerText("#excess"),"¥80.00");
  await quote(p);
  assert.equal(await p.innerText("#revised-excess"),"¥20.00");
  await p.evaluate(()=>window.scrollTo(0,0));
  await p.waitForTimeout(350);
  await shot(p,"desktop");
  const a = await csv(p,"#export-audit","quote");
  assert.deepEqual(a.map(r=>r.最新差额),["20","","","0"]);
  assert.equal(a[0].原单价差,"40");
  assert.equal(a[0].已匹配超价差额,"80");
  await p.click("#open-kit");
  assert.match(await p.innerText("#kit-explain"),/670\.00.*640\.00.*30\.00/);
  await p.fill('.kit-row:first-child [data-field=per]',"3");
  assert.match(await p.innerText("#kit-verdict"),/应报 6 件，原报 4 件/);
  await p.fill('.kit-row:first-child [data-field=per]',"2");
  await p.click("#kit-close");
  await saved(p);
  log.checks.push("原价、复报、存疑、实际 CSV 与套件改错");
  if (mode==="after") {
    log.rowFrames = await p.evaluate(async()=>{
      const rows=[];
      for (const i of [1,2,3,0]) {
        const start = performance.now();
        document.querySelector('.item[data-row="'+i+'"]').click();
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        rows.push({index:i+1,ms:Math.round((performance.now()-start)*10)/10,
          name:document.querySelector("#detail-title").textContent,
          line:document.querySelector("#desk-quote [aria-current=true]")?.firstElementChild.textContent.trim()});
      }
      return rows;
    });
    assert.deepEqual(log.rowFrames.map(r=>r.name),[1,2,3,0].map(i=>a[i].配件名称));
    assert.deepEqual(log.rowFrames.map(r=>Number(r.line)),[3,4,5,2]);
  }
}
async function originalImport(p) {
  await loadDeskFiles(p,{repair:split,contract:resolve("samples/模拟结算价目.csv")});
  const data = await csv(p,"#export-audit","split");
  assert.equal(data.length,2);
  assert.ok(data.every(r=>r.依据.includes("重复")&&!r.最新差额));
  await shot(p,"duplicate");
  log.checks.push("旧入口将两行均列为疑似重复");
}
try {
  const p = await open(1440,940);
  if (mode==="clear-check") {
    await p.click('.item[data-row="1"]');
    await p.click("#open-settlement");
    await p.click("#settle-add");
    await p.click("#settle-save");
    await saved(p);
    await confirmed(p,"#settle-reset");
    await p.click("#settle-close");
    await saved(p);
    await p.keyboard.press("Alt+j");
    const txt = await download(p,"yl-handoff #save","清空后交接.txt");
    log.hasClearedItem = txt.includes("扩展 · 结算核对");
    assert.equal(log.hasClearedItem,false,"清空结算后交接仍要求补证");
    log.checks.push("清空本项会同步移除空白交接");
  } else {
    await baseline(p);
    if (mode!=="before") await desktop(p);
    await originalImport(p);
    if(mode==="after") await imported(p);
    await p.close();
    const q = await open(390,844);
    await q.waitForTimeout(350);
    await shot(q,"mobile");
    if (mode!=="before") await phone(q);
    await q.close();
  }
  assert.deepEqual(log.errors,[]);
  console.log(log);
} finally {
  await browser.close();
  await writeFile(resolve(dest,"checks.json"),JSON.stringify(log,null,2));
}
function field(p,key,i=0) { return p.locator('#settle-lines [data-key="'+key+'"]').nth(i); }
async function show(p) {
  await p.click("#open-settlement");
  await p.waitForTimeout(360);
  assert.match(await p.innerText("#settle-title"),/1 块 缺少/);
  assert.equal(await p.innerText("#settle-value"),"涉及 ¥480.00");
}
async function desktop(p) {
  await show(p);
  await shot(p,"start");
  if(mode!=="probe") await verifyDesktop(p);
  await p.click("#settle-close");
}
async function phone(p) {
  await show(p);
  await shot(p,"phone-start");
  await p.fill("#settle-extra","1");
  await p.waitForTimeout(330);
  await shot(p,"phone-missing");
  await p.fill("#settle-change","ZJ-2 第 1 行");
  await p.check("#settle-same");
  await p.click("#settle-jump");
  await p.waitForTimeout(350);
  await shot(p,"phone-ok");
  if(mode!=="probe") await verifyPhone(p);
}
async function confirmed(p,selector) {
  p.once("dialog",d=>d.accept());
  await p.click(selector);
}
async function restored(p) {
  await saved(p);
  await p.reload();
  await ready(p);
  await p.locator("#open-settlement").focus();
  await p.keyboard.press("Enter");
  await p.waitForSelector("#settle-dialog[open]");
}
async function noOverflow(p) {
  const bad = await p.evaluate(()=>["html","#settle-dialog",".st-scroll",".st-grid","#settle-dialog footer"]
    .flatMap(key=>[...document.querySelectorAll(key)].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[key,el.scrollWidth,el.clientWidth])));
  assert.deepEqual(bad,[]);
}
async function verifyDesktop(p) {
  const title = () => p.innerText("#settle-title");
  const value = () => p.innerText("#settle-value");
  const why = () => p.innerText("#settle-why");
  const output = name => csv(p,"#settle-export",name);
  await noOverflow(p);
  await p.click("#settle-source");
  assert.match(await p.innerText("#settle-trace"),/第2行.*R-02.*第2行/);
  await p.click("#settle-source");
  const rows = await output("缺证");
  await saved(p);
  assert.deepEqual(rows.map(r=>r.缺证数量),["1",""]);
  assert.equal(rows[0].最新复报,"490");
  assert.equal(rows[0].合同价,"480");
  assert.equal(rows[0].涉及下限元,"480.00");
  assert.equal(rows[0].结算合计,"3");
  assert.equal(rows.reduce((n,r)=>n+Number(r.数量),0)-Math.min(Number(rows[0].委托量)+Number(rows[0].追加量),Number(rows[0].验收量)),1);
  await p.keyboard.press("Escape");
  await p.keyboard.press("Alt+j");
  const txt = await download(p,"yl-handoff #save","交接单.txt");
  assert.match(txt,/结算核对/);
  assert.match(txt,/JS-07#3、JS-07#8/);
  await p.click("yl-handoff #close");
  await restored(p);
  assert.equal(await value(),"涉及 ¥480.00");
  log.checks.push("拆行、回查合同与复报、复核 CSV 单次计数、交接 TXT、重载");
  await field(p,"price",0).fill("439.95");
  assert.equal(await value(),"涉及 ¥439.95 至 ¥480.00");
  const out = await output("异价");
  assert.equal(out[0].涉及下限元,"439.95");
  assert.match(out[0].导入原值,/480/);
  await p.waitForTimeout(350);
  await shot(p,"range");
  await field(p,"price",0).fill("480");
  await p.fill("#settle-received","2");
  assert.equal(await value(),"涉及 ¥480.00");
  assert.match(await why(),/超委托.*超验收/);
  await p.fill("#settle-extra","1");
  assert.equal(await title(),"暂停合计");
  assert.equal(await value(),"");
  assert.match(await why(),/追加/);
  await p.fill("#settle-change","ZJ-2 第 1 行");
  assert.equal(await p.isChecked("#settle-same"),false);
  await p.check("#settle-same");
  assert.match(await why(),/^超验收/);
  await p.waitForTimeout(350);
  await shot(p,"frame-0");
  await p.fill("#settle-received","3");
  await p.waitForTimeout(55);
  await shot(p,"frame-1");
  await p.waitForTimeout(320);
  await shot(p,"frame-2");
  assert.equal(await title(),"数量相符");
  const ok = await output("补证后");
  assert.equal(ok[0].缺证数量,"0");
  assert.equal(ok[0].涉及下限元,"");
  await restored(p);
  assert.equal(await title(),"数量相符");
  log.checks.push("异价区间、重叠只计一次、追加缺引、验收不足、补证后刷新");
  await field(p,"line",1).fill("03");
  assert.match(await why(),/重复/);
  const bad = await output("冲突");
  assert.ok(bad.every(l=>l.行核对.includes("重复")&&!l.缺证数量&&!l.结算合计&&!l.涉及上限元));
  await field(p,"line",1).fill("8");
  await p.check("#settle-same");
  assert.equal(await title(),"数量相符");
  await confirmed(p,"#settle-reset");
  assert.equal(await value(),"涉及 ¥480.00");
  await p.click("#settle-close");
  await saved(p);
  await quote(p,"470");
  await show(p);
  assert.match(await why(),/2 行需采购复核单价/);
  await p.click("#settle-close");
  await quote(p);
  assert.equal(await p.innerText("#revised-excess"),"¥20.00");
  await show(p);
  assert.doesNotMatch(await why(),/需采购/);
  const unchanged = await p.innerText("#excess");
  assert.equal(unchanged,"¥80.00");
  log.checks.push("重复行号同时冻结、纠错、复位、改复报价实时复查");
  await p.click("#settle-close");
  await p.click('.item[data-row="1"]');
  await p.click("#open-settlement");
  assert.match(await why(),/先核对报价原行/);
  assert.equal(await p.locator(".st-item").count(),0);
  await p.locator("#settle-file").setInputFiles(split);
  await p.waitForSelector(".st-item");
  assert.equal(await value(),"");
  await p.click("#settle-close");
  await saved(p);
  await p.click('.item[data-row="0"]');
  await p.click("#open-settlement");
  assert.match(await why(),/也见报价明细 2/);
  await p.click("#settle-close");
  await p.click('.item[data-row="1"]');
  await p.click("#open-settlement");
  await confirmed(p,"#settle-reset");
  await p.click("#settle-close");
  await saved(p);
  await p.click('.item[data-row="0"]');
  await show(p);
  log.checks.push("同结算行跨配件冲突，清除误引后恢复");
}
async function imported(p) {
  const view = await p.innerText("#settle-preview");
  assert.doesNotMatch(view,/模拟/);
  await p.click("#open-settlement");
  assert.equal(await p.locator(".st-item").count(),0);
  await p.click("#settle-close");
  const text = await readFile(split,"utf8");
  const pair = {repair:resolve("samples/模拟报价单项.csv"),
    contract:resolve("samples/模拟结算价目.csv")};
  await loadDeskFiles(p,pair);
  await p.click("#open-settlement");
  const template = await csv(p,"#settle-template","模板");
  assert.equal(template[0].核价基准日,"2026-11-24");
  await p.locator("#settle-file").setInputFiles(split);
  await p.waitForSelector(".st-item");
  for(const [key,v] of Object.entries({order:"WT-07 第 2 行",allowed:"2",receipt:"YS-07 第 4 行",received:"3",expected:"2"}))
    await p.fill("#settle-"+key,v);
  await p.check("#settle-same");
  assert.equal(await p.innerText("#settle-value"),"涉及 ¥480.00");
  const wrong = {name:"错币种.csv",mimeType:"text/csv",buffer:Buffer.from(text.replace("CNY","USD"))};
  await p.locator("#settle-file").setInputFiles(wrong);
  await p.waitForSelector("#settle-message:not(:empty)");
  assert.match(await p.innerText("#settle-message"),/未替换.*人民币/);
  assert.equal(await p.innerText("#settle-value"),"涉及 ¥480.00");
  await shot(p,"invalid-import");
  p.once("dialog",d=>d.accept());
  await p.locator("#settle-file").setInputFiles(split);
  await p.waitForFunction(()=>!document.querySelector("#settle-same").checked);
  assert.equal(await p.inputValue("#settle-expected"),"");
  await p.fill("#settle-expected","2");
  await p.check("#settle-same");
  await p.click("#settle-save");
  await restored(p);
  assert.equal(await p.innerText("#settle-value"),"涉及 ¥480.00");
  await p.waitForTimeout(350);
  await shot(p,"imported");
  const a = await csv(p,"#settle-export","本单导入");
  assert.match(a[0].合同原件标识,/^[a-f0-9]{64}$/);
  assert.match(a[0].报价原件标识,/^[a-f0-9]{64}$/);
  assert.ok(a.every(r=>r.复核号===a[0].复核号));
  log.checks.push("换单隔离、空记录、模板、实导同一拆行文件、错币种保留、重试替换、原件标识和恢复");
  await confirmed(p,"#settle-reset");
  assert.equal(await p.isDisabled("#settle-export"),true);
  await p.click("#settle-add");
  for(const [k,v] of Object.entries({bill:"JS-21",line:"12",name:"车辆启动蓄电池",spec:"12V 60Ah",unit:"块",qty:"2",price:"480.01"}))
    await field(p,k).fill(v);
  await field(p,"tax").selectOption("含税");
  for(const [k,v] of Object.entries({order:"WT-21#8",allowed:"2",receipt:"YS-21#3",received:"2",expected:"1"}))
    await p.fill("#settle-"+k,v);
  await p.check("#settle-same");
  assert.match(await p.innerText("#settle-title"),/单价待核/);
  await field(p,"price").fill("480");
  assert.equal(await p.innerText("#settle-title"),"数量相符");
  await p.keyboard.press("Escape");
  await restored(p);
  assert.equal(await field(p,"bill").inputValue(),"JS-21");
  const manual = await csv(p,"#settle-export","手录");
  assert.equal(manual[0].来源,"手录");
  assert.equal(manual[0].结算单价,"480");
  assert.equal(manual[0].缺证数量,"0");
  log.checks.push("逐项手录、单价高一分、修正、Esc 保存和手录 CSV 重读");
}
async function verifyPhone(q) {
  assert.equal(await q.innerText("#settle-title"),"数量相符");
  await noOverflow(q);
  await field(q,"unit",1).fill("盒");
  assert.match(await q.innerText("#settle-why"),/单位须核对/);
  await q.waitForTimeout(350);
  await shot(q,"phone-unit");
  const bad = await csv(q,"#settle-export","单位不符");
  assert.ok(bad.every(r=>!r.缺证数量&&!r.结算合计));
  await field(q,"unit",1).fill("块");
  await q.check("#settle-same");
  await field(q,"price").fill("480.001");
  assert.match(await q.innerText("#settle-why"),/小数/);
  await field(q,"price").fill("480.00");
  await q.tap("#settle-save");
  await restored(q);
  assert.equal(await q.innerText("#settle-title"),"数量相符");
  await q.emulateMedia({reducedMotion:"reduce"});
  await q.setViewportSize({width:320,height:640});
  await confirmed(q,"#settle-reset");
  await noOverflow(q);
  assert.equal(await q.innerText("#settle-value"),"涉及 ¥480.00");
  assert.equal(await q.locator("#st-missing").evaluate(el=>getComputedStyle(el).transitionDuration),"0s");
  await shot(q,"phone-320");
  await q.tap("#settle-add");
  await q.tap("#settle-add");
  assert.equal(await q.locator(".st-item").count(),4);
  await field(q,"spec",2).fill("极长型号".repeat(30));
  await noOverflow(q);
  assert.equal(await q.innerText("#settle-value"),"");
  await confirmed(q,"#settle-reset");
  await q.tap("#settle-close");
  await saved(q);
  await quote(q);
  await show(q);
  log.checks.push("触屏改错、三位小数、冻结 CSV、重载、320 宽减动、连点、长规格、复位与复报");
}
