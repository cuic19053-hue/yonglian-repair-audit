// Local-only reproducible timings. No real input or hand-operated time estimates.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const root = new URL(process.env.TEST_URL || "http://127.0.0.1:4187/");
assert.ok(["localhost","127.0.0.1","[::1]"].includes(root.hostname));
const output = "test-results/ss02-1217/" + (process.env.REPLAY_ID || "current");
await mkdir(output,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:["--disable-gpu"]});
const sizes = [120,600];
const stats=[];
const time = async action => {
  const t = performance.now();
  await action();
  return +(performance.now()-t).toFixed(1);
};
try {
  for(const size of sizes){
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    console.log("Starting",size);
    page.on("requestfailed",req=>console.log("failed",req.url(),req.failure()));
    page.on("response",res=>{if(!res.ok())console.log(res.status(),res.url());});
    page.on("crash",()=>console.log("Chromium render process exited"));
    page.setDefaultTimeout(25000);
    const errors=[];
    page.on("pageerror",err=>errors.push(err.message));
    let bytes=0,writes=0;
    page.on("request",req=>{
      if(req.method()==="POST" && req.url().endsWith("/snapshot")){
        bytes += req.postDataBuffer().length;
        writes++;
      }
    });
    if(process.env.BASELINE_HTML) await page.route(root.href,r=>r.fulfill({path:process.env.BASELINE_HTML,contentType:"text/html;charset=utf-8"}));
    const saved = async()=>page.waitForFunction(()=>{
      const status = document.querySelector("#workspace-status").textContent;
      if (/未保存|失败/.test(status)) throw Error(status);
      return status==="已保存到数据库";
    },null,{polling:30});
    await page.goto(root.href);
    await page.click("#repair-import");
    for(const repair of [true,false]) {
      const header = repair ? "配件名称,规格,单位,数量,维修单价,核价基准日,税口径" : "配件名称,规格,单位,合同单价,生效日期,有效期至,税口径";
      const data=Array.from({length:size},(_,i)=>"模拟配件"+(i+1)+",D-"+(i+1)+",件,"+
        (repair?"2,520,2026-11-24":"480,2026-01-01,2026-12-31")+",含税");
      await page.locator(repair?"#repair-file":"#contract-file").setInputFiles({
        name:(repair?"模拟长报价":"模拟长价目")+".csv",mimeType:"text/csv",buffer:Buffer.from([header,...data].join("\r\n"))});
    }
    await saved();
    const matchMs=await time(async()=>{await page.click("#repair-import-apply");await page.locator("#repair-import-dialog").waitFor({state:"hidden"});await saved()});
    assert.equal(await page.locator("#items .item").count(),size);
    bytes=0;writes=0;
    const clicks=await page.evaluate(async size=>{
      const times=[];
      for(let i=0;i<20;i++){
        const index=(i*37+9)%size;
        const t=performance.now();
        document.querySelector('[data-row="'+index+'"]').click();
        if(!document.getElementById("contract-row").innerText.includes("第"+(index+2)+"行"))throw Error("定位丢失");
        await new Promise(requestAnimationFrame);
        times.push(+(performance.now()-t).toFixed(1));
      }
      return times;
    },size);
    console.log("Clicked",size,clicks,"status",await page.textContent("#workspace-status"));
    const saveTailMs=await time(saved);
    const position={writes,bytes};
    const active=await page.innerText("#detail-title");
    await page.reload();
    await page.locator("main:not([inert])").waitFor();
    assert.equal(await page.innerText("#detail-title"),active);
    const requoteMs=await time(async()=>{
      await page.fill("#requote-price","490");
      await page.click("#requote-form [type=submit]");
      await saved();
    });
    const reportMs=await time(async()=>{await page.click("#open-review");await page.locator("#review-lines .review-line").last().waitFor()});
    assert.equal(await page.locator("#review-lines .review-line").count(),size);
    // Opt in only for a local print regression, outside the opening timer.
    if (size===120 && process.env.LONG_PRINT==="1") {
      await page.check("#review-all");
      const code=await page.textContent("#review-code");
      await writeFile(output+"/long-code.txt",code);
      let timer;
      try {
        await Promise.race([
          page.pdf({path:output+"/long.pdf",preferCSSPageSize:true,printBackground:true}),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Long print timed out")),30000);}),
        ]);
      } finally {clearTimeout(timer);}
    }
    const sorted=[...clicks].sort((a,b)=>a-b);
    stats.push({size,matchMs,position,clicks,median:+((sorted[9]+sorted[10])/2).toFixed(1),p95:sorted[18],saveTailMs,requoteMs,reportMs});
    await page.close();
    assert.deepEqual(errors,[]);
    console.log(stats.at(-1));
    await writeFile(output+"/timings.json",JSON.stringify(stats,null,2));
  }
} finally {await browser.close()}
