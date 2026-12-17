// Validate the actual local ZIP with a fresh isolated database. Both child
// processes belong to this test. The initially occupied port is also ours.
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join, resolve, sep } from "node:path";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { unzipSync } from "fflate";
import Papa from "papaparse";
import {shuffledSheets} from "./desk-fixture.mjs";

const base = fileURLToPath(new URL("../", import.meta.url));
const archive = unzipSync(await readFile(join(base,"output","一单查价-本机版.zip")));
const temp = join(base,"test-results","ss02-1217");
await mkdir(temp,{recursive:true});
const folder = await mkdtemp(join(temp,"运行副本-"));
const cwd = join(folder,"一单查价");
for (const [key,bytes] of Object.entries(archive)) {
  const path = resolve(folder,key);
  assert.ok(path.startsWith(cwd + sep));
  assert.doesNotMatch(key,/workspace-data|test-results|node_modules|\.sqlite|\.env|\.log$/);
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,bytes);
}
assert.deepEqual(await readFile(join(cwd,"index.html")),await readFile(join(base,"index.html")));
const busy = createServer((req,res)=>res.end("untouched"));
busy.listen(0,"127.0.0.1");
await once(busy,"listening");
const reserved = busy.address().port;
let handle, browser;
async function launch(port) {
  handle = spawn(process.execPath,["--no-global-search-paths","server.mjs","--desktop"],{
    cwd, windowsHide:true, stdio:["ignore","pipe","pipe"],
    env:{...process.env,PORT:String(port),WORKSPACE_DATA_DIR:join(folder,"isolated"),YL_NO_BROWSER:"1"}
  });
  handle.stderr.pipe(process.stderr,{end:false});
  const [chunk] = await Promise.race([
    once(handle.stdout,"data",{signal:AbortSignal.timeout(10000)}),
    once(handle,"exit").then(([code])=>{throw Error("Server exited before startup: "+code)})
  ]);
  const url = new URL(/http:\/\/127\.0\.0\.1:\d+\//.exec(chunk.toString())[0]);
  const status = await (await fetch(new URL("api/status",url))).json();
  assert.equal(status.service,"yonglian-repair-audit");
  return url;
}
async function stop() {
  if (!handle || handle.exitCode !== null || handle.signalCode !== null) return;
  const stopped=once(handle,"exit");
  handle.kill();
  await stopped;
}
try {
  const url = await launch(reserved);
  assert.notEqual(Number(url.port),reserved);
  assert.equal(await (await fetch("http://127.0.0.1:"+reserved)).text(),"untouched");
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH, args:["--disable-gpu"]});
  const page = await browser.newPage({viewport:{width:375,height:812}});
  const errors = [], external = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>{
    const request=new URL(route.request().url());
    if (request.origin === url.origin) return route.continue();
    external.push(request.origin);
    return route.abort();
  });
  page.setDefaultTimeout(10000);
  const saved = () => page.waitForFunction(()=>document.querySelector("#workspace-status").textContent === "已保存到数据库");
  await page.goto(url.href);
  await page.click("#repair-import");
  await page.click("#exercise-panel summary");
  await page.click("#load-exercise");
  await page.click("#repair-import-apply");
  await page.fill("#requote-price","490");
  await page.fill("#requote-source","隔离演练 03");
  await page.click("#requote-form [type=submit]");
  await saved();
  await page.click('[data-row="3"]');
  await saved();
  await stop();
  const restored=await launch(url.port);
  assert.equal(restored.href,url.href);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.innerText("#detail-title"),"水泵");
  await page.click('[data-row="0"]');
  assert.equal(await page.inputValue("#requote-price"),"490");
  assert.equal(await page.inputValue("#requote-source"),"隔离演练 03");
  assert.equal(await page.innerText("#excess"),"¥80.00");
  assert.match(await page.innerText("#latest-total"),/¥20.00/);
  await page.keyboard.press("Alt+j");
  await page.locator("yl-handoff #close").click();
  const [download]=await Promise.all([page.waitForEvent("download"),page.click("#export-audit")]);
  const csv=Papa.parse((await buffer(await download.createReadStream())).toString("utf8"),{header:true});
  assert.equal(csv.data.length,12);
  assert.equal(csv.data[0].最新差额,"20");
  const sheets=shuffledSheets();
  await page.click("#repair-import");
  for(const side of ["repair","contract"]) {
    const file=join(cwd,"samples",sheets[side].name);
    assert.deepEqual(await readFile(file),sheets[side].buffer);
    await page.locator("#"+side+"-file").setInputFiles(file);
  }
  await page.click("#repair-import-apply");
  await page.waitForSelector("#repair-import-dialog",{state:"hidden"});
  await saved();
  assert.equal(await page.locator("#items .item").count(),sheets.rows.length);
  assert.equal(await page.innerText("#desk-quote tr[aria-current] th"),String(sheets.repairLines[0]));
  await page.click("#tab-rate");
  assert.equal(await page.innerText("#desk-rate tr[aria-current] th"),String(sheets.contractLines[0]));
  await page.click("#desk-rate .paper-pages button:first-child");
  assert.equal(await page.locator("#desk-rate tr[aria-current]").count(),0);
  await page.click("#desk-rate .paper-locate");
  assert.equal(await page.innerText("#desk-rate tr[aria-current] th"),String(sheets.contractLines[0]));
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);
  console.log("Portable runtime:",Object.keys(archive).length,"files. Port fallback, restart, selection, 80 -> 20, Alt+J, CSV, reversed sheets OK.");
  console.log("Test copy:",cwd);
} finally {
  await browser?.close();
  await stop();
  busy.close();
}
