// Replays synthetic evidence only. Use the loopback server with an isolated database.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import Papa from 'papaparse';
import { unzipSync } from 'fflate';

const url = new URL(process.env.TEST_URL || 'http://127.0.0.1:4187/');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
const out = 'test-results/ss02-1217/' + (process.env.REPLAY_ID || 'current');
const baseline = Boolean(process.env.BASELINE || process.env.BASELINE_HTML);
await mkdir(out, {recursive:true});
const launch = () => chromium.launch({executablePath:process.env.CHROME_PATH,args:["--disable-gpu"]});
async function printPdf(page,path) {
  // Playwright's printToPDF can outlive the ordinary page action timeout.
  // Fail this run explicitly rather than leaving a partially verified export.
  let timer;
  try {
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    await Promise.race([
      page.pdf({path,preferCSSPageSize:true,printBackground:true}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("PDF timed out: "+path)),20000);}),
    ]);
  } finally { clearTimeout(timer); }
}
const browser = await launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  const click = s=>page.locator(s).click();
  async function saveDownload(s, name, encoding='utf8') {
    const [download] = await Promise.all([page.waitForEvent('download'), click(s)]);
    const path = out + '/' + name;
    await download.saveAs(path);
    return readFile(path, encoding);
  }
  const ready = () => page.locator('main:not([inert])').waitFor();
  const saved = () => page.waitForFunction(()=>document.querySelector('#workspace-status').textContent==='已保存到数据库');
  if(process.env.BASELINE_HTML) await page.route(url.href,route=>route.fulfill({
    path:process.env.BASELINE_HTML,contentType:"text/html;charset=utf-8"
  }));
  await page.goto(url.href);
  await ready();
  await page.screenshot({path:out+'/home.png'});
  for (const [sample, known] of [['A',[0,10]], ['B',[0,1,4]]]) {
    await click('#repair-import');
    for (const [side, doc] of [['repair','报价'],['contract','价目']]) {
      await page.locator('#'+side+'-file').setInputFiles('samples/模拟'+sample+'-'+doc+'.csv');
    }
    await click('#repair-import-apply');
    await page.locator('#repair-import-dialog').waitFor({state:'hidden'});
    const attach = !baseline && sample==='A' && process.env.REPLAY_ATTACHMENT==='1';
    if(attach) {
      await click('#open-replies');
      const request = await saveDownload('#download-request','request.csv');
      const {data:[header,battery,filter]}=Papa.parse(request);
      battery[8]='490';
      battery[10]='R-02';
      filter[9]='AF-20 对应型号页待补';
      filter[10]='R-02';
      const file=Buffer.from('\uFEFF'+Papa.unparse([header,filter,battery]));
      await page.locator('#reply-file').setInputFiles({name:'模拟A-回函.csv',mimeType:'text/csv',buffer:file});
      await page.locator('#reply-message').filter({hasText:'可登记 2 行'}).waitFor();
      await click('#reply-apply');
      await page.locator('#reply-message').filter({hasText:'已登记 2 行'}).waitFor();
      await click('#close-replies');
      await click('[data-row="0"]');
      assert.deepEqual(await saveDownload('#response-evidence button','reply.csv',null),file);
    } else if(sample==='A') {
      await click('[data-row="0"]');
      await page.fill('#requote-price','490');
      if (await page.locator('#requote-source').count()) await page.fill('#requote-source','合成回函 R-02 第3行');
      await click('#requote-form [type=submit]');
    }
    await saved();
    await page.reload();
    await ready();
    const csv = Papa.parse(await saveDownload('#export-audit',sample+'.csv'),{header:true,skipEmptyLines:true});
    if (!baseline) {
      await page.screenshot({path:out+'/'+sample+'-ledger.png',fullPage:true});
      await page.setViewportSize({width:375,height:812});
      await page.screenshot({path:out+'/'+sample+'-phone.png',fullPage:true});
      await click('#open-replies');
      await page.screenshot({path:out+'/'+sample+'-replies.png'});
      await click('#close-replies');
      await page.setViewportSize({width:1440,height:900});
    }
    assert.deepEqual(csv.errors,[]);
    const rows=csv.data;
    const comparable = rows.flatMap((r,i)=>r.已匹配超价差额!==''?[i]:[]);
    const falseOver = comparable.filter(i=>!known.includes(i) && +rows[i].已匹配超价差额>0);
    const missed = known.filter(i=>!comparable.includes(i));
    const timings = await page.evaluate(async ()=>{
      const buttons = Array.from(document.querySelectorAll('#items [data-row]'));
      const samples = buttons.map(()=>[]);
      for(let j=0;j<6;j++) for(const [i,b] of buttons.entries()) {
        const start = performance.now();
        b.click();
        const label = document.querySelector('#repair-row .source');
        if (!label?.innerText.includes('第'+(i+2)+'行') || !document.querySelector('#contract-row').innerText)
          throw Error('定位错误 '+i);
        await new Promise(requestAnimationFrame);
        if(j) samples[i].push(+(performance.now()-start).toFixed(1));
      }
      return samples.map(times=>times.sort((a,b)=>a-b)[2]);
    });
    await page.keyboard.press('Alt+j');
    const handoff = await saveDownload('yl-handoff #save',sample+'.txt');
    await click('yl-handoff #close');
    await click('#open-review');
    await page.screenshot({path:out+'/'+sample+'-review.png'});
    if (!baseline) {
      await click('#pack-panel summary');
      const zip = unzipSync(await saveDownload('#download-pack',sample+'.zip',null));
      assert.deepEqual(Buffer.from(zip['核价明细.csv']),await readFile(out+'/'+sample+'.csv'));
      if (attach) assert.deepEqual(Buffer.from(zip['原件/03-回函.csv']),await readFile(out+'/reply.csv'));
      const report = out+'/'+sample+'-offline.html';
      await writeFile(report,zip['全单复核表.html']);
      const reader=await launch();
      try {
        const offline=await reader.newPage({viewport:{width:375,height:812},offline:true});
        await offline.goto(pathToFileURL(report).href);
        assert.equal(await offline.locator('.review-line').count(),rows.length);
        assert.equal(await offline.locator('script,button,input').count(),0);
        assert.ok(await offline.locator('.review-line').last().isVisible());
        await offline.screenshot({path:out+'/'+sample+'-offline.png'});
        await printPdf(offline,out+'/'+sample+'-offline.pdf');
      } finally { await reader.close(); }
      await click('#pack-panel summary');
      await printPdf(page,out+'/'+sample+'-exceptions.pdf');
      await page.check('#review-all');
      assert.equal(await page.locator('.review-line').count(),rows.length);
      await printPdf(page,out+'/'+sample+'.pdf');
    }
    await click('#close-review');
    await saved();
    const summary={sample, count:rows.length,comparable:comparable.length, pending:rows.length-comparable.length,
      falseOverRows:falseOver.map(i=>i+2),missedRows:missed.map(i=>i+2),
      original:await page.innerText('#excess'),latest:await page.innerText('#latest-total'),timings,
      results:rows.map(r=>[r.配件名称,r.核对结果,r.已匹配超价差额,r.依据])};
    console.log(summary, handoff.slice(-180));
    await writeFile(out+'/'+sample+'.json', JSON.stringify(summary,null,2));
    if(!baseline) {
      assert.deepEqual(comparable, known);
      assert.equal(summary.original, sample==='A'?'¥80.00':'¥23.34');
      if(sample==='A'){
        assert.match(summary.latest,/¥20.00/);
        assert.match(handoff,/¥80\.00[\s\S]*¥20\.00/);
        assert.equal(rows[0].维修方复报单价,'490');
        if (attach) assert.equal(rows[0].最新复报原件标识,rows[1].回函原件标识);
      }
    }
  }
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
