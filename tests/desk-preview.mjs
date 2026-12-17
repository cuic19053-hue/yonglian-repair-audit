// Local-only visual check of the actual rendered app. A fresh context is used
// for each viewport, with synthetic rows and no extensions or logged-in profile.
import assert from "node:assert/strict";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {chromium} from "playwright-core";
import Papa from "papaparse";
import {loadDeskFiles} from "./desk-fixture.mjs";
import {recordDesk} from "./desk-recorder.mjs";
import {demoRepairs, demoContract, auditRepair, evaluateRequote} from "../src/repair-audit.js";
import {money} from "../src/repair-ledger.js";

const url=new URL(process.env.TEST_URL || "http://127.0.0.1:4187/");
assert.ok(["127.0.0.1","localhost","[::1]"].includes(url.hostname),"Requires a local isolated demo");
const run=process.env.DESK_ID||"preview";
assert.match(run,/^[a-zA-Z0-9_-]+$/);
const dir="test-results/desk-1217/"+run;
await mkdir(dir,{recursive:true});
const recording=process.env.DESK_VIDEO==="1";
const input=await readFile("index.html");
assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()),input);
const result={sha256:createHash("sha256").update(input).digest("hex"),windows:[]};
const audits=auditRepair(demoRepairs,demoContract);
const first=audits.findIndex((a,i)=>a.status==="over" && demoRepairs[i].name.includes("蓄电池"));
const pending=audits.findIndex(a=>a.status==="spec");
const alias=audits.findIndex((a,i)=>a.match?.aliases?.includes(demoRepairs[i].name));
assert.ok(first>=0 && pending>=0);
const rate=audits[first], row=demoRepairs[first], next="490";
const revised=evaluateRequote(rate,row.qty,next);
assert.ok(revised);
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:["--disable-gpu"]});
try{
  for(const [label,width,height,touch] of [["desktop",1440,900,false],["phone",390,844,true],["compact",1280,720,false]]) {
    const video=recording && label!=="compact";
    const viewport={width,height};
    const context=await browser.newContext({viewport,isMobile:touch,hasTouch:touch,locale:"zh-CN",serviceWorkers:"block"});
    const page=await context.newPage();
    const errors=[], network=[];
    page.on("pageerror",err=>errors.push(err.message));
    page.on("request",r=>{if(/^https?:/.test(r.url()) && new URL(r.url()).origin!==url.origin)network.push(r.url());});
    page.setDefaultTimeout(12000);
    const wait=ms=>page.waitForTimeout(video?ms:Math.min(400,ms));
    const markers={};
    const shot=async(name)=>{
      if(video)markers[name]=await page.evaluate(()=>Date.now()/1000);
      await page.screenshot({path:dir+"/"+label+"-"+name+".png"});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+" "+name);
    };
    const act=async selector=>touch?page.tap(selector):page.click(selector);
    const choose=async index=>{
      if (!touch) return act('[data-row="'+index+'"]');
      const active=Number(await page.getAttribute(".item[aria-pressed=true]","data-row"));
      for(let i=0;i<Math.abs(index-active);i++) await act(index>active?"#next-row":"#prev-row");
    };
    const saved=()=>page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
    const top=()=>page.evaluate(()=>window.scrollTo(0,0));
    const ready=async()=>{await page.waitForSelector("#audit-main:not([inert]) .item");await page.evaluate(()=>document.fonts.ready);};
    const lineBox=()=>page.evaluate(()=>{
      const box=s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&r.height?[Math.round(r.top),Math.round(r.bottom)]:null;};
      return Object.fromEntries(["#desk-quote [aria-current]","#desk-rate [aria-current]","#line-excess","#revised-excess","#requote-price","#requote-form button[type=submit]"].map(s=>[s,box(s)]));
    });
    const stats={label,width,height,part:row.name,price:row.price,qty:row.qty,contract:rate.match.price,
      unitDelta:rate.unitDelta,first:rate.excess,reply:revised.price,after:revised.excess};
    await page.goto(url.href);
    await ready();
    const finish=video?await recordDesk(page,dir+"/"+label):null;
    await wait(1000);
    assert.equal(await page.innerText("#detail-title"),row.name);
    assert.equal(await page.innerText("#line-excess"),money(rate.excess));
    stats.initial=await lineBox();
    await shot("home");
    if(touch) {
      await act("#tab-rate");await wait(800);
      stats.rate=await lineBox();
      await shot("rate");
    }
    if(label!=="compact") {
      await choose(pending);
      await wait(900);
      await shot("pending");
      assert.match(await page.innerText("#difference-key"),/规格/);
      assert.ok(await page.isHidden("#desk-delta"));
      if(touch){await act("#tab-quote");await wait(800);}
      else if(alias!==-1){
        await choose(alias);await wait(950);await shot("alias");
      }
      await choose(first);
      await wait(650);
      await act("#desk-quote .open-source");await page.waitForSelector("#large-mark");await wait(900);await shot("photo");
      await act("#close-photo");
      if(!touch){
        await wait(450);await act("#desk-rate .open-source");
        await page.waitForSelector("#catalog-rows .highlight");await wait(950);await shot("contract");
        await act("#catalog-close");
      }
      await wait(750);
    }
    if(touch) {await act("#go-requote");await wait(500);}
    await page.locator("#requote-price").pressSequentially(next,{delay:video?110:10});
    await page.fill("#requote-source","模拟回函 R-02 第 3 行");
    await wait(700);
    if(video)await shot("draft");
    await act("#requote-form [type=submit]");
    await saved();
    await wait(950);
    stats.submitted=await lineBox();
    assert.equal(await page.innerText("#line-excess"),money(rate.excess));
    assert.equal(await page.innerText("#revised-excess"),money(revised.excess));
    await shot("submitted");
    await top();await wait(900);await shot("after");
    if(label!=="compact") {
      const [file]=await Promise.all([page.waitForEvent("download"),act("#export-audit")]);
      const out=dir+"/"+label+".csv";
      await file.saveAs(out);
      const csv=Papa.parse(await readFile(out,"utf8"),{header:true,skipEmptyLines:true});
      assert.deepEqual(csv.errors,[]);
      assert.equal(csv.data.length,demoRepairs.length);
      assert.equal(csv.data[first].最新差额,String(revised.excess));
      assert.equal(csv.data[first].已匹配超价差额,String(rate.excess));
      assert.equal(csv.data[pending].最新差额,"");
      stats.ref=csv.data[first].复核号;
      await page.reload();await ready();
      assert.equal(await page.inputValue("#requote-price"),next);
      await wait(650);
      await page.keyboard.press("Alt+j");await wait(750);await shot("handoff");
      await act("yl-handoff #close");await wait(350);
      await act("#open-history");
      await page.waitForFunction(()=>!document.querySelector("#history-preview").disabled);
      await wait(700);await shot("history");
      await act("#history-preview");
      await page.waitForSelector("#review-history");
      await wait(750);
      await page.evaluate(()=>scrollTo(0,480));
      await wait(600);
      const before=await page.evaluate(()=>scrollY);
      await act("#close-review");
      await wait(400);await act("#history-preview");
      await page.waitForSelector("#review-history");await wait(700);
      const after=await page.evaluate(()=>scrollY);
      stats.reading=[before,after];
      assert.ok(before>0 && Math.abs(before-after)<2);
      await shot("restored");await act("#close-review");await act("#history-close");
      const fixture=await loadDeskFiles(page);
      await top();await wait(950);await shot("long-start");
      for(const side of ["repair","contract"])assert.deepEqual(await readFile("samples/"+fixture[side].name),fixture[side].buffer);
      stats.batteryLines=[fixture.repairLines[0],fixture.contractLines[0]];
      for(const [side,n] of [["quote",fixture.repairLines[0]],["rate",fixture.contractLines[0]]]){
        assert.equal(await page.locator("#desk-"+side+" tr[aria-current] th").textContent(),String(n));
      }
      if(touch){await act("#tab-rate");await wait(900);await shot("long-rate");}
      else{
        await act("#desk-rate .paper-pages button:first-child");await wait(850);
        await shot("browse");
        await act("#recenter");await wait(900);await shot("recenter");
      }
      await act("#next-row");await wait(700);
      await act("#next-row");await wait(900);
      await shot("long");
      for (const [side,n] of [["quote",fixture.repairLines[2]],["rate",fixture.contractLines[2]]]){
        assert.equal(await page.locator("#desk-"+side+" tr[aria-current] th").textContent(),String(n));
      }
      stats.physical=[fixture.repairLines[2],fixture.contractLines[2]];
      await wait(650);
    }
    if (finish) stats.capture=await finish(markers);
    await context.close();
    assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
    result.windows.push(stats);
    console.log(label,JSON.stringify(stats));
  }
  await writeFile(dir+"/checks.json",JSON.stringify(result,null,2)+"\n");
}finally{await browser.close()}
