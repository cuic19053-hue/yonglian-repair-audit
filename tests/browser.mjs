// Start the app with npm start, then run npm run test:browser.
// Against Pages: TEST_URL=https://owner.github.io/yonglian-repair-audit/ npm run test:browser
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { buffer } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import Papa from "papaparse";
import { xlsxPair, workbook, appendSheet, firstRate, rateHeader, overlapRate, quotedBattery, twoSheets, maskSheet } from "./xlsx-evidence.mjs";
import { unzipSync, strFromU8 } from "fflate";
import {loadDeskFiles, shuffledSheets} from "./desk-fixture.mjs";

const base = new URL(process.env.TEST_URL || "http://127.0.0.1:4187/");
if (!base.pathname.endsWith("/index.html") && !base.pathname.endsWith("/")) base.pathname += "/";
const home = new URL("index.html", base);
const staticHome = new URL(home);
const chromeArgs = [];
if (["localhost", "[::1]"].includes(home.hostname) || /^127(?:\.\d+){3}$/.test(home.hostname)) {
  // Use the same static files on the same port, exercising the production OCR branch.
  staticHome.hostname = "ss02-browser.test";
  const address = home.hostname === "localhost" ? "127.0.0.1" : home.hostname;
  chromeArgs.push("--unsafely-treat-insecure-origin-as-secure=" + staticHome.origin);
  chromeArgs.push("--host-resolver-rules=MAP ss02-browser.test " + address, "--no-proxy-server");
}

const chromeOnMac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let browser;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || (existsSync(chromeOnMac) ? chromeOnMac : undefined),
    headless: true,
    args: chromeArgs,
  });
});
after(async () => { await browser?.close(); });

async function openHome(t, url = home, viewport = { width: 1280, height: 860 }, setup, touch=false) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block", hasTouch:touch, isMobile:touch });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, [], "Uncaught browser errors");
  });
  page.setDefaultTimeout(15_000);
  if (setup) await setup(page);
  const response = await page.goto(url.href);
  assert.ok(response?.ok(), `Opening ${url.href} returned ${response?.status()}`);
  assert.equal(new URL(page.url()).pathname, url.pathname);
  await page.locator("main:not([inert]) #repair-import").waitFor();
  return page;
}

async function saved(page) {
  await page.waitForFunction(() => document.querySelector("#workspace-status").textContent === "已保存到数据库");
}

// Explicitly supply the basis for the legacy minimal-column fixtures.
async function supplement(page) {
  await page.locator(".basis-fields").waitFor();
  for (const [key, date] of Object.entries({asOf:"2026-11-24", start:"2026-01-01", end:"2026-12-31"})) {
    const field = page.locator('[data-basis="' + key + '"]');
    if (await field.isEnabled()) await field.fill(date);
  }
  await page.locator('[data-basis="tax"]').selectOption("含税");
}

async function originalBytes(button) {
  const [file] = await Promise.all([button.page().waitForEvent("download"), button.click()]);
  return buffer(await file.createReadStream());
}

async function auditCsv(page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#export-audit").click(),
  ]);
  assert.match(file.suggestedFilename(), /\.csv$/i);
  const stream = await file.createReadStream();
  assert.ok(stream, await file.failure());
  const csv = (await buffer(stream)).toString("utf8");
  const { data, errors } = Papa.parse(csv, { header: true, skipEmptyLines: true });
  assert.deepEqual(errors, []);
  return data;
}

async function checkMobile(page) {
  const sizes = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    const dialogBody = document.querySelector("dialog[open] .rimp-body");
    return {
      viewport: document.documentElement.clientWidth,
      document: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      dialogOverflow: dialogBody ? dialogBody.scrollWidth - dialogBody.clientWidth : 0,
    };
  });
  assert.ok(sizes.viewport <= 375 && sizes.document <= sizes.viewport + 1 && sizes.dialogOverflow <= 1,
    "Horizontal overflow on mobile: " + JSON.stringify(sizes));
}

// Use an independent, legible receipt with values absent from the built-in demo.
// Draw it as pixels so neither the parser nor the OCR engine can read hidden text.
async function receiptPng(page, firstPrice = "540.00") {
  const encoded = await page.evaluate(price => {
    const canvas = document.createElement("canvas");
    canvas.width = 1500;
    canvas.height = 520;
    const g = canvas.getContext("2d");
    g.fillStyle = "white";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "black";
    g.font = '42px "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
    const xs = [48, 450, 760, 965, 1175];
    const lines = [
      ["配件名称", "规格", "单位", "数量", "维修单价"],
      ["启动电池", "BAT-24", "块", "2", price],
      ["制动软管", "BR-18", "条", "1", "72.00"],
    ];
    lines.forEach((line, i) => line.forEach((cell, j) => g.fillText(cell, xs[j], 100 + i * 150)));
    return canvas.toDataURL("image/png").split(",")[1];
  }, firstPrice);
  return Buffer.from(encoded, "base64");
}

test("Automotive sample exposes the original proof, contract match, and pending amounts", async (t) => {
  const page = await openHome(t);
  assert.match(await page.locator("#formula").innerText(), /520\.00.*480\.00.*2.*80\.00/);
  await page.locator("#photo-frame").click();
  await page.locator("#large-photo").evaluate((image) => image.decode());
  assert.ok(await page.locator("#large-mark").isVisible());
  await page.locator("#close-photo").click();
  await page.locator("#show-contract").click();
  assert.match(await page.locator("#catalog-rows .highlight").innerText(), /车辆启动蓄电池/);
  await page.locator("#catalog-close").click();
  const records = await auditCsv(page);
  assert.equal(records.length, 4);
  const amount = (name) => records.find((row) => row.配件名称 === name)?.已匹配超价差额;
  assert.equal(Number(amount("车辆启动蓄电池")), 80);
  assert.equal(amount("空气滤芯"), "");
  assert.equal(amount("雨刷连杆"), "");
});

test("Static browser OCR reads two rows; corrected and confirmed import exports an 80 yuan difference", async (t) => {
  const page = await openHome(t, staticHome, { width: 375, height: 812 });
  const snapshots = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/snapshot")) snapshots.push(req.postDataJSON().state);
  });
  const context = page.context();
  const requests = [];
  const assetResponses = [];
  const workers = [];
  context.on("request", (req) => {
    if (/^https?:/.test(req.url())) requests.push({ method: req.method(), url: req.url() });
  });
  context.on("response", (response) => {
    if (response.url().startsWith(new URL("vision-ocr/", staticHome).href))
      assetResponses.push({ url: response.url(), status: response.status() });
  });
  page.on("worker", (worker) => workers.push(worker.url()));
  await checkMobile(page);
  await page.locator("#repair-import").click();
  assert.match(await page.locator(".rimp-hint").innerText(), /选择文件后.*原件.*本项目数据库/);
  const contractBytes = Buffer.from("配件名称,规格,单位,合同单价,别名\r\n启动电池,BAT-24,块,500,\r\n制动软管,BR-20,条,70,\r\n");
  const photoBytes = await receiptPng(page);
  await page.locator("#contract-file").setInputFiles({
    name: "车辆配件合同.csv", mimeType: "text/csv", buffer: contractBytes,
  });
  const apply = page.locator("#repair-import-apply");
  assert.ok(await apply.isDisabled(), "Both inputs are required");
  await page.locator("#repair-file").setInputFiles({
    name: "车辆维修凭据.png", mimeType: "image/png", buffer: photoBytes,
  });

  const rows = page.locator("[data-draft-row]");
  await rows.first().waitFor({ timeout: 180_000 });
  const source = await page.locator('[data-slot="repair"] p').innerText();
  assert.match(source, /浏览器 OCR.*已按表头分列/);
  assert.equal(await rows.count(), 2, source);
  const field = (i, key) => rows.nth(i).locator('[data-field="' + key + '"]');
  for (const [i, [spec, qty, price]] of [["BAT-24", 2, 540], ["BR-18", 1, 72]].entries()) {
    assert.ok((await field(i, "name").inputValue()).trim(), "OCR returned an empty part name");
    assert.equal((await field(i, "spec").inputValue()).replace(/\s/g, ""), spec, "OCR part specification");
    assert.equal(Number(await field(i, "qty").inputValue()), qty, "OCR quantity on row " + (i + 1));
    assert.equal(Number(await field(i, "price").inputValue()), price, "OCR price on row " + (i + 1));
  }
  assert.ok(workers.some((url) => url === new URL("vision-ocr/worker.min.js", staticHome).href), "Local OCR worker started");
  for (const name of ["worker.min.js", "tesseract-core-lstm.wasm.js", "chi_sim.traineddata.gz", "eng.traineddata.gz"]) {
    const url = new URL("vision-ocr/" + name, staticHome).href;
    assert.ok(assetResponses.some((response) => response.url === url), "Missing OCR asset response: " + name);
  }
  assert.deepEqual(assetResponses.filter(({ status }) => status < 200 || status >= 300), []);
  assert.ok(await apply.isDisabled(), "OCR must not apply automatically");
  await checkMobile(page);

  // Chinese name transcription can vary by platform. Review against the rendered receipt.
  for (const [i, cells] of [
    { name: "启动电池", spec: "BAT-24", unit: "块" },
    { name: "制动软管", spec: "BR-18", unit: "条" },
  ].entries()) {
    for (const [key, value] of Object.entries(cells)) await field(i, key).fill(value);
  }
  const reviewed = page.locator("#repair-reviewed");
  await field(0, "price").fill("541");
  await supplement(page);
  await reviewed.check();
  await field(0, "price").fill("540");
  assert.ok(!await reviewed.isChecked() && await apply.isDisabled(), "Correction invalidates confirmation");
  await reviewed.check();
  await saved(page);
  const draftWrites = snapshots.length;
  await page.reload();
  await page.locator("#repair-import-dialog[open]").waitFor();
  assert.equal(snapshots.length, draftWrites, "Opening a saved draft must not write a revision");
  assert.equal(await field(0, "price").inputValue(), "540");
  assert.ok(await reviewed.isChecked());
  await page.locator("#repair-draft img").evaluate(img => img.decode());
  assert.deepEqual(await originalBytes(page.locator('[data-slot="contract"]').getByText("下载原件")), contractBytes);
  await apply.click();
  await page.locator("#repair-import-dialog").waitFor({ state: "hidden" });
  assert.match(await page.locator("#source").innerText(), /浏览器 OCR.*车辆维修凭据\.png.*车辆配件合同\.csv/);
  assert.match(await page.locator("#formula").innerText(), /540\.00.*500\.00.*2.*80\.00/);
  assert.match(await page.locator("#excess").innerText(), /80\.00/);
  assert.ok(await page.locator("#photo-mark").isVisible(), "Original OCR bbox survives correction");
  const records = await auditCsv(page);
  assert.deepEqual(records.map((row) => row.配件名称), ["启动电池", "制动软管"]);
  assert.equal(Number(records[0].已匹配超价差额), 80);
  assert.equal(records[1].已匹配超价差额, "");
  assert.match(records[0].维修单来源, /车辆维修凭据\.png/);
  assert.match(records[0].匹配合同来源, /车辆配件合同\.csv/);
  await checkMobile(page);
  await page.locator("#follow-status").selectOption("待补材料");
  await page.locator("#follow-note").fill("复核电池含税单价");
  await page.locator('[data-filter="over"]').click();
  await page.locator("#repair-import").click();
  await page.locator('[data-sample="contract"]').click();
  await page.locator("#repair-import-dialog [data-close]").click();
  await saved(page);
  const writes = snapshots.length;
  const active = snapshots.at(-1);
  assert.ok(active.originals.contract.id && active.originals.repair.id);
  assert.doesNotMatch(JSON.stringify(snapshots), /data:image|;base64,|blob:https?:/);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(snapshots.length, writes, "Startup must not save the demo or re-save restored data");
  assert.equal(await page.locator("#follow-status").inputValue(), "待补材料");
  assert.equal(await page.locator("#follow-note").inputValue(), "复核电池含税单价");
  assert.equal(await page.locator('[data-filter="over"]').getAttribute("aria-pressed"), "true");
  await page.locator("#photo-frame").click();
  await page.locator("#large-photo").evaluate(img => img.decode());
  assert.ok(await page.locator("#large-mark").isVisible());
  await page.locator("#close-photo").click();
  assert.deepEqual(await originalBytes(page.locator("#originals button").first()), photoBytes);
  assert.deepEqual(await originalBytes(page.locator("#originals button").last()), contractBytes);
  await page.locator("#repair-import").click();
  assert.match(await page.locator('[data-slot="contract"] p').innerText(), /合成示例/);

  const unexpected = requests.filter(({ method, url }) => {
    const { origin, pathname } = new URL(url);
    if (pathname.startsWith("/api/workspaces/repair/")) return ![staticHome.origin, "https://yl-repair-records.cuic19053.workers.dev"].includes(origin);
    return origin !== staticHome.origin || method !== "GET";
  });
  assert.deepEqual(unexpected, [], "Browser OCR runs locally while workspace saves use the project API");
});

test("Invalid photos and contracts block application and allow replacement", async (t) => {
  const page = await openHome(t);
  await page.locator("#repair-import").click();
  const apply = page.locator("#repair-import-apply");
  await page.locator('[data-sample="repair"]').click();
  await page.locator('[data-sample="contract"]').click();
  assert.ok(await apply.isEnabled());
  const cases = [
    ["repair", "损坏.png", "image/png", Buffer.from("not a photo"), /PNG|JPEG|解码/],
    ["contract", "错误编码.csv", "text/csv", Buffer.from([0xff, 0xfe]), /UTF-8/],
    ["contract", "表头不全.csv", "text/csv", Buffer.from("配件名称,规格\n启动电池,BAT-24"), /缺少/],
  ];
  for (const [key, name, mimeType, bytes, expected] of cases) {
    await page.locator("#" + key + "-file").setInputFiles({ name, mimeType, buffer: bytes });
    const error = page.locator(`[data-slot="${key}"] .rimp-error`);
    await error.waitFor();
    assert.match(await error.innerText(), expected);
    assert.ok(await apply.isDisabled(), name);
    await page.locator(`[data-sample="${key}"]`).click();
    assert.ok(await apply.isEnabled(), "Recovered after " + name);
  }
});

test("Follow-up records survive navigation and export alongside the original audit", async (t) => {
  const page = await openHome(t);
  const status = page.getByLabel("处置状态", { exact: true });
  const note = page.getByLabel("跟进备注", { exact: true });
  const next = page.locator("#next-open");
  const comparison = page.locator(".prices dd");
  assert.deepEqual(await comparison.allTextContents(), ["¥520.00", "¥480.00", "¥40.00", "¥80.00"]);
  await page.locator('[data-filter="over"]').click();
  const memo = '已联系维修方，要求提供"含税报价"。\n周五回访。';
  await status.selectOption("已联系维修方");
  await note.fill(memo);
  const battery = page.locator('.item[data-row="0"]');
  assert.equal(await battery.locator(".item-status").innerText(), "已联系维修方");
  assert.equal(await battery.locator(".item-note").textContent(), memo);
  await status.selectOption("已核实");
  await next.click();
  assert.equal(await page.locator("#detail-title").innerText(), "空气滤芯");
  assert.equal(await page.locator('[data-filter="all"]').getAttribute("aria-pressed"), "true");
  assert.deepEqual(await comparison.allTextContents(), ["¥150.00", "待核", "—", "—"]);
  assert.match(await page.locator("#contract-row").innerText(), /AF-10/);
  assert.ok(await page.locator("#formula").isHidden());
  await status.selectOption("待补材料");
  await note.fill("请补 AF-20 对应的合同页");
  await next.click();
  assert.equal(await page.locator("#detail-title").innerText(), "雨刷连杆");
  assert.match(await page.locator("#contract-row").innerText(), /没有可用于本行比价的合同条目/);
  await status.selectOption("已核实");
  await next.click();
  assert.equal(await note.inputValue(), "请补 AF-20 对应的合同页");
  assert.ok(await next.isDisabled());
  await status.selectOption("已核实");
  assert.equal(await page.locator("#remaining").innerText(), "本单待处置 0 项");
  await battery.click();
  assert.equal(await status.inputValue(), "已核实");
  assert.equal(await note.inputValue(), memo);
  assert.equal(await page.locator("#excess").innerText(), "¥80.00");
  const records = await auditCsv(page);
  assert.deepEqual(records.map(r => r.处置状态), ["已核实", "已核实", "已核实", "无需处置"]);
  assert.deepEqual(records.map(r => r.处置备注), [memo, "请补 AF-20 对应的合同页", "", ""]);
  assert.deepEqual(records.map(r => r.核对结果), ["超合同价", "规格待核", "目录外", "符合合同价"]);
  assert.deepEqual(records.map(r => r.已匹配超价差额), ["80", "", "", "0"]);

  await status.selectOption("待处置");
  assert.equal(await page.locator("#remaining").innerText(), "本单待处置 1 项");
  await page.locator("#sample").click();
  assert.equal(await note.inputValue(), "");
  assert.equal(await page.locator("#remaining").innerText(), "本单待处置 3 项");
});

test("Duplicate rows have distinct records and a new import starts a fresh document", async (t) => {
  const page = await openHome(t);
  const importTable = async (firstQty, secondQty) => {
    await page.locator("#repair-import").click();
    await page.locator("#repair-file").setInputFiles({
      name: "维修报价.csv", mimeType: "text/csv",
      buffer: Buffer.from([
        "配件名称,规格,单位,数量,维修单价",
        "空气滤芯,AF-10,只," + firstQty + ",130",
        "空气滤芯,AF-10,只," + secondQty + ",130",
        "车辆启动蓄电池,12V 60Ah,块,1,400",
      ].join("\r\n")),
    });
    await page.locator('[data-sample="contract"]').click();
    await supplement(page);
    await page.locator("#repair-import-apply").click();
    await page.locator("#repair-import-dialog").waitFor({ state: "hidden" });
  };
  await importTable(1, 2);
  await page.locator("#follow-status").selectOption("待补材料");
  await page.locator("#follow-note").fill("第一行等签收单");
  await page.locator('[data-row="1"]').click();
  assert.equal(await page.locator("#follow-note").inputValue(), "");
  await page.locator("#follow-status").selectOption("已联系维修方");
  await page.locator("#follow-note").fill("第二行等工单");
  assert.deepEqual((await auditCsv(page)).map(r => r.处置备注), ["第一行等签收单", "第二行等工单", ""]);

  await page.locator('[data-filter="over"]').click();
  assert.ok(await page.locator("#empty").isVisible());
  assert.ok(await page.locator("#detail").isHidden());
  await page.locator("#clear-filter").click();
  assert.equal(await page.locator("#follow-note").inputValue(), "第一行等签收单");
  await page.locator('[data-row="2"]').click();
  assert.equal(await page.locator("#unit-delta").innerText(), "−¥80.00");
  assert.equal(await page.locator("#line-excess").innerText(), "¥0.00");
  assert.ok(await page.locator("#follow-note").isHidden());
  assert.ok(await page.locator("#repair-image").isHidden());
  await page.locator("#repair-import").click();
  await page.locator('[data-sample="repair"]').click();
  await page.locator("#repair-import-dialog [data-close]").click();
  assert.equal((await auditCsv(page))[1].处置备注, "第二行等工单");
  await importTable(2, 1);  // Same filename, repeated part names and swapped row quantities.
  const reset = await auditCsv(page);
  assert.deepEqual(reset.map(r => r.处置状态), ["待处置", "待处置", "无需处置"]);
  assert.deepEqual(reset.map(r => r.处置备注), ["", "", ""]);
  assert.deepEqual(reset.map(r => r.核对结果), ["待复核", "待复核", "符合合同价"]);
});

test("Phone users can inspect the highlighted original and return to the selected line", async (t) => {
  const page = await openHome(t, home, { width: 375, height: 812 });
  await page.locator('[data-row="1"]').click();
  assert.ok(await page.locator("#detail-title").evaluate(el => el === document.activeElement));
  const top = await page.locator(".proof").boundingBox();
  assert.ok(top.y >= 0 && top.y < 32, "Selection brings the comparison into view");
  await page.getByRole("link", { name: "查看核价依据" }).click();
  await page.locator("#photo-frame").click();
  const zoom = page.locator("#photo-zoom");
  await zoom.click();
  assert.equal(await zoom.getAttribute("aria-pressed"), "true");
  assert.ok(await page.locator("#large-mark").isVisible());
  assert.ok(await page.locator(".photo-viewport").evaluate(el => el.scrollWidth > el.clientWidth));
  await zoom.click();
  assert.ok(await page.locator(".photo-viewport").evaluate(el => el.scrollWidth === el.clientWidth));
  await page.locator("#close-photo").click();
  await page.locator("#back-to-items").click();
  assert.ok(await page.locator('[data-row="1"]').evaluate(el => el === document.activeElement));
  await checkMobile(page);
});

test("Photo sources and evidence boxes follow the actual OCR, corrected and manual rows", async (t) => {
  const page = await openHome(t, staticHome);
  const filename = "复核报价.png";
  const png = await receiptPng(page, ""); // The pixels in the first price cell are blank.
  const rows = page.locator("[data-draft-row]");
  const field = (i, key) => rows.nth(i).locator('[data-field="' + key + '"]');
  const source = page.locator("#source");
  const rowSource = page.locator("#repair-row .source");
  const mark = page.locator("#photo-mark");
  async function apply() {
    await page.locator("#repair-reviewed").check();
    await page.locator("#repair-import-apply").click();
    await page.locator("#repair-import-dialog").waitFor({ state: "hidden" });
  }
  async function fillManual(i, name) {
    const values = { name, spec: "ZZ-1", unit: "套", qty: "5", price: "33" };
    for (const [key, value] of Object.entries(values)) await field(i, key).fill(value);
  }
  await page.locator("#repair-import").click();
  await page.locator('[data-sample="contract"]').click();
  await page.locator("#repair-file").setInputFiles({ name: filename, mimeType: "image/png", buffer: png });
  await rows.first().waitFor({ timeout: 180_000 });
  assert.equal(await rows.count(), 2);
  assert.equal(await field(0, "price").inputValue(), "");
  await field(0, "price").fill("525");
  await field(0, "qty").fill("3");
  const secondPrice = await field(1, "price").inputValue();
  await field(1, "price").fill("90");
  await field(1, "price").fill(secondPrice); // Restoring the OCR value restores its provenance.
  await page.locator("[data-add-row]").click();
  await fillManual(2, "另录线束");
  await apply();
  assert.match(await source.innerText(), /浏览器 OCR.*识别原值 1 行、人工校订 1 行、手工录入 1 行/);
  const mixed = await auditCsv(page);
  assert.equal(mixed.length, 3);
  const sources = mixed.map(record => record.维修单来源);
  assert.match(sources[0], /原图OCR \+ 人工校订（修改数量、补录维修单价）.*照片第 1 行/);
  assert.match(sources[1], /原图OCR · 浏览器 OCR · 照片第 2 行/);
  assert.equal(sources[2], filename + " · 手工录入 · 草稿第 3 行");
  let firstTop;
  for (let i = 0; i < 3; i++) {
    await page.locator('[data-row="' + i + '"]').click();
    assert.equal(await rowSource.innerText(), sources[i]);
    assert.equal(await mark.isVisible(), i < 2);
    if (i === 0) firstTop = await mark.evaluate(el => parseFloat(el.style.top));
    if (i === 1) assert.ok(await mark.evaluate(el => parseFloat(el.style.top)) > firstTop);
  }
  const photo = await page.locator("#photo").getAttribute("src");
  assert.ok(photo.startsWith("data:image/png;base64,"));
  await page.locator("#repair-import").click();
  await rows.first().locator("[data-delete-row]").click();
  // Replace all original fields of the surviving OCR row in place.
  await fillManual(0, "重录灯罩");
  assert.ok(await page.locator("[data-bbox]").isHidden());
  await apply();
  assert.match(await source.innerText(), /本地照片 · 手工录入/);
  assert.doesNotMatch(await source.innerText(), /OCR/);
  assert.ok(await mark.isHidden());
  assert.equal((await auditCsv(page))[0].维修单来源, filename + " · 手工录入 · 草稿第 1 行");

  await page.locator("#repair-import").click();
  while (await rows.count()) await rows.last().locator("[data-delete-row]").click();
  for (const [i, name] of ["密封圈", "水管"].entries()) {
    await page.locator("[data-add-row]").click();
    await fillManual(i, name);
  }
  await apply();
  assert.match(await source.innerText(), /本地照片 · 手工录入/);
  assert.doesNotMatch(await source.innerText(), /OCR/);
  const manual = await auditCsv(page);
  assert.equal(manual.length, 2);
  for (const [i, record] of manual.entries()) {
    await page.locator('[data-row="' + i + '"]').click();
    assert.equal(record.维修单来源, filename + " · 手工录入 · 草稿第 " + (i + 1) + " 行");
    assert.equal(await rowSource.innerText(), record.维修单来源);
    assert.equal(await page.locator("#photo").getAttribute("src"), photo);
    await page.locator("#photo-frame").click();
    assert.ok(await page.locator("#large-photo").isVisible());
    assert.ok(await page.locator("#large-mark").isHidden());
    await page.locator("#close-photo").click();
  }
});

test("History restores the selected repair, filter and follow-up as the current document", async t => {
  const page = await openHome(t);
  await page.locator('[data-filter="pending"]').click();
  await page.locator('[data-row="2"]').click();
  await page.locator("#follow-note").fill("向维修方核对目录外明细");
  await saved(page);
  await page.locator("#sample").click();
  await saved(page);
  await page.locator("#open-history").click();
  const option = page.locator("#history-versions option").filter({ hasText: "填写跟进备注" }).first();
  await option.waitFor({ state: "attached" });
  await page.locator("#history-versions").selectOption(await option.getAttribute("value"));
  await page.locator("#history-restore").click();
  await page.locator("#workspace-history").waitFor({ state: "hidden" });
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.locator("#detail-title").innerText(), "雨刷连杆");
  assert.equal(await page.locator('[data-filter="pending"]').getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#follow-note").inputValue(), "向维修方核对目录外明细");
});

test("An unavailable workspace permits an in-page audit without overwriting the last record", async t => {
  const writes = [];
  const page = await openHome(t, home, undefined, async page => {
    await page.route("**/api/workspaces/**", route => {
      if (route.request().method() !== "GET") writes.push(route.request().method());
      return route.fulfill({ status: 503, json: { error: "数据库暂不可用" } });
    });
  });
  assert.match(await page.locator("#workspace-status").innerText(), /仅留在本页.*数据库暂不可用/);
  await page.locator("#repair-import").click();
  await page.locator('[data-sample="repair"]').click();
  await page.locator('[data-sample="contract"]').click();
  await page.locator("#repair-import-apply").click();
  await page.locator("#follow-note").fill("离线记录");
  assert.equal((await auditCsv(page))[0].处置备注, "离线记录");
  assert.deepEqual(writes, []);
});

test("Failed original uploads, missing downloads and snapshot failures can be retried", async t => {
  const page = await openHome(t);
  const files = "**/api/workspaces/repair/files";
  await page.route(files, route => route.fulfill({ status: 503, json: { error: "原件库暂不可用" } }));
  await page.locator("#repair-import").click();
  await page.locator('[data-sample="contract"]').click();
  const bytes = Buffer.from("配件名称,规格,单位,数量,维修单价\n大灯,A-1,只,1,200");
  await page.locator("#repair-file").setInputFiles({ name: "报价.csv", mimeType: "text/csv", buffer: bytes });
  await page.locator("#import-retry").waitFor();
  assert.match(await page.locator("#import-storage").innerText(), /报价.csv 原件上传失败/);
  await page.locator("#repair-import-apply").click();
  await page.locator("#follow-note").fill("已联系供应商");
  await page.unroute(files);
  await page.locator("#retry-originals").click();
  await saved(page);
  const download = "**/api/workspaces/repair/files/*";
  await page.route(download, route => route.fulfill({ status: 503, json: { error: "检索中断" } }));
  await page.reload();
  await page.locator("#retry-originals").waitFor();
  assert.match(await page.locator("#workspace-status").innerText(), /报价.csv 原件读取失败/);
  assert.equal(await page.locator("#follow-note").inputValue(), "已联系供应商");
  await page.unroute(download);
  await page.locator("#retry-originals").click();
  assert.deepEqual(await originalBytes(page.locator("#originals button").first()), bytes);

  const snapshots = "**/api/workspaces/repair/snapshot";
  await page.route(snapshots, route => route.fulfill({ status: 503, json: { error: "写入中断" } }));
  await page.locator("#follow-note").fill("收到补充材料");
  await page.locator("#retry-save").waitFor();
  assert.match(await page.locator("#workspace-status").innerText(), /未保存/);
  await page.unroute(snapshots);
  await page.locator("#retry-save").click();
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.locator("#follow-note").inputValue(), "收到补充材料");
});

test("A late original upload cannot attach an old file after switching documents", async t => {
  const page = await openHome(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const done = Promise.withResolvers();
  await page.route("**/api/workspaces/repair/files", async route => {
    const response = await route.fetch();
    started.resolve();
    await release.promise;
    await route.fulfill({ response });
    done.resolve();
  });
  await page.locator("#repair-import").click();
  await page.locator("#repair-file").setInputFiles({
    name: "先前报价.csv", mimeType: "text/csv",
    buffer: Buffer.from("配件名称,规格,单位,数量,维修单价\n大灯,A-1,只,1,200"),
  });
  await started.promise;
  await page.locator("#repair-import-dialog [data-close]").click();
  await page.locator("#sample").click();
  await page.locator("#follow-note").fill("当前单据");
  await saved(page);
  release.resolve();
  await done.promise;
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.locator("#follow-note").inputValue(), "当前单据");
  assert.equal(await page.locator("#originals button").count(), 0);
  await page.locator("#repair-import").click();
  assert.equal(await page.locator('[data-slot="repair"] p').innerText(), "尚未选择");
});

test("A refresh during local OCR can resume from the saved photo without uploading it again", {
  skip: !["localhost", "127.0.0.1", "[::1]"].includes(home.hostname),
  timeout: 30_000,
}, async t => {
  const page = await openHome(t);
  const png = await receiptPng(page);
  let uploads = 0;
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/repair/files")) uploads++;
  });
  const ocr = "**/api/repair-ocr";
  const started = Promise.withResolvers();
  let paused;
  await page.route(ocr, route => { paused = route; started.resolve(); });
  await page.locator("#repair-import").click();
  await page.locator('[data-sample="contract"]').click();
  await page.locator("#repair-file").setInputFiles({ name: "待识别.png", mimeType: "image/png", buffer: png });
  await started.promise;
  await saved(page);
  await page.reload();
  await paused.abort().catch(() => {});
  await page.unroute(ocr);
  await page.route(ocr, route => route.fulfill({ status: 503, json: { error: "识别暂不可用" } }));
  const resume = page.getByRole("button", { name: "继续读取原件" });
  await resume.click();
  const firstName = page.locator('[data-draft-row] [data-field="name"]').first();
  await firstName.fill("大灯");
  await saved(page);
  await page.reload();
  await firstName.waitFor();
  assert.equal(await firstName.inputValue(), "大灯");
  assert.ok(await page.locator("#repair-import-apply").isDisabled());
  assert.deepEqual(await originalBytes(page.locator('[data-slot="repair"]').getByText("下载原件")), png);
  assert.equal(uploads, 1);
});

async function importReviewTables(page, repairLines, contractLines) {
  await page.locator("#repair-import").click();
  for (const [slot, name, rows] of [
    ["repair", "报价.csv", ["配件名称,规格,单位,数量,维修单价", ...repairLines]],
    ["contract", "协议.csv", ["配件名称,规格,单位,合同单价", ...contractLines]],
  ]) {
    await page.locator("#" + slot + "-file").setInputFiles({
      name, mimeType: "text/csv", buffer: Buffer.from(rows.join("\r\n")),
    });
  }
  await supplement(page);
  await page.locator("#repair-import-apply").click();
  await page.locator("#repair-import-dialog").waitFor({ state: "hidden" });
}

test("SS02 procurement search intersects status and physical source rows; report covers the full order", async t => {
  const page = await openHome(t, home, { width: 375, height: 812 });
  await importReviewTables(page, [
    "", "发电机,AX-12,台,1.5,164.99", "滤芯,DF-20,只,1,700", "滤筒,B-4,只,2,55", "雨刷,W-2,套,1,8",
  ], ["滤筒,B-4,只,66", "滤芯,DF-10,只,95", "发电机,AX-12,台,149.44"]);
  const search = page.getByLabel("定位明细");
  const note = "请核对税费口径\n按原报价回复 <维修方>";
  await page.locator("#follow-note").fill(note);
  await page.locator("#follow-status").selectOption("已核实");
  await search.fill("报价.csv 第 ３ 行");
  assert.deepEqual(await page.locator("#items strong").allTextContents(), ["发电机"]);
  await search.fill("ax-12");
  assert.equal(await page.locator("#result-count").textContent(), "1 / 4 行");
  await page.locator('[data-filter="pending"]').click();
  assert.ok(await page.locator("#empty").isVisible());
  assert.equal(await page.locator("#excess").innerText(), "¥23.33");
  await page.locator("#clear-query").click();
  assert.deepEqual(await page.locator("#items strong").allTextContents(), ["滤芯", "雨刷"]);
  await search.fill("协议.csv 第3行");
  assert.equal(await page.locator("#detail-title").innerText(), "滤芯");
  assert.match(await page.locator("#contract-row").innerText(), /DF-10/);
  await page.locator("#follow-note").fill("请补 DF-20 对应合同页");
  await search.fill("雨刷");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await search.inputValue(), "雨刷");
  assert.equal(await page.locator("#detail-title").innerText(), "雨刷");
  await page.getByRole("button", { name: "预览异常核对单" }).click();
  const report = page.locator("#review-sheet");
  const groups = report.locator(".review-group");
  assert.equal(await report.locator("#review-amount").innerText(), "¥23.33");
  assert.equal(await groups.count(), 2);
  assert.deepEqual(await groups.first().locator("h3").allTextContents(), ["发电机"]);
  assert.deepEqual(await groups.last().locator("h3").allTextContents(), ["滤芯", "雨刷"]);
  const over = groups.first().locator(".review-line");
  assert.match(await over.innerText(), /164\.99.*149\.44.*1\.5.*23\.33/);
  assert.match(await over.innerText(), /报价.csv 第3行/);
  assert.match(await over.innerText(), /协议.csv 第4行/);
  assert.match(await over.innerText(), /已核实/);
  assert.equal(await over.locator("dd").last().textContent(), note);
  assert.match(await groups.last().innerText(), /规格或单位不同/);
  assert.match(await groups.last().innerText(), /候选合同原行[\s\S]+协议.csv 第3行/);
  assert.match(await groups.last().innerText(), /请补 DF-20 对应合同页/);
  assert.match(await groups.last().innerText(), /合同中找不到该配件名称或明确别名/);
  assert.match(await report.locator(".amount-basis").innerText(), /四舍五入到分.*人工待核行不计入/);
  await checkMobile(page);

  // Exercise the UI action separately from Chromium's PDF compositor.
  await page.evaluate(() => { window.print = () => { window.printInvoked = true; }; });
  await page.locator("#print-review").click();
  assert.ok(await page.evaluate(() => window.printInvoked));
  await page.emulateMedia({ media: "print" });
  assert.ok(await report.isVisible() && await page.locator("main").isHidden());
  assert.ok(await page.locator("#print-review").isHidden());
  const pdf = await page.pdf({ preferCSSPageSize: true });
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  await page.emulateMedia({ media: "screen" });
  await page.keyboard.press("Escape");
  assert.ok(await report.isHidden());
  assert.equal(await search.inputValue(), "雨刷");
  assert.equal((await auditCsv(page)).length, 4);
});

test("SS02 procurement sheet handles zero exceptions and pending-only orders", async t => {
  const page = await openHome(t);
  for (const [spec, expected] of [["A1", 0], ["B2", 1]]) {
    await importReviewTables(page, [`滤芯,${spec},只,1,15`], ["滤芯,A1,只,15"]);
    await page.locator("#open-review").click();
    assert.equal(await page.locator("#review-amount").innerText(), "¥0.00");
    assert.equal(await page.locator(".review-line").count(), expected);
    if (expected) {
      assert.match(await page.locator(".review-group h2").innerText(), /人工待核/);
      assert.equal(await page.locator(".review-empty").count(), 0);
    } else {
      assert.match(await page.locator(".review-empty").innerText(), /本单无异常/);
      assert.match(await page.locator("#review-counts").innerText(), /人工待核 0 项/);
    }
    await page.locator("#close-review").click();
  }
});

test("SS02 procurement print layout paginates a long statement through its final source row", async t => {
  const page = await openHome(t);
  const parts = Array.from({ length: 32 }, (_, i) => "核对件" + (i + 1));
  await importReviewTables(page, parts.map(name => name + ",X,套,3,11.11"),
    parts.map(name => name + ",X,套,10.00"));
  await page.locator("#open-review").click();
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator("#review-amount").innerText(), "¥106.56");
  const lines = page.locator(".review-line");
  assert.equal(await lines.count(), 32);
  assert.match(await lines.last().innerText(), /报价.csv 第33行/);
  const pdf = await page.pdf({ preferCSSPageSize: true });
  const pages = pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || [];
  assert.ok(pages.length > 1, "All 32 lines must flow onto successive PDF pages");
});

test("supplier requote preserves original variance, reopens from the workspace, prints, exports and clears", async t => {
  const page = await openHome(t);
  const input = page.locator("#requote-price");
  const submit = page.getByRole("button", {name:"登记复报价"});
  await input.fill("490.001");
  await submit.click();
  assert.equal(await input.evaluate(el => el.checkValidity()), false);
  assert.ok(await page.locator("#latest-total").isHidden());
  await input.fill("490");
  await submit.click();
  assert.match(await page.locator("#latest-total").innerText(), /已复报 1 行.*¥20.00/);
  assert.equal(await page.locator("#excess").innerText(), "¥80.00");
  await saved(page);
  await page.reload();
  await page.locator("#latest-total").filter({hasText:"¥20.00"}).waitFor();
  assert.equal(await input.inputValue(), "490");
  await page.locator("#open-review").click();
  assert.match(await page.locator("#review-latest").innerText(), /¥20.00/);
  assert.match(await page.locator("#review-lines").innerText(), /维修方复报单价.*¥490.00/s);
  await page.locator("#close-review").click();
  const [battery, pending] = await auditCsv(page);
  assert.deepEqual([battery.维修方复报单价,battery.复报后本行超价,battery.已匹配超价差额,pending.维修方复报单价], ["490","20","80",""]);
  await input.fill("0");
  await submit.click();
  assert.match(await page.locator("#requote-result").innerText(), /¥0.00/);
  await page.locator("#clear-requote").click();
  assert.ok(await page.locator("#latest-total").isHidden());
  assert.equal(await input.inputValue(), "");
});

test("ledger totals open the matching uploaded lines and preserve the supplier requote", async t => {
  const page = await openHome(t);
  await importReviewTables(page, ["启动马达,M18,台,3,620","机油滤芯,K2,只,2,48","支架,B1,只,1,65"],
    ["启动马达,M18,台,560","机油滤芯,K2,只,50"]);
  await page.getByLabel("定位明细").fill("支架");
  await page.click('[data-summary-filter="over"]');
  assert.equal(await page.locator("#items .item").count(),1);
  assert.equal(await page.locator("#detail-title").innerText(),"启动马达");
  assert.equal(await page.locator("#excess").innerText(),"¥180.00");
  await page.fill("#requote-price","580");
  await page.getByRole("button",{name:"登记复报价"}).click();
  await page.click('[data-summary-filter="ok"]');
  assert.equal(await page.locator("#detail-title").innerText(),"机油滤芯");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.locator('[data-filter="ok"]').getAttribute("aria-pressed"),"true");
  await page.click('[data-summary-filter="pending"]');
  assert.equal(await page.locator("#detail-title").innerText(),"支架");
  const [motor] = await auditCsv(page);
  assert.deepEqual([motor.已匹配超价差额,motor.维修方复报单价,motor.复报后本行超价],["180","580","60"]);
});

test("vehicle history pairs dates and originals, isolates vehicles and preserves the current quote", async t => {
  const page = await openHome(t, home, { width: 375, height: 812 });
  const open = page.getByRole("button", { name: "查看本车维修记录" });
  await open.click();
  assert.match(await page.locator("#vehicle-records").innerText(), /同配件同规格[\s\S]*470\.00/);
  await checkMobile(page);
  await page.getByRole("button", { name: "下载这张维修原单" }).waitFor();
  await page.locator("#vehicle-close").click();

  async function apply(code, date, quote) {
    const filename = code + "-" + date + ".csv";
    const bytes = Buffer.from("配件名称,规格,单位,数量,维修单价\r\n泵组件,WA-10,台,3," + quote);
    await page.locator("#repair-import").click();
    await page.locator("#repair-file").setInputFiles({ name: filename, mimeType: "text/csv", buffer: bytes });
    await page.locator("#contract-file").setInputFiles({ name: "价目.csv", mimeType: "text/csv",
      buffer: Buffer.from("配件名称,规格,单位,合同单价\r\n泵组件,WA-10,台,560") });
    await page.locator("#vehicle-code").fill(code);
    assert.ok(await page.locator("#repair-import-apply").isDisabled());
    await page.locator("#vehicle-date").fill(date);
    await supplement(page);
    await page.locator("#repair-import-apply").click();
    await page.locator("#repair-import-dialog").waitFor({ state: "hidden" });
    await saved(page);
    return bytes;
  }
  const previous = await apply("服务车09", "2026-10-11", 530);
  await apply("服务车19", "2026-10-15", 711);
  await apply("服务车09", "2026-11-24", 620);
  assert.equal(await page.locator("#line-excess").innerText(), "¥180.00");
  await page.reload();
  await open.click();
  await page.locator("#vehicle-message").filter({ hasText: "共 1 张" }).waitFor();
  const record = page.locator("#vehicle-records article");
  assert.match(await record.innerText(), /2026-10-11[\s\S]*530\.00/);
  assert.equal(await record.count(), 1);
  assert.deepEqual(await originalBytes(record.locator("button")), previous);
  await page.locator("#vehicle-close").click();
  assert.equal(await page.locator("#line-excess").innerText(), "¥180.00");
});

async function loadEvidence(page, letter = "A") {
  await page.click("#repair-import");
  for (const [side, doc] of [["repair","报价"],["contract","价目"]]) {
    await page.locator("#"+side+"-file").setInputFiles("samples/模拟"+letter+"-"+doc+".csv");
  }
  await page.click("#repair-import-apply");
  await page.locator("#repair-import-dialog").waitFor({state:"hidden"});
  await saved(page);
}

test("SS02 independent reviewer recomputes the CSV, follows contract versions and reopens a verified quote", async t => {
  const page = await openHome(t,home,{width:360,height:800});
  await loadEvidence(page);
  const price = page.locator("#requote-price");
  const source = page.locator("#requote-source");
  const submit = page.locator("#requote-form [type=submit]");
  await price.fill("510");
  await source.fill("函 1");
  await submit.click();
  await price.fill("490");
  assert.equal(await source.inputValue(),"");
  await source.fill("复函-02 第 3 行");
  await submit.click();
  await submit.click();
  await page.locator("#follow-note").fill("=2+2");
  await page.locator("#follow-status").selectOption("已核实");
  assert.ok(await price.isDisabled());
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.match(await page.innerText("#queue-total"),/未核实超价 0 行.*¥0.00.*10 项/);
  assert.match(await page.innerText("#latest-total"),/¥20.00.*减少 ¥60.00.*不代表/);
  assert.equal(await page.locator("#requote-log li").count(),2);
  await page.keyboard.press("Alt+j");
  const handoff = (await originalBytes(page.locator("yl-handoff #save"))).toString("utf8");
  assert.doesNotMatch(handoff,/蓄电池/);
  assert.match(handoff,/10 项存疑/);
  assert.match(handoff,/有效期交叠.*模拟A-价目.csv 第5行.*模拟A-价目.csv 第6行/);
  await page.locator("yl-handoff #close").click();
  const data = await auditCsv(page);
  assert.equal(data.length,12);
  const r = data[0];
  assert.deepEqual([r.原单价差,r.已匹配超价差额,r.最新差额,r.差额变化_最新减首次,r.未核实超价差额],["40","80","20","-60",""]);
  assert.equal(r.处置备注,"'=2+2");
  assert.equal(r.复报出处,"复函-02 第 3 行");
  assert.match(r.复报记录,/函 1.*复函-02/);
  assert.match(r.匹配合同来源,/第2行/);
  assert.equal(r.合同编号,"A-26");
  assert.match(r.合同原件标识,/^[a-f0-9]{64}$/);
  assert.match(data[10].合同候选与排除依据,/第12行.*已过期.*A-25/);
  assert.equal(data[10].匹配合同来源,"模拟A-价目.csv 第13行");
  for (const row of data) {
    if (row.匹配合同来源) {
      assert.equal(row.合同税口径,row.报价税口径);
      const [lo,hi] = row.合同有效期.split(" 至 ");
      assert.ok(lo<=row.核价基准日 && row.核价基准日<=hi);
      for (const [raw,excess] of [[row.维修单价,row.已匹配超价差额],[row.最新核对单价,row.最新差额]]) {
        assert.equal(Math.max(0,Number(raw)-Number(row.匹配合同单价))*Number(row.数量),Number(excess));
      }
    } else assert.deepEqual([row.已匹配超价差额,row.最新差额,row.复报后本行超价,row.未核实超价差额],["","","",""]);
  }
  await page.fill("#line-query","A-25 第12行");
  assert.equal(await page.innerText("#detail-title"),"机油滤芯");
  assert.match(await page.innerText("#contract-row"),/本次匹配[\s\S]*A-26[\s\S]*已过期[\s\S]*A-25/);
  await page.click("#open-review");
  assert.match(await page.innerText("#review-lines"),/复函-02 第 3 行/);
  await checkMobile(page);
  await page.locator(".review-jump").first().click();
  assert.equal(await page.innerText("#detail-title"),"车辆启动蓄电池");
  await page.locator("#follow-status").selectOption("待处置");
  await page.click("#clear-requote");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  const [restored] = await auditCsv(page);
  assert.equal(restored.最新差额,"80");
  assert.equal(restored.未核实超价差额,"80");
  assert.match(restored.复报记录,/撤销登记/);
  await checkMobile(page);
});

test("missing basis stays pending, survives draft correction and never carries into a different upload",async t=>{
  const page = await openHome(t,home,{width:375,height:812});
  const contract = {name:"旧价目.csv",mimeType:"text/csv",buffer:Buffer.from("配件名称,规格,单位,合同单价\n灯,L23,套,12")};
  await page.click("#repair-import");
  await page.locator("#repair-file").setInputFiles({name:"旧报价.csv",mimeType:"text/csv",
    buffer:Buffer.from("配件名称,规格,单位,数量,维修单价\n灯,L23,套,2,17")});
  await page.locator("#contract-file").setInputFiles(contract);
  await page.click("#repair-import-apply");
  assert.equal(await page.innerText("#excess"),"¥0.00");
  assert.match(await page.innerText("#finding"),/合同有效期/);
  await page.click("#repair-import");
  await supplement(page);
  await saved(page);
  await page.reload();
  await page.locator("#repair-import-dialog[open]").waitFor();
  assert.equal(await page.locator("[data-basis=tax]").inputValue(),"含税");
  await checkMobile(page);
  await page.click("#repair-import-apply");
  assert.equal(await page.innerText("#excess"),"¥10.00");
  const [item] = await auditCsv(page);
  assert.match(item.合同补列,/人工补列/);
  assert.match(item.报价补列,/人工补列/);
  await page.click("#repair-import");
  await page.locator("#contract-file").setInputFiles({...contract,name:"新价目.csv"});
  await page.locator(".basis-fields").waitFor();
  assert.equal(await page.locator("[data-basis=tax]").inputValue(),"");
  assert.equal(await page.locator("[data-basis=asOf]").inputValue(),"");
});

test("Windows loopback uses the bundled OCR after Vision 503 and retains the numeric evidence through correction", {
  skip: process.platform !== "win32" || home.hostname !== "127.0.0.1",
}, async t => {
  const page = await openHome(t,home,{width:375,height:812});
  const photo = await receiptPng(page,"5200.00");
  const assets = new Set();
  const native = [];
  const external = [];
  page.context().on("response",response=>{
    const url = new URL(response.url());
    if (url.pathname === "/api/repair-ocr") native.push(response.status());
    if (url.pathname.startsWith("/vision-ocr/") && response.ok()) assets.add(url.pathname);
    if (/^https?:/.test(url.protocol) && url.origin !== home.origin) external.push(url.origin);
  });
  await page.click("#repair-import");
  await page.locator("#contract-file").setInputFiles({name:"模拟合同.csv",mimeType:"text/csv",
    buffer: Buffer.from("配件名称,规格,单位,合同单价\n启动电池,BAT-24,块,480")});
  const start = performance.now();
  await page.locator("#repair-file").setInputFiles({name:"模拟复印件.png",mimeType:"image/png",buffer:photo});
  const row = page.locator("[data-draft-row]").first();
  await row.waitFor({timeout:90000});
  t.diagnostic("Loopback PNG selection to first editable browser OCR row, including native attempt and local assets: " +
    (performance.now() - start).toFixed(1) + " ms");
  assert.deepEqual(native,[503]);
  assert.ok(assets.has("/vision-ocr/worker.min.js") && assets.has("/vision-ocr/chi_sim.traineddata.gz"));
  assert.match(await page.innerText('[data-slot="repair"] p'),/浏览器 OCR/);
  const field = key => row.locator('[data-field="'+key+'"]');
  assert.equal(Number(await field("price").inputValue()),5200);
  await field("price").focus();
  const box=page.locator("[data-bbox]");
  assert.ok(await box.isVisible());
  assert.ok(await box.evaluate(b=>parseFloat(b.style.left)>60));
  await supplement(page);
  for (const [key,value] of Object.entries({name:"启动电池",spec:"BAT-24",unit:"块",qty:"2"})) await field(key).fill(value);
  await page.check("#repair-reviewed");
  await page.click("#repair-import-apply");
  await page.click('[data-row="0"]');
  assert.match(await page.innerText("#finding"),/小数点/);
  assert.equal(await page.innerText("#excess"),"¥0.00");
  await page.click("#repair-import");
  await field("price").fill("520");
  await field("amount").fill("1040");
  assert.ok(await page.locator("#repair-import-apply").isDisabled());
  await page.check("#repair-reviewed");
  await page.click("#repair-import-apply");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  const [item] = await auditCsv(page);
  assert.match(item.维修单来源,/人工校订.*浏览器 OCR/);
  assert.match(item.识别原值与词分,/单价 5200.*分/);
  assert.ok(JSON.parse(item.照片单价框_左上归一化).x > 0.6);
  assert.deepEqual([item.维修单价,item.原单行金额,item.已匹配超价差额],["520","1040","80"]);
  assert.match(await page.innerText("#repair-row"),/原读值.*5200/);
  assert.deepEqual(await originalBytes(page.locator("#originals button").first()), photo);
  await checkMobile(page);
  assert.deepEqual(external,[]);
});

test("failed OCR assets still allow independent manual transcription with no invented word score",async t=>{
  const page = await openHome(t,staticHome,{width:375,height:812});
  await page.route("**/vision-ocr/worker.min.js",route=>route.abort());
  await page.click("#repair-import");
  await page.click('[data-sample="contract"]');
  await page.locator("#repair-file").setInputFiles({name:"手录.png",mimeType:"image/png",buffer:await receiptPng(page)});
  await page.locator("[data-draft-row]").first().waitFor();
  await supplement(page);
  for (const [key,value] of Object.entries({name:"车辆启动蓄电池",spec:"12V 60Ah",unit:"块",qty:"2",price:"520"})) {
    await page.locator('[data-field="'+key+'"]').fill(value);
  }
  await page.check("#repair-reviewed");
  await page.click("#repair-import-apply");
  const [r] = await auditCsv(page);
  assert.match(r.维修单来源,/手工录入/);
  assert.equal(r.识别原值与词分,"");
  assert.equal(r.照片单价框_左上归一化,"");
  assert.equal(r.已匹配超价差额,"80");
  assert.ok(await page.locator("#photo-mark").isHidden());
});

test("re-applying the restored draft keeps quote evidence, a same-name replacement cannot inherit it",async t=>{
  const page=await openHome(t,home,{width:375,height:812});
  await loadEvidence(page);
  await page.fill("#requote-price","490");
  await page.fill("#requote-source","模拟回函 R-02");
  await page.click("#requote-form [type=submit]");
  await page.fill("#follow-note","保留原登记");
  await saved(page);
  await page.reload();
  await page.click("#repair-import");
  assert.match(await page.innerText("[data-carry]"),/沿用 1 行/);
  await checkMobile(page);
  await page.click("#repair-import-apply");
  assert.equal(await page.inputValue("#requote-price"),"490");
  assert.equal(await page.inputValue("#follow-note"),"保留原登记");
  await page.click("#repair-import");
  await page.locator("#repair-file").setInputFiles({name:"模拟A-报价.csv",mimeType:"text/csv",
    buffer:Buffer.from("配件名称,规格,单位,数量,维修单价,核价基准日,税口径,行金额\n车辆启动蓄电池,12V 60Ah,块,2,520,2026-11-24,含税,1040")});
  await page.locator("[data-carry]").filter({hasText:"另有 1 行"}).waitFor();
  await page.click("#repair-import-apply");
  assert.equal(await page.inputValue("#requote-price"),"");
  assert.equal(await page.inputValue("#follow-note"),"");
  assert.equal((await auditCsv(page))[0].复报记录,"");
  await saved(page);
  await page.click("#open-history");
  await page.locator(".version-search").fill("登记维修方复报价");
  await page.locator("#history-versions option").filter({hasText:"登记维修方复报价"}).first().waitFor({state:"attached"});
  await page.click("#history-restore");
  await page.locator("#workspace-history").waitFor({state:"hidden"});
  assert.equal(await page.inputValue("#requote-source"),"模拟回函 R-02");
  assert.equal((await auditCsv(page)).length,12);
});

test("SS02 local response files can be previewed and retried without overwriting pending lines or internal notes",async t=>{
  const page=await openHome(t,home,{width:360,height:800});
  await loadEvidence(page);
  await page.fill("#follow-note","模拟内部备注");
  await page.click("#open-replies");
  const download = await originalBytes(page.locator("#download-request"));
  const {data:[header,...rows]}=Papa.parse(download.toString("utf8"));
  assert.equal(rows.length,11);
  assert.doesNotMatch(download.toString("utf8"),/模拟内部备注|合同单价|模拟A-|报价\.csv|A-26/);
  await saved(page);
  await page.reload();
  await page.click("#open-replies");
  const input = page.locator("#reply-file");
  const upload = buffer=>input.setInputFiles({name:"合成回函.csv",mimeType:"text/csv",buffer});
  await upload(Buffer.from("错误,回函\n1,2"));
  await page.locator("#reply-message").filter({hasText:"表头"}).waitFor();
  assert.ok(await page.locator("#reply-apply").isHidden());
  rows[0][8]="490";
  rows[0][10]="R-02";
  rows[1][9]="补齐 AF-20 说明";
  rows[2][8]="88";
  const reply=Buffer.from("\uFEFF"+Papa.unparse([header,rows[2],rows[0],rows[1],rows[3]]));
  await upload(reply);
  await page.locator("#reply-message").filter({hasText:"可登记 2 行，需修正 1 行，空白 1 行"}).waitFor();
  assert.match(await page.innerText("#reply-preview"),/差额 ¥20.00/);
  assert.ok(await page.locator("#reply-dialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.ok(await page.locator(".reply-body").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const files = "**/api/workspaces/repair/files";
  await page.route(files,route=>route.fulfill({status:503,json:{error:"模拟回函原件保存失败"}}));
  await page.click("#reply-apply");
  await page.locator("#reply-message").filter({hasText:"未登记"}).waitFor();
  assert.ok(await page.locator("#latest-total").isHidden());
  await page.unroute(files);
  await page.click("#reply-apply");
  await page.locator("#reply-message").filter({hasText:"已登记 2 行"}).waitFor();
  await page.click("#close-replies");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.inputValue("#follow-note"),"模拟内部备注");
  assert.match(await page.inputValue("#requote-source"),/合成回函.csv 第3行.*R-02/);
  await page.click("#quote-trace .trace-response");
  assert.ok(await page.locator("#response-evidence .active-reply button").evaluate(e=>document.activeElement===e));
  assert.deepEqual(await originalBytes(page.locator("#response-evidence button")),reply);
  const [battery,filter,seal]=await auditCsv(page);
  assert.equal(battery.最新差额,"20");
  assert.equal(filter.回函原件标识,battery.回函原件标识);
  assert.match(filter.回函与补证,/第4行.*AF-20/);
  assert.equal(filter.已匹配超价差额,"");
  assert.equal(seal.回函与补证,"");
  await page.click("#open-replies");
  await upload(reply);
  await page.locator("#reply-message").filter({hasText:"可登记 0 行"}).waitFor();
  assert.ok(await page.locator("#reply-apply").isDisabled());
  await page.click("#close-replies");
  assert.equal(await page.locator("#requote-log li").count(),1);
  await checkMobile(page);
});

test("SS02 print and original links follow a change to just one of the overlapping contract dates", async t => {
  const page = await openHome(t,home,{width:320,height:740});
  await loadEvidence(page);
  await page.click("#open-review");
  assert.equal(await page.locator(".review-line").count(),11);
  await page.check("#review-all");
  assert.equal(await page.locator(".review-line").count(),12);
  assert.match(await page.innerText("#review-refs"),/报价原件 [a-f0-9]{12}.*合同原件 [a-f0-9]{12}/);
  assert.match(await page.innerText("#review-counts"),/可比 2 行.*人工待核 10 项/);
  await checkMobile(page);
  const pump = page.locator(".review-line").filter({hasText:"水泵"});
  assert.match(await pump.innerText(),/交叠[\s\S]*第5行[\s\S]*第6行/);
  await pump.locator(".review-jump").click();
  await page.click("#show-contract");
  assert.equal(await page.locator("#catalog-rows .highlight").count(),2);
  await page.click("#catalog-close");
  await page.click("#repair-import");
  const current = readFileSync("samples/模拟A-价目.csv","utf8");
  const next = current.replace("B-26,2026-11-01","B-26,2026-12-01");
  assert.notEqual(current,next);
  await page.locator("#contract-file").setInputFiles({
    name:"模拟A-改生效日.csv",mimeType:"text/csv",buffer:Buffer.from(next)
  });
  await page.click("#repair-import-apply");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.innerText("#excess"),"¥105.00");
  const rows = await auditCsv(page);
  assert.equal(rows[3].已匹配超价差额,"25");
  assert.equal(rows[3].匹配合同来源,"模拟A-改生效日.csv 第5行");
  assert.match(rows[3].合同候选与排除依据,/第6行.*尚未生效/);
  await page.click("#open-review");
  assert.match(await page.innerText("#review-counts"),/可比 3 行.*人工待核 9 项/);
  await pump.locator(".review-jump").click();
  await page.click("#show-contract");
  const active = page.locator("#catalog-rows .highlight");
  assert.equal(await active.count(),1);
  assert.match(await active.innerText(),/A-26.*第5行/);
  await checkMobile(page);
});

test("XLSX keeps actual price cells, both date systems, formulas and exact numeric tokens apart", async t => {
  const page = await openHome(t,home,{width:360,height:800});
  async function select(epoch,corrected=false) {
    const data=xlsxPair(epoch,corrected);
    await page.click("#repair-import");
    for (const [i,side] of ["repair","contract"].entries()) {
      await page.locator("#"+side+"-file").setInputFiles({name:(i?"价目":"维修")+".xlsx",
        mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:data[i]});
    }
    if (!corrected) await page.locator('[data-slot="repair"]').filter({hasText:"2 行含核价公式"}).waitFor();
    await page.click("#repair-import-apply");
    await saved(page);
    return auditCsv(page);
  }
  for (const epoch of ["0","1","true"]) {
    const rows = await select(epoch);
    assert.equal(rows[0].核价基准日,"2026-12-01");
    assert.equal(rows[0].合同编号,"当期");
    assert.equal(rows[0].维修单来源,"维修.xlsx「送修清单」 第3行 · 单价 E3");
    assert.equal(rows[0].匹配合同来源,"价目.xlsx「价目 12月」 第4行 · 单价 D4");
    assert.equal(rows[0].报价公式待核,"");
    assert.deepEqual(rows.map(r=>r.已匹配超价差额),["80","","","",""]);
    assert.equal(await page.innerText("#excess"),"¥80.00");
    assert.match(rows[1].依据,/E4.*维修单价.*公式/);
    assert.match(rows[2].合同候选与排除依据,/D6.*公式待核.*D6/);
    assert.match(rows[3].依据,/维修单价无效/);
    assert.match(rows[4].依据,/E7.*公式/);
  }
  await page.reload();
  await page.click('[data-row="2"]');
  assert.match(await page.innerText("#contract-row"),/公式待核[\s\S]*D6/);
  await checkMobile(page);
  const rows = await select("true",true);
  assert.equal(await page.innerText("#excess"),"¥81.00");
  assert.deepEqual(rows.map(r=>r.已匹配超价差额),["80","0","0","1","0"]);
});

test("an internal reviewer can distinguish currencies and contract versions without re-labelling foreign prices", async t => {
  const page=await openHome(t,home,{width:360,height:800});
  await page.click("#repair-import");
  const input=(side,csv)=>page.locator("#"+side+"-file").setInputFiles({
    name:side+".csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
  await input("repair",[
    "配件名称,规格,单位,数量,维修单价,核价基准日,税口径,币种,合同编号,合同版本",
    "电瓶,F1,块,2,520,2026-11-24,含税,CNY,HT1,第二版",
    "传感器,S1,个,1,120,2026-11-24,含税,USD,HT1,第二版",
    "前灯,R2,套,1,100,2026-11-24,含税,CNY,HT1,第一版",
    "离合器,Q1,套,1,200,2026-11-24,含税,CNY,HT1,第二版"
  ].join("\n"));
  await input("contract",[
    "配件名称,规格,单位,合同单价,生效日期,有效期至,税口径,币种,合同编号,合同版本",
    "电瓶,F1,块,480,2026-01-01,2026-12-31,含税,人民币,HT1,第二版",
    "传感器,S1,个,90,2026-01-01,2026-12-31,含税,CNY,HT1,第二版",
    "前灯,R2,套,70,2026-01-01,2026-12-31,含税,CNY,HT1,第二版",
    "离合器,Q1,套,50,2026-01-01,2026-12-31,含税,USD,HT1,第二版"
  ].join("\n"));
  await page.click("#repair-import-apply");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.innerText("#excess"),"¥80.00");
  const rows=await auditCsv(page);
  assert.equal(rows[0].合同版本,"第二版");
  assert.equal(rows[0].合同编号,"HT1");
  assert.equal(rows[1].报价币种,"USD");
  assert.equal(rows[2].报价引用合同版本,"第一版");
  assert.match(rows[3].合同候选与排除依据,/50\.00 USD/);
  await page.click('[data-row="1"]');
  assert.equal(await page.innerText("#quoted-price"),"120.00 USD");
  await page.click("#open-review");
  const text = await page.innerText("#review-lines");
  assert.match(text,/引用版本 第一版/);
  assert.match(text,/版本 第二版/);
  assert.doesNotMatch(text,/¥120\.00|¥50\.00/);
  await checkMobile(page);
});

test("SS02 internal evidence ZIP blocks incomplete downloads, retries and reopens all rows offline", async t => {
  const page = await openHome(t,home,{width:360,height:812});
  const downloads = [];
  page.on("download",file=>downloads.push(file.suggestedFilename()));
  const pack = page.locator("#download-pack");
  const panel = page.locator("#pack-panel summary");
  const status = page.locator("#pack-status");
  await page.click("#open-review");
  await panel.click();
  await pack.click();
  await status.filter({hasText:"缺少存档原件"}).waitFor();
  assert.equal(downloads.length,0);
  await page.click("#close-review");
  await loadEvidence(page);
  const note = "模拟内部意见 <em>核实</em> & 保留";
  await page.fill("#follow-note",note);
  await page.fill("#requote-price","490");
  await page.fill("#requote-source","手工 R-02");
  await page.click("#requote-form [type=submit]");
  await saved(page);
  await page.reload();
  await page.click("#open-review");
  await panel.click();
  await page.locator("#pack-plan").filter({hasText:"手填或未附原件"}).waitFor();
  await checkMobile(page);
  const path="**/api/workspaces/repair/files/*";
  await page.route(path,route=>route.fulfill({status:503,body:"模拟不可读"}));
  await pack.click();
  await status.filter({hasText:"原件读取失败"}).waitFor();
  assert.equal(downloads.length,0);
  await page.unroute(path);
  await page.route(path,async route=>{
    const response=await route.fetch();
    const bytes=Buffer.from(await response.body());
    bytes[0]^=1;
    await route.fulfill({response,body:bytes});
  });
  await pack.click();
  await status.filter({hasText:"存档标识不符"}).waitFor();
  assert.equal(downloads.length,0);
  await page.unroute(path);
  const bytes=await originalBytes(pack);
  assert.equal(downloads.length,1);
  assert.ok(downloads[0].endsWith(".zip"));
  assert.equal(await page.locator(".review-line").count(),11);
  const entries=unzipSync(bytes);
  assert.equal(Object.keys(entries).length,7);
  assert.deepEqual(Buffer.from(entries["原件/01-维修单.csv"]),readFileSync("samples/模拟A-报价.csv"));
  assert.deepEqual(Buffer.from(entries["原件/02-合同.csv"]),readFileSync("samples/模拟A-价目.csv"));
  await page.click("#close-review");
  assert.deepEqual(Buffer.from(entries["核价明细.csv"]),await originalBytes(page.locator("#export-audit")));
  const offline=await page.context().newPage();
  const requests=[];
  offline.on("request",r=>requests.push(r.url()));
  await offline.route("**/*",r=>r.abort());
  await offline.setContent(strFromU8(entries["全单复核表.html"]));
  assert.equal(await offline.locator("script,button,input,em").count(),0);
  assert.equal(await offline.locator(".review-line").count(),12);
  assert.ok((await offline.innerText("#review-lines")).includes(note));
  assert.match(await offline.innerText("#review-latest"),/¥20.00/);
  assert.ok(await offline.locator(".review-line").last().isVisible());
  await checkMobile(offline);
  assert.deepEqual(requests,[]);
});

test("SS02 in-app exercise uses the true import pipeline and only the edited contract condition changes", async t => {
  const page=await openHome(t,home,{width:320,height:760});
  await page.click("#repair-import");
  await page.click("#exercise-panel summary");
  const start=page.locator("#exercise-start");
  const apply=page.locator("#repair-import-apply");
  await start.fill("");
  await page.click("#load-exercise");
  assert.ok(await apply.isDisabled());
  await start.fill("2026-11-01");
  await page.click("#load-exercise");
  await page.locator('[data-slot="contract"]').filter({hasText:"12 行"}).waitFor();
  await checkMobile(page);
  await apply.click();
  await saved(page);
  assert.equal(await page.innerText("#excess"),"¥80.00");
  const first=await auditCsv(page);
  assert.match(first[3].依据,/交叠/);
  const price=page.locator("#requote-price");
  for(const value of ["49e1","490.000","-490","490元"]){
    await price.fill(value);
    await page.click("#requote-form [type=submit]");
    assert.ok(await price.evaluate(el=>!el.validity.valid));
    assert.ok(await page.locator("#latest-total").isHidden());
  }
  await price.fill("490.00");
  await page.fill("#requote-source","合成回函 R-02");
  await page.click("#requote-form [type=submit]");
  assert.match(await page.innerText("#requote-result"),/¥20.00.*未附回函原件/);
  await saved(page);
  await page.reload();
  await page.click("#open-review");
  assert.match(await page.innerText("#review-lines"),/合成回函 R-02.*未附回函原件/);
  await page.click("#pack-panel summary");
  const zip=unzipSync(await originalBytes(page.locator("#download-pack")));
  const csv=bytes=>Papa.parse(strFromU8(bytes),{skipEmptyLines:true}).data;
  for (const [key,source] of [["01-维修单","报价"],["02-合同","价目"]])
    assert.deepEqual(csv(zip["原件/"+key+".csv"]),csv(readFileSync("samples/模拟A-"+source+".csv")));
  await page.click("#close-review");
  await page.click("#repair-import");
  if(!await start.isVisible()) await page.click("#exercise-panel summary");
  await start.fill("2026-12-01");
  await page.click("#load-exercise");
  await page.locator('[data-slot="contract"]').filter({hasText:"水泵生效2026-12-01.csv"}).waitFor();
  await page.locator("[data-carry]").filter({hasText:"不沿用"}).waitFor();
  await apply.click();
  await saved(page);
  assert.equal(await page.innerText("#excess"),"¥105.00");
  const second=await auditCsv(page);
  assert.equal(first[0].维修原件标识,second[0].维修原件标识);
  assert.notEqual(first[0].合同原件标识,second[0].合同原件标识);
  assert.equal(second[0].维修方复报单价,"");
  assert.equal(second[3].匹配合同单价,"355");
  assert.equal(second[3].已匹配超价差额,"25");
  assert.match(second[3].合同候选与排除依据,/第6行.*尚未生效/);
  await page.click("#open-review");
  await page.click("#pack-panel summary");
  const revised=unzipSync(await originalBytes(page.locator("#download-pack")));
  const expected=csv(zip["原件/02-合同.csv"]);
  expected[5][6]="2026-12-01";
  assert.deepEqual(csv(revised["原件/02-合同.csv"]),expected);
});

test("SS02 restoring an old version cannot reactivate an already used reply code or mix confirmed and pending amounts", async t => {
  const page=await openHome(t);
  await loadEvidence(page);
  const file = page.locator("#reply-file");
  const request = async()=>{
    const bytes=await originalBytes(page.locator("#download-request"));
    await saved(page);
    const [header,first]=Papa.parse(bytes.toString("utf8")).data;
    first[8]="490";
    first[10]="回函H";
    return Buffer.from("\uFEFF"+Papa.unparse([header,first]));
  };
  const upload = data => file.setInputFiles({name:"原回函.csv",mimeType:"text/csv",buffer:data});
  const reopen = async label=>{
    await page.click("#open-history");
    const option=page.locator("#history-versions option").filter({hasText:label}).first();
    await option.waitFor({state:"attached"});
    await page.selectOption("#history-versions",await option.getAttribute("value"));
    await page.click("#history-restore");
    await page.locator("#workspace-history").waitFor({state:"hidden"});
    await saved(page);
    await page.reload();
    await page.locator("main:not([inert])").waitFor();
  };
  await page.click("#open-replies");
  const old=await request();
  await upload(old);
  await page.click("#reply-apply");
  await page.locator("#reply-message").filter({hasText:"已登记 1 行"}).waitFor();
  await page.click("#close-replies");
  await page.selectOption("#follow-status","已核实");
  await saved(page);
  assert.match(await page.innerText("#queue-total"),/未核实超价 0 行/);
  assert.match(await page.innerText("#latest-total"),/¥20.00/);
  await reopen("生成补证与复报回填表");
  assert.equal((await auditCsv(page))[0].最新差额,"80");
  await page.click("#open-replies");
  await upload(old);
  await page.locator("#reply-preview label").first().waitFor();
  assert.match(await page.innerText("#reply-message"),/可登记 0 行/);
  assert.ok(await page.isDisabled("#reply-apply"));
  await page.click("#reply-reset");
  const next=await request();
  assert.notDeepEqual(next,old);
  await upload(next);
  await page.locator("#reply-message").filter({hasText:"可登记 1 行"}).waitFor();
  await page.click("#close-replies");
  await reopen("更新处置状态");
  const closed=(await auditCsv(page))[0];
  assert.equal(closed.最新差额,"20");
  assert.equal(closed.未核实超价差额,"");
  assert.equal(closed.处置状态,"已核实");
  assert.equal(closed.最新复报原件标识,closed.回函原件标识);
  assert.deepEqual(await originalBytes(page.locator("#response-evidence button")),old);
  await page.selectOption("#follow-status","待处置");
  await page.fill("#requote-price","485");
  await page.fill("#requote-source","手工跟进");
  await page.click("#requote-form [type=submit]");
  await saved(page);
  const revised=(await auditCsv(page))[0];
  assert.equal(revised.最新差额,"10");
  assert.equal(revised.未核实超价差额,"10");
  assert.equal(revised.最新复报原件标识,"手填或未附原件");
  assert.equal(revised.回函原件标识,closed.回函原件标识);
  assert.equal(revised.已匹配超价差额,"80");
});

const priceFile = (rate,name="价目.csv")=>({name,mimeType:"text/csv",buffer:Buffer.from(Papa.unparse([rateHeader,rate]))});
const xlsxFile = buffer=>({name:"合同价目.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer});
const batteryFile = {name:"报价.csv",mimeType:"text/csv",buffer:Buffer.from(quotedBattery)};

test("SS02 checks non-first and hidden contract sheets, holds incomplete catalogues and records the reviewed scope",async t=>{
  const page=await openHome(t,home,{width:360,height:800});
  const catalog=page.locator("#contract-file");
  const apply=page.locator("#repair-import-apply");
  const slot=page.locator('[data-slot="contract"]');
  await page.click("#repair-import");
  await page.locator("#repair-file").setInputFiles(batteryFile);
  await catalog.setInputFiles(xlsxFile(twoSheets()));
  await slot.filter({hasText:"增补合同"}).waitFor();
  assert.match(await slot.innerText(),/隐藏表/);
  await apply.click();
  assert.equal(await page.innerText("#excess"),"¥0.00");
  const [blocked]=await auditCsv(page);
  assert.equal(blocked.已匹配超价差额,"");
  assert.match(blocked.依据,/交叠/);
  assert.match(blocked.合同候选与排除依据,/原合同.*D2.*增补合同.*隐藏表.*D3/);
  const old=[...firstRate];
  old[6]="2026-10-01";
  const stale=workbook([rateHeader,old],"0","已过期");
  const second=appendSheet(stale,"续签",[rateHeader,[],overlapRate]);
  await page.click("#repair-import");
  await catalog.setInputFiles(xlsxFile(appendSheet(stale,"隐藏续签",[rateHeader,overlapRate],"hidden")));
  await apply.click();
  assert.match(await page.innerText("#finding"),/隐藏工作表/);
  assert.equal(await page.innerText("#excess"),"¥0.00");
  await page.click("#repair-import");
  await catalog.setInputFiles(xlsxFile(appendSheet(second,"缺字段",[["名称","合同单价"],["电瓶",400]])));
  await slot.filter({hasText:"缺字段"}).waitFor();
  assert.match(await slot.innerText(),/缺少/);
  assert.ok(await apply.isDisabled());
  await catalog.setInputFiles(xlsxFile(appendSheet(second,"填写说明",[["模拟封面"],["供复核用"]])));
  const ack=page.locator("#confirm-scope");
  await ack.waitFor();
  assert.ok(await apply.isDisabled());
  assert.match(await page.innerText("#catalog-omissions"),/填写说明/);
  await ack.check();
  await saved(page);
  await page.reload();
  await ack.waitFor();
  assert.ok(await ack.isChecked());
  await checkMobile(page);
  await apply.click();
  await saved(page);
  const [row]=await auditCsv(page);
  assert.equal(row.已匹配超价差额,"120");
  assert.match(row.匹配合同来源,/续签.*第3行.*D3/);
  assert.match(row.单据范围,/人工确认未纳入.*填写说明/);
  assert.match(row.合同候选与排除依据,/已过期/);
  await page.keyboard.press("Alt+j");
  const handoff=(await originalBytes(page.locator("yl-handoff #save"))).toString("utf8");
  assert.match(handoff,/人工确认未纳入.*填写说明/);
  await page.click("yl-handoff #close");
  await page.click("#open-review");
  assert.match(await page.innerText("#review-document"),/填写说明/);
  await page.click("#close-review");
  await page.click("#repair-import");
  await catalog.setInputFiles(xlsxFile(appendSheet(second,"新说明",[["新说明文字"]])));
  await page.locator("#catalog-omissions").filter({hasText:"新说明"}).waitFor();
  assert.ok(!await ack.isChecked());
  assert.ok(await apply.isDisabled());
});

test("SS02 same-name files remain separate through matching, reply, reopening, packaging and replacement",async t=>{
  const page=await openHome(t,home,{width:360,height:812});
  const catalog=page.locator("#contract-file"), apply=page.locator("#repair-import-apply");
  const old=[...firstRate];
  old[6]="2026-10-01";
  const current=priceFile(overlapRate);
  const previous=priceFile(old);
  await page.click("#repair-import");
  await page.locator("#repair-file").setInputFiles(batteryFile);
  await catalog.setInputFiles([priceFile(firstRate),current]);
  await apply.click();
  assert.match(await page.innerText("#finding"),/交叠/);
  await saved(page);
  const [conflict]=await auditCsv(page);
  assert.equal(conflict.已匹配超价差额,"");
  assert.equal(conflict.合同原件标识,"");
  assert.match(conflict.候选与排除合同原件标识,/合同1 [a-f0-9]{64}.*合同2 [a-f0-9]{64}/);
  await page.click("#repair-import");
  await catalog.setInputFiles([previous,current]);
  await apply.click();
  assert.equal(await page.innerText("#excess"),"¥120.00");
  await page.fill("#requote-price","490");
  await page.click("#requote-form [type=submit]");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.match(await page.innerText("#latest-total"),/¥60.00/);
  assert.deepEqual(await originalBytes(page.locator("#originals button").filter({hasText:"合同1原件"})),previous.buffer);
  assert.deepEqual(await originalBytes(page.locator("#originals button").filter({hasText:"合同2原件"})),current.buffer);
  const [row]=await auditCsv(page);
  assert.match(row.匹配合同来源,/合同2.*价目.csv 第2行/);
  assert.match(row.合同候选与排除依据,/合同1.*已过期/);
  const direct=page.locator('#contract-row [data-matched="true"] .contract-download');
  assert.equal(await direct.innerText(),"下载合同2原件");
  assert.deepEqual(await originalBytes(direct),current.buffer);
  await page.keyboard.press("Alt+j");
  const text=(await originalBytes(page.locator("yl-handoff #save"))).toString("utf8");
  assert.ok(text.includes("合同2原件 "+row.合同原件标识.slice(0,12)));
  await page.click("yl-handoff #close");
  await page.click("#show-contract");
  assert.equal(await page.locator("#catalog-rows .highlight").count(),1);
  assert.match(await page.locator("#catalog-rows .highlight").innerText(),/合同2/);
  await page.click("#catalog-close");
  await page.click("#open-review");
  await page.click("#pack-panel summary");
  await checkMobile(page);
  const entries=unzipSync(await originalBytes(page.locator("#download-pack")));
  const manifest=Papa.parse(strFromU8(entries["原件索引.csv"]),{header:true}).data;
  assert.equal(manifest.length,3);
  assert.notEqual(manifest[1].原件标识,manifest[2].原件标识);
  assert.equal(manifest[2].原件标识,row.合同原件标识);
  assert.ok(row.候选与排除合同原件标识.includes(manifest[1].原件标识));
  assert.deepEqual(Buffer.from(entries[manifest[1].包内路径]),previous.buffer);
  assert.deepEqual(Buffer.from(entries[manifest[2].包内路径]),current.buffer);
  await page.click("#close-review");
  await page.click("#repair-import");
  assert.match(await page.innerText("[data-carry]"),/沿用 1 行/);
  await apply.click();
  assert.equal(await page.inputValue("#requote-price"),"490");
  await page.click("#repair-import");
  await catalog.setInputFiles([previous,priceFile([...overlapRate.slice(0,3),470,...overlapRate.slice(4)])]);
  await page.locator("[data-carry]").filter({hasText:"不沿用"}).waitFor();
  await apply.click();
  assert.equal(await page.inputValue("#requote-price"),"");
  assert.equal(await page.innerText("#excess"),"¥100.00");
  await saved(page);
  await page.click("#open-history");
  const version=page.locator("#history-versions option").filter({hasText:"登记维修方复报价"}).first();
  await version.waitFor({state:"attached"});
  await page.selectOption("#history-versions",await version.getAttribute("value"));
  await page.click("#history-restore");
  await page.locator("#workspace-history").waitFor({state:"hidden"});
  await saved(page);
  assert.equal((await auditCsv(page))[0].合同原件标识,row.合同原件标识);
  assert.equal(await page.inputValue("#requote-price"),"490");
});

test("SS02 keeps hidden rows and price columns pending across reload, then admits a verified visible copy",async t=>{
  const page=await openHome(t,home,{width:360,height:812});
  const rate=workbook([[...rateHeader,"备注"],[],[...firstRate,"合成备注"]]);
  const quote=workbook(Papa.parse(quotedBattery).data,"0","报价");
  const load=async (q,r,side) => {
    await page.click("#repair-import");
    await page.locator("#repair-file").setInputFiles({...xlsxFile(q),name:"报价.xlsx"});
    await page.locator("#contract-file").setInputFiles(xlsxFile(r));
    if (side) await page.locator('[data-slot="'+side+'"]').filter({hasText:"涉及隐藏内容"}).waitFor();
    await checkMobile(page);
    await page.click("#repair-import-apply");
    await saved(page);
  };
  for (const [side,mask,proof] of [
    ["repair",{row:2,flag:"1"},"隐藏行 2"],
    ["repair",{first:4,last:5},"隐藏列 E2（维修单价）"],
    ["contract",{row:3},"隐藏行 3"],
    ["contract",{first:4,flag:"1"},"隐藏列 D3（合同单价）"],
  ]) {
    await load(side==="repair"?maskSheet(quote,mask):quote,side==="contract"?maskSheet(rate,mask):rate,side);
    assert.ok((await page.innerText("#finding")).includes(proof));
    assert.equal(await page.innerText("#excess"),"¥0.00");
    await page.reload();
    await page.locator("main:not([inert])").waitFor();
    const [row]=await auditCsv(page);
    assert.ok(row.依据.includes(proof));
    assert.ok((side==="contract"?row.合同候选与排除依据:row.维修单来源).includes(proof));
    for (const key of ["已匹配超价差额","匹配合同来源","最新差额","未核实超价差额"]) assert.equal(row[key],"");
    await page.keyboard.press("Alt+j");
    const handoff=await originalBytes(page.locator("yl-handoff #save"));
    assert.ok(handoff.toString("utf8").includes(proof));
    await page.click("yl-handoff #close");
    await page.click("#open-review");
    assert.ok((await page.innerText("#review-lines")).includes(proof));
    await page.click("#close-review");
    await checkMobile(page);
  }
  for (const visible of [maskSheet(rate,{first:9}),maskSheet(rate,{row:3,first:4,flag:"0"}),rate]) {
    await load(quote,visible);
    assert.equal(await page.innerText("#excess"),"¥80.00");
  }
  await page.fill("#requote-price","490");
  await page.click("#requote-form [type=submit]");
  await saved(page);
  const [row]=await auditCsv(page);
  assert.equal(row.最新差额,"20");
  assert.match(row.匹配合同来源,/第3行.*D3/);
});

test("SS02 pairs internal materials by review reference without adding vehicle or prices to a supplier request",async t=>{
  const page=await openHome(t,home,{width:360,height:812});
  const apply=async vehicle=>{
    await page.click("#repair-import");
    if (!await page.locator("#exercise-panel").evaluate(p=>p.open)) await page.click("#exercise-panel summary");
    await page.click("#load-exercise");
    await page.fill("#vehicle-code",vehicle);
    await page.fill("#vehicle-date","2026-12-07");
    await page.click("#repair-import-apply");
    await saved(page);
    const [first]=await auditCsv(page);
    assert.equal(first.关联车辆,vehicle);
    assert.equal(first.维修单日期,"2026-12-07");
    assert.equal(first.核价基准日,"2026-11-24");
    assert.equal(first.车档来源,"人工关联");
    assert.match(first.复核号,/^FH-[A-F0-9]{16}$/);
    assert.equal(first.最新差额,"80");
    await page.fill("#requote-price","490");
    await page.fill("#requote-source","合成 R01");
    await page.click("#requote-form [type=submit]");
    await saved(page);
    const changed=await auditCsv(page);
    assert.equal(changed[0].最新差额,"20");
    assert.notEqual(changed[0].复核号,first.复核号);
    assert.ok(changed.every(row=>row.复核号===changed[0].复核号 && row.关联车辆===vehicle));
    return changed[0];
  };
  const a=await apply("模拟车Q7");
  const key=a.复核号;
  await page.click('[data-row="1"]');
  await page.fill("#line-query","滤芯");
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.innerText("#review-code"),"复核号 "+key);
  await page.click("#open-replies");
  const request=(await originalBytes(page.locator("#download-request"))).toString();
  assert.doesNotMatch(request,/复核号|模拟车Q7|2026-12-07|,480,|维修单日期|合同单价/);
  assert.ok(!request.includes(key));
  await page.click("#close-replies");
  await saved(page);
  assert.equal((await auditCsv(page))[0].复核号,key);
  await page.keyboard.press("Alt+j");
  await page.fill("yl-handoff input","蓄电池");
  const filtered=(await originalBytes(page.locator("yl-handoff #save"))).toString();
  assert.ok(filtered.includes(key));
  assert.doesNotMatch(filtered,/模拟车Q7|滤芯/);
  await page.click("yl-handoff #close");
  await page.click("#open-review");
  assert.ok((await page.innerText("#review-refs")).includes(key));
  await page.click("#pack-panel summary");
  const files=unzipSync(await originalBytes(page.locator("#download-pack")));
  for (const path of ["全单复核表.html","核价明细.csv","原件索引.csv","先读我.txt"]) assert.ok(strFromU8(files[path]).includes(key),path);
  await page.click("#close-review");
  const b=await apply("模拟车Q8");
  assert.equal(a.维修原件标识,b.维修原件标识);
  assert.equal(a.合同原件标识,b.合同原件标识);
  assert.notEqual(b.复核号,key);
  await page.click("#open-history");
  await page.fill(".version-search","复核号 "+key);
  await page.locator("#history-message").filter({hasText:"只读查看不改变"}).waitFor();
  const matches=await page.locator("#history-versions option").allTextContents();
  assert.ok(matches.length && matches.every(text=>text.includes(key) && text.includes("模拟车Q7")));
  assert.match(await page.innerText("#history-selection"),/模拟车Q7[\s\S]*保存于/);
  assert.ok((await page.innerText("#history-selection")).includes(key));
  assert.ok(await page.locator("#workspace-history").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await checkMobile(page);
  await page.click("#history-close");
  assert.equal((await auditCsv(page))[0].复核号,b.复核号);
});

test("SS02 read-only history can retry, reopen old evidence and close without writing or invalidating the current request",async t=>{
  const page=await openHome(t,home,{width:360,height:812});
  const apply=async (car,start)=>{
    await page.click("#repair-import");
    if (!await page.locator("#exercise-panel").evaluate(p=>p.open)) await page.click("#exercise-panel summary");
    await page.fill("#exercise-start",start);
    await page.click("#load-exercise");
    await page.fill("#vehicle-code",car);
    await page.fill("#vehicle-date","2026-12-07");
    await page.click("#repair-import-apply");
    await saved(page);
    return (await auditCsv(page))[0];
  };
  const request=async price=>{
    await page.click("#open-replies");
    const [columns,row]=Papa.parse((await originalBytes(page.locator("#download-request"))).toString()).data;
    await page.click("#close-replies");
    await saved(page);
    row[8]=price;
    row[10]="模拟回函"+price;
    return Buffer.from(Papa.unparse([columns,row]));
  };
  const accept=async bytes=>{
    await page.click("#open-replies");
    await page.locator("#reply-file").setInputFiles({name:"回函.csv",mimeType:"text/csv",buffer:bytes});
    await page.locator("#reply-message").filter({hasText:"可登记 1 行"}).waitFor();
    await page.click("#reply-apply");
    await page.locator("#reply-message").filter({hasText:"已登记 1 行"}).waitFor();
    await page.click("#close-replies");
    await saved(page);
  };
  const first=await apply("演练车甲","2026-11-01");
  const reply=await request("490");
  await accept(reply);
  const old=(await auditCsv(page))[0];
  assert.notEqual(old.复核号,first.复核号);
  assert.equal(old.最新差额,"20");
  const active=await apply("演练车乙","2026-12-01");
  assert.notEqual(active.合同原件标识,old.合同原件标识);
  const current=await request("485");
  await page.click('[data-row="3"]');
  await saved(page);
  assert.equal(await page.innerText("#excess"),"¥105.00");
  const writes=[];
  page.on("request",req=>{if(req.method()!=="GET")writes.push(req.url());});
  await page.click("#open-history");
  await page.fill(".version-search",old.复核号);
  await page.locator("#history-message").filter({hasText:"只读查看不改变"}).waitFor();
  const revision=await page.inputValue("#history-versions");
  assert.ok(revision);
  const path="**/history/"+revision;
  await page.route(path,r=>r.fulfill({status:503,body:"{}"}),{times:1});
  await page.click("#history-preview");
  await page.locator("#history-message").filter({hasText:"读取失败"}).waitFor();
  assert.equal(await page.inputValue("#history-versions"),revision);
  await page.click("#history-preview");
  await page.locator("#review-history").waitFor();
  await checkMobile(page);
  assert.match(await page.innerText("#review-history"),/历史只读.*当前规则/);
  const footer=()=>page.evaluate(()=>document.documentElement.style.getPropertyValue("--ss02-footer"));
  assert.ok((await footer()).includes("历史重算 #"+revision));
  assert.ok((await footer()).includes(old.复核号));
  assert.equal(await page.innerText("#review-amount"),"¥80.00");
  assert.match(await page.innerText("#review-latest"),/¥20.00/);
  assert.match(await page.innerText("#review-refs"),/演练车甲/);
  assert.equal(await page.locator(".review-jump").count(),0);
  assert.equal(await page.locator(".review-line").count(),12);
  const csv=await originalBytes(page.locator("#history-csv"));
  const rows=Papa.parse(csv.toString(),{header:true}).data;
  assert.ok(rows.every(row=>row.复核号===old.复核号 && row.历史复算.includes("#"+revision)));
  await page.keyboard.press("Alt+j");
  const handoff=(await originalBytes(page.locator("yl-handoff #save"))).toString();
  assert.ok(handoff.includes(old.复核号) && handoff.includes("历史只读") && !handoff.includes(active.复核号));
  await page.click("yl-handoff #close");
  await page.uncheck("#review-all");
  assert.match(await footer(),/仅异常/);
  await page.click("#pack-panel summary");
  const files=unzipSync(await originalBytes(page.locator("#download-pack")));
  assert.deepEqual(Buffer.from(files["核价明细.csv"]),csv);
  assert.deepEqual(Buffer.from(files["原件/03-回函.csv"]),reply);
  const report=strFromU8(files["全单复核表.html"]);
  assert.ok(report.includes("演练车甲") && report.includes("历史只读") && !report.includes("演练车乙"));
  assert.ok(report.includes("历史重算 #"+revision));
  assert.equal((report.match(/class="review-line"/g)||[]).length,12);
  const index=strFromU8(files["原件索引.csv"]);
  assert.ok(index.includes(old.合同原件标识) && !index.includes(active.合同原件标识));
  await page.click("#close-review");
  assert.equal(await page.inputValue(".version-search"),old.复核号);
  assert.equal(await page.inputValue("#history-versions"),revision);
  await page.click("#history-close");
  assert.equal(await page.innerText("#detail-title"),"水泵");
  assert.equal(await footer(),"");
  assert.equal(await page.innerText("#excess"),"¥105.00");
  assert.equal((await auditCsv(page))[0].复核号,active.复核号);
  assert.deepEqual(writes,[]);
  await page.click("#open-review");
  assert.ok(await page.locator("#review-history").isHidden());
  assert.match(await page.innerText("#review-refs"),/演练车乙/);
  assert.equal(await page.innerText("#review-amount"),"¥105.00");
  assert.equal(await page.locator(".review-jump").count(),11);
  await page.click("#close-review");
  await accept(current);
  assert.match(await page.innerText("#latest-total"),/¥35.00/);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.match(await page.innerText("#latest-total"),/¥35.00/);
});

test("SS02 print preview gets the saved review number if original uploads finish while it is open",async t=>{
  const page=await openHome(t);
  let release;
  const delay=new Promise(resolve=>{release=resolve;});
  await page.route("**/api/workspaces/repair/files",async route=>{
    await delay;
    await route.continue();
  });
  try {
    await page.click("#repair-import");
    await page.click("#exercise-panel summary");
    await page.click("#load-exercise");
    await page.click("#repair-import-apply");
    await page.click("#open-review");
    assert.match(await page.innerText("#review-refs"),/尚未保存/);
  } finally {release();}
  await saved(page);
  const code=(await page.textContent("#review-code")).replace("复核号 ","");
  assert.match(code,/^FH-[A-F0-9]{16}$/);
  const refs=await page.innerText("#review-refs");
  assert.ok(refs.includes(code),refs);
  assert.doesNotMatch(refs,/尚未保存/);
  assert.ok((await page.title()).includes(code));
  assert.match(await page.evaluate(()=>document.documentElement.style.getPropertyValue("--ss02-footer")),/仅异常.*FH-/);
  await page.check("#review-all");
  assert.match(await page.evaluate(()=>document.documentElement.style.getPropertyValue("--ss02-footer")),/全单.*FH-/);
  await page.click("#close-review");
  const [first]=await auditCsv(page);
  assert.equal(first.复核号,code);
  assert.ok(refs.includes(first.维修原件标识.slice(0,12)));
  assert.ok(refs.includes(first.合同原件标识.slice(0,12)));
});

test("SS02 long review keeps searchable offscreen rows, jump targets, offline content and printable evidence",async t=>{
  const page=await openHome(t,home,{width:375,height:812});
  const n=120;
  const rows=Array.from({length:n},(_,i)=>["演练配件"+String(i+1).padStart(3,"0"),"Z-"+(i+1),"根"]);
  const repair=[["配件名称","规格","单位","数量","报价单价","核价基准日","税口径"],...rows.map(r=>[...r,2,520,"2026-11-24","含税"])];
  const rates=[rateHeader,...rows.map(r=>[...r,480,"T1","2026-01-01","2026-12-31","含税"])];
  await page.click("#repair-import");
  for (const [side,values] of [["repair",repair],["contract",rates]]) {
    await page.locator("#"+side+"-file").setInputFiles({name:side+".csv",mimeType:"text/csv",buffer:Buffer.from(Papa.unparse(values))});
  }
  await page.click("#repair-import-apply");
  await saved(page);
  await page.click("#open-review");
  await checkMobile(page);
  const inspect=async tab=>{
    const lines=tab.locator("#review-lines .review-line");
    assert.equal(await lines.count(),n);
    const found=await tab.evaluate(()=>window.find("演练配件120",false,false,true));
    assert.equal(found,true);
    await tab.evaluate(()=>window.getSelection().removeAllRanges());
    for (const i of [119,58,0]) {
      const line=lines.nth(i);
      const heading=line.locator("h3");
      await line.evaluate(async el=>{
        el.scrollIntoView({block:"center",behavior:"instant"});
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
      const box=await heading.boundingBox();
      assert.ok(box?.height>0 && box.y>=0 && box.y<tab.viewportSize().height);
      assert.equal(await heading.innerText(),rows[i][0]);
      assert.ok((await line.innerText()).includes("contract.csv 第"+(i+2)+"行"));
    }
    await tab.emulateMedia({media:"print"});
    assert.equal(await lines.last().evaluate(el=>getComputedStyle(el).contentVisibility),"visible");
    assert.ok(await lines.evaluateAll(ls=>ls.every(el=>el.getBoundingClientRect().height>0)));
    await tab.emulateMedia({media:"screen"});
    await tab.evaluate(()=>window.scrollTo(0,0));
  };
  await inspect(page);
  await page.click("#pack-panel summary");
  const entries=unzipSync(await originalBytes(page.locator("#download-pack")));
  const offline=await page.context().newPage();
  await offline.route("**/*",r=>r.abort());
  await offline.setViewportSize({width:1440,height:900});
  await offline.setContent(strFromU8(entries["全单复核表.html"]));
  await inspect(offline);
  assert.equal(Papa.parse(strFromU8(entries["核价明细.csv"]),{header:true}).data.length,n);
  await offline.close();
  await page.click("#pack-panel summary");
  await page.locator(".review-jump").last().click();
  assert.equal(await page.innerText("#detail-title"),"演练配件120");
  assert.match(await page.innerText("#contract-row"),/contract.csv 第121行/);
  await saved(page);
  await page.reload();
  await page.locator("main:not([inert])").waitFor();
  assert.equal(await page.innerText("#detail-title"),"演练配件120");
});

test("SS02 retries the original photo after a worker failure without replacing a typed line, basis or vehicle",async t=>{
  const page=await openHome(t,staticHome,{width:360,height:812});
  const worker="**/vision-ocr/worker.min.js";
  const uploads=[];
  page.on("request",req=>{ if(req.method()==="POST" && req.url().endsWith("/repair/files")) uploads.push(req.url()); });
  const photo={name:"合成待识别.png",mimeType:"image/png",buffer:await receiptPng(page,"520.00")};
  const retry=page.getByRole("button",{name:"重新识别原图"});
  await page.route(worker,r=>r.abort());
  await page.click("#repair-import");
  await page.locator("#contract-file").setInputFiles({name:"价目.csv",mimeType:"text/csv",
    buffer:Buffer.from("配件名称,规格,单位,合同单价\n启动电池,BAT-24,块,480")});
  await page.locator("#repair-file").setInputFiles(photo);
  await page.locator("[data-draft-row]").first().waitFor();
  await supplement(page);
  await page.fill("#vehicle-code","合成车22");
  await page.fill("#vehicle-date","2026-12-03");
  await saved(page);
  assert.match(await page.innerText('[data-slot="repair"] p'),/浏览器 OCR 组件加载失败/);
  assert.ok(await retry.isVisible());
  await page.fill('[data-field="name"]',"不覆盖录入");
  assert.ok(await retry.isHidden());
  await saved(page);
  await page.reload();
  await page.locator("#repair-import-dialog").waitFor();
  assert.equal(await page.inputValue('[data-field="name"]'),"不覆盖录入");
  assert.ok(await retry.isHidden());
  await page.fill('[data-field="name"]',"");
  await retry.click();
  await page.locator("[data-draft-row]").first().waitFor();
  assert.ok(await retry.isVisible());
  await checkMobile(page);
  await saved(page);
  await page.reload();
  await retry.waitFor();
  await page.unroute(worker);
  const before=uploads.length;
  await retry.click();
  await page.locator("[data-draft-row]").nth(1).waitFor({timeout:90000});
  assert.equal(uploads.length,before);
  assert.equal(before,2);
  assert.ok(await retry.isHidden());
  assert.equal(await page.inputValue("#vehicle-code"),"合成车22");
  assert.equal(await page.inputValue("#vehicle-date"),"2026-12-03");
  assert.equal(await page.inputValue('[data-basis="asOf"]'),"2026-11-24");
  assert.equal(await page.inputValue('[data-basis="tax"]'),"含税");
  assert.equal(Number(await page.locator('[data-field="price"]').first().inputValue()),520);
  assert.ok(await page.isDisabled("#repair-import-apply"));
  await page.check("#repair-reviewed");
  await page.click("#repair-import-apply");
  await saved(page);
  const [row]=await auditCsv(page);
  assert.equal(row.已匹配超价差额,"80");
  assert.equal(row.关联车辆,"合成车22");
  assert.match(row.维修单来源,/原图OCR.*浏览器 OCR/);
  assert.ok(row.照片单价框_左上归一化);
  assert.deepEqual(await originalBytes(page.locator("#originals button").first()),photo.buffer);
});

test("SS02 desk links independently paged original lines under keyboard, rapid selection and reload",async t=>{
  const page=await openHome(t,home,{width:1440,height:900});
  const {repairLines,contractLines,rows}=await loadDeskFiles(page);
  const check=async i=>{
    for(const [side,n] of [["quote",repairLines[i]],["rate",contractLines[i]]]){
      const active=page.locator("#desk-"+side+" tr[aria-current=true]");
      assert.equal(await active.locator("th").innerText(),String(n));
      assert.equal(await active.locator("td").first().textContent(),rows[i][0]);
      assert.match(await page.innerText("#desk-"+side+" .paper-locate"),new RegExp("第"+n+"行"));
    }
  };
  await check(0);
  const effect=await page.evaluate(()=>{
    document.querySelector("#next-row").click();
    return Array.from(document.querySelectorAll(".paper tr[aria-current]"),r=>r.getAnimations().length);
  });
  assert.deepEqual(effect,[1,1]);
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.waitForFunction(()=>document.querySelector("#desk-docs").getAnimations({subtree:true}).length===0);
  await check(1);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.click("#prev-row");
  await page.getByRole("button",{name:"合同价目上一页"}).click();
  assert.equal(await page.locator("#desk-rate tr[aria-current=true]").count(),0);
  assert.match(await page.innerText("#desk-rate .paper-file"),/^浏览中/);
  assert.match(await page.innerText("#calc-basis"),new RegExp("合同第"+contractLines[0]+"行"));
  assert.equal(await page.locator("#desk-quote tr[aria-current=true]").count(),1);
  assert.match(await page.innerText("#desk-rate .paper-locate"),/回到/);
  await page.click("#recenter");
  await check(0);
  await page.getByRole("button",{name:"合同价目上一页"}).click();
  await page.click("#desk-quote tr[aria-current] button");
  await check(0);
  await page.getByRole("button",{name:"合同价目上一页"}).click();
  await page.click("#open-review");
  await page.locator(".review-jump").first().click();
  await check(0);
  await page.click('[data-row="0"]');
  await page.keyboard.press("ArrowDown");
  await check(1);
  await page.evaluate(()=>{
    for(const i of [27,33,9,2,40,18,46,3,42]) document.querySelector('[data-row="'+i+'"]').click();
  });
  await saved(page);
  await check(42);
  await page.waitForTimeout(650);
  await check(42);
  const alignment=await page.evaluate(()=>{
    const middle=el=>el.getBoundingClientRect().top+el.offsetHeight/2;
    const rows=Array.from(document.querySelectorAll(".paper tr[aria-current=true]"));
    return Math.abs(middle(document.getElementById("recenter")) - (middle(rows[0])+middle(rows[1]))/2);
  });
  assert.ok(alignment<2,"wire is offset by "+alignment+"px");
  await page.reload();
  await page.locator("#desk-rate tr[aria-current=true]").waitFor();
  await check(42);
  const visible=await page.evaluate(()=>{
    const item=document.querySelector('#items [aria-pressed=true]').getBoundingClientRect();
    const list=document.getElementById("items").getBoundingClientRect();
    return item.top>=list.top-1 && item.bottom<=list.bottom+1;
  });
  assert.ok(visible);
  const csv=await auditCsv(page);
  assert.ok(csv[42].匹配合同来源.includes("第"+contractLines[42]+"行"));
  assert.equal(csv[42].已匹配超价差额,"6");
  await page.fill("#line-query","没有这份物料");
  await page.locator("#empty").waitFor();
  assert.ok(await page.isHidden("#desk-docs"));
  await page.click("#clear-filter");
  await check(0);
});

test("SS02 desk preserves six-digit prices and distinguishes equivalent tax labels on compact windows",async t=>{
  const page=await openHome(t,home,{width:1001,height:900});
  const csv=(name,lines)=>({name:name+".csv",mimeType:"text/csv",buffer:Buffer.from(lines.join("\r\n"))});
  const part="测试总成".repeat(12),spec="Serie-Q/".repeat(15);
  await loadDeskFiles(page,{
    repair:csv("模拟长名称报价",["配件名称,规格,单位,数量,维修单价,核价基准日,税口径",
      [part,spec,"件",12,"123456.78","2026-12-09","是"].join(",")]),
    contract:csv("模拟长名称合同",["配件名称,规格,单位,合同单价,合同编号,生效日期,有效期至,税口径",
      [part,spec,"件","80000","S-78","2026-01-01","2026-12-31","含税"].join(",")])
  });
  assert.equal(await page.innerText("#detail-title"),part);
  assert.ok((await page.innerText("#part-meta")).includes(spec));
  assert.equal(await page.innerText("#line-excess"),"¥521,481.36");
  for(const width of [1001,1101,1151,1281,790,390,376,360,320]){
    await page.setViewportSize({width,height:844});
    for (const side of ["quote","rate"]) {
      if(width<=1000) await page.click("#tab-"+side);
      const state=await page.locator("#desk-"+side).evaluate(el=>{
        const price=el.querySelector("tr[aria-current] td:last-child");
        const range=document.createRange();
        range.selectNodeContents(price);
        return {
          fits:[price,el.querySelector("thead th")].every(node=>node.scrollWidth<=node.clientWidth+1),
          single:range.getClientRects().length===1,
          amount:price.innerText,
          overflow:document.documentElement.scrollWidth>innerWidth+1
        };
      });
      assert.deepEqual(state,{fits:true,single:true,amount:side==="quote"?"¥123,456.78":"¥80,000.00",overflow:false},width+"px "+side);
    }
    const wrapped=await page.locator(".price-grid dd:visible").evaluateAll(nodes=>nodes.filter(node=>{
      const range=document.createRange();range.selectNodeContents(node);
      return range.getClientRects().length!==1;
    }).map(node=>node.id));
    assert.deepEqual(wrapped,[],width+"px totals");
  }
  assert.ok(await page.isHidden("#difference-key"));
});

test("SS02 desk repeated taps stay on the same control while switching physical rows",async t=>{
  const page=await openHome(t,home,{width:390,height:844},undefined,true);
  const position=async id=>{
    const rect=await page.locator(id).boundingBox();
    return [Math.round(rect.x+rect.width/2),Math.round(rect.y+rect.height/2)];
  };
  await page.tap("#tab-rate");
  const point=await position("#next-row");
  for(const i of [1,2,3]){
    await page.touchscreen.tap(...point);
    assert.equal(await page.getAttribute('[data-row="'+i+'"]',"aria-pressed"),"true");
    assert.deepEqual(await position("#next-row"),point);
    assert.equal(await page.getAttribute("#tab-rate","aria-selected"),"true");
  }
  assert.match(await page.innerText("#tab-quote"),/第5行/);
  assert.match(await page.innerText("#tab-rate"),/第4行/);
  await page.tap("#mobile-pending");
  assert.deepEqual(await position("#next-row"),point);
  await page.tap("#mobile-pending");
  await page.tap("#back-to-items");
  await page.tap('[data-row="0"]');
  assert.ok((await page.locator("#detail-title").boundingBox()).y<180);
  assert.match(await page.innerText("#tab-rate"),/第2行/);
});

test("SS02 desk pending fields, unmatched and multiple candidates stay separate on narrow touch layout", async t=>{
  const page=await openHome(t,home,{width:375,height:812});
  const file=key=>({name:key+".csv",mimeType:"text/csv",buffer:readFileSync("samples/模拟A-"+key+".csv")});
  await loadDeskFiles(page,{repair:file("报价"),contract:file("价目")});
  await page.click("#next-row");
  await page.getByRole("tab",{name:/维修报价.*第3行/}).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.innerText("#desk-rate .field-diff"),"AF-10");
  assert.match(await page.innerText("#difference-key"),/AF-20.*AF-10/);
  assert.ok(await page.isHidden("#desk-delta"));
  assert.ok(await page.isHidden("#requote-form"));
  await page.click("#next-row");
  assert.equal(await page.locator("#tab-rate").getAttribute("aria-selected"),"true");
  assert.match(await page.innerText("#difference-key"),/盒.*件/);
  assert.match(await page.innerText("#desk-rate .field-diff"),/件/);
  await page.click("#next-row");
  const choices=page.getByRole("combobox",{name:"查看合同候选原行"});
  await choices.selectOption("1");
  assert.match(await page.innerText("#desk-rate .paper-locate"),/第6行/);
  assert.match(await page.innerText("#finding"),/交叠/);
  assert.ok(await page.isHidden("#desk-delta"));
  assert.equal(await page.innerText("#excess"),"¥80.00");
  await page.click("#tab-quote");
  assert.match(await page.innerText("#desk-quote .paper-locate"),/第5行/);
  await page.click("#tab-rate");
  assert.match(await page.innerText("#desk-rate .paper-locate"),/第6行/);
  await checkMobile(page);
  await page.click("#mobile-pending");
  assert.equal(await page.locator("#items .item").count(),10);
  await page.click("#mobile-pending");
  assert.equal(await page.locator("#items .item").count(),12);
  await page.click('[data-row="10"]');
  const original=await page.innerText("#desk-rate .paper-locate");
  await choices.selectOption("1");
  assert.match(await page.innerText(".rate-chooser"),/仅查看排除行/);
  assert.ok(await page.isVisible("#calc-basis"));
  assert.match(await page.innerText("#calc-basis"),/A-26.*第13行/);
  assert.match(await page.innerText("#desk-rate .paper-file"),/A-25/);
  const infoBox=await page.locator(".rate-chooser span").boundingBox();
  assert.ok(infoBox.x+infoBox.width<=page.viewportSize().width-28);
  assert.notEqual(await page.innerText("#desk-rate .paper-locate"),original);
  assert.equal(await page.innerText("#agreed-price"),"¥65.00");
  assert.equal(await page.innerText("#line-excess"),"¥0.00");
  const csv=await auditCsv(page);
  assert.equal(csv[3].已匹配超价差额,"");
  assert.ok(csv[10].匹配合同来源.includes("第13行"));
  const goBack=page.getByRole("button",{name:/回到匹配行/});
  assert.ok(await goBack.isVisible());
  await goBack.click();
  assert.equal(await page.innerText("#desk-rate .paper-locate"),original);
  assert.equal(await choices.inputValue(),"0");
  assert.ok(await goBack.isHidden());
});

test("SS02 desk isolates unregistered input and handles invalid, registered, withdrawn and locked prices",async t=>{
  const page=await openHome(t);
  await page.fill("#requote-price","486");
  await page.fill("#requote-source","模拟未登记 R-03");
  await page.click('[data-row="1"]');
  await page.click('[data-row="0"]');
  assert.equal(await page.inputValue("#requote-price"),"486");
  assert.equal(await page.inputValue("#requote-source"),"模拟未登记 R-03");
  assert.ok(await page.isVisible("#draft-state"));
  assert.ok(await page.isHidden("#revised-cell"));
  const snapshot=await auditCsv(page);
  assert.equal(snapshot[0].最新差额,"80");
  assert.ok(!JSON.stringify(snapshot).includes("模拟未登记"));
  await page.fill("#requote-price","490.001");
  await page.click("#requote-form [type=submit]");
  assert.equal(await page.locator("#requote-price").evaluate(i=>i.validity.valid),false);
  assert.ok(await page.isHidden("#revised-cell"));
  await page.fill("#requote-price","490");
  await page.fill("#requote-source","模拟复报 R-02 第 3 行");
  await page.click("#requote-form [type=submit]");
  await saved(page);
  assert.ok(await page.isHidden("#draft-state"));
  assert.equal(await page.innerText("#line-excess"),"¥80.00");
  assert.equal(await page.innerText("#revised-excess"),"¥20.00");
  assert.equal(await page.locator("#quote-trace .trace-response").count(),0);
  assert.match(await page.innerText("#after-formula"),/490\.00.*480\.00.*2.*20\.00/);
  await page.fill("#requote-price","465");
  await page.click('[data-row="2"]');
  assert.ok(await page.isVisible("#desk-rate .empty-paper"));
  assert.equal(await page.locator("#desk-rate tr[aria-current=true]").count(),0);
  await page.click('[data-row="0"]');
  assert.equal(await page.inputValue("#requote-price"),"465");
  assert.equal(await page.innerText("#revised-excess"),"¥20.00");
  await page.selectOption("#follow-status","已核实");
  assert.ok(await page.isDisabled("#requote-price"));
  assert.equal(await page.inputValue("#requote-price"),"490");
  await page.selectOption("#follow-status","待处置");
  for(const [price,delta,direction] of [["550","¥140.00","up"],["520","¥80.00","same"],["465","¥0.00","down"]]){
    await page.fill("#requote-price",price);
    await page.click("#requote-form [type=submit]");
    assert.equal(await page.innerText("#revised-excess"),delta);
    assert.equal(await page.getAttribute("#revised-cell","data-direction"),direction);
    assert.equal(await page.innerText("#line-excess"),"¥80.00");
  }
  await page.click("#clear-requote");
  assert.ok(await page.isHidden("#revised-cell"));
  await page.fill("#requote-price","511");
  await page.click("#sample");
  assert.equal(await page.inputValue("#requote-price"),"");
});

test("SS02 desk restores each historical reading position with reduced motion and different row order",async t=>{
  const page=await openHome(t,home,{width:375,height:812});
  await page.emulateMedia({reducedMotion:"reduce"});
  await loadDeskFiles(page,shuffledSheets(127));
  await page.click("#next-row");
  await page.click("#tab-rate");
  assert.equal(await page.evaluate(()=>document.getAnimations().length),0);
  await page.click('[data-row="126"]');
  await checkMobile(page);
  await page.click("#go-requote");
  await page.waitForSelector("#trace-bar");
  assert.match(await page.innerText("#trace-part"),/发电机皮带/);
  assert.match(await page.innerText("#trace-rate"),/第2行/);
  await page.click("#trace-rate");
  assert.equal(await page.getAttribute("#tab-rate","aria-selected"),"true");
  await page.waitForSelector("#trace-bar",{state:"hidden"});
  await saved(page);
  await page.click("#open-history");
  const select=page.locator("#history-versions");
  await page.waitForFunction(()=>document.getElementById("history-versions").options.length>=2);
  const values=await select.locator("option").evaluateAll(nodes=>nodes.slice(0,2).map(n=>n.value));
  const scroll=()=>page.evaluate(()=>scrollY);
  const open=async n=>{
    await select.selectOption(values[n]);
    await page.click("#history-preview");
    await page.locator("#review-history").waitFor();
    await page.waitForTimeout(180);
  };
  const close=async()=>{await page.click("#close-review");await select.waitFor();};
  await open(0);
  await page.evaluate(()=>window.scrollTo(0,480));
  const y0=await scroll();
  assert.equal(y0,480);
  await close();
  await open(1);
  await page.locator(".review-line").nth(92).evaluate(el=>el.scrollIntoView({block:"center"}));
  await page.waitForTimeout(260);
  assert.ok(await scroll()>10000);
  await close();
  await open(0);
  assert.ok(Math.abs(await scroll()-y0)<=2,"short reading position restored");
  await close();
  await open(1);
  const anchor=await page.locator(".review-line").nth(92).boundingBox();
  assert.ok(anchor.y<812 && anchor.y+anchor.height>0,"deep reading position restored at same line");
  await close();
  await page.click("#history-close");
  assert.equal(await page.locator('[data-row="126"]').getAttribute("aria-pressed"),"true");
  assert.equal(await page.locator("#tab-rate").getAttribute("aria-selected"),"true");
});

test("SS02 desk reload during an unacknowledged save restores the final row and exactly one registered quote",async t=>{
  if (!["localhost","127.0.0.1","[::1]"].includes(home.hostname)) return t.skip("Isolated loopback recovery check");
  const page=await openHome(t,home,{width:390,height:844},undefined,true);
  const fixture=await loadDeskFiles(page);
  const index=42;
  // Let the first position reach SQLite, but hold its acknowledgement in this
  // document. Reload discards the interception. The remaining pending writes
  // must replay in order and leave just one quote in the restored ledger.
  await page.evaluate(()=>{
    const request=window.fetch.bind(window);
    window.fetch=async (...args)=>{
      const response=await request(...args);
      if(args[1]?.method==="POST" && response.ok && new URL(response.url).pathname.endsWith("/snapshot")){
        window.receiptHeld=true;
        return new Promise(()=>{});
      }
      return response;
    };
  });
  await page.tap("#next-row");
  await page.waitForFunction(()=>window.receiptHeld);
  await page.evaluate(last=>{
    for(const i of [4,7,15,32,2,22,46,last]) document.querySelector('[data-row="'+i+'"]').click();
  },index);
  await page.tap("#go-requote");
  await page.fill("#requote-price","143");
  await page.fill("#requote-source","模拟回函 R-43 第 2 行");
  await page.tap("#requote-form [type=submit]");
  assert.equal(await page.innerText("#revised-excess"),"¥3.00");
  assert.match(await page.textContent("#workspace-status"),/正在保存/);
  const code=await page.textContent("#review-code");
  await page.reload();
  await page.waitForSelector("#audit-main:not([inert]) .item");
  assert.equal(await page.getAttribute('[data-row="'+index+'"]',"aria-pressed"),"true");
  assert.equal(await page.textContent("#review-code"),code);
  assert.equal(await page.inputValue("#requote-price"),"143");
  assert.equal(await page.locator("#requote-log li").count(),1);
  assert.equal(await page.innerText("#desk-quote tr[aria-current] th"),String(fixture.repairLines[index]));
  await page.tap("#tab-rate");
  assert.equal(await page.innerText("#desk-rate tr[aria-current] th"),String(fixture.contractLines[index]));
  const csv=await auditCsv(page);
  assert.equal(csv[index].已匹配超价差额,"6");
  assert.equal(csv[index].最新差额,"3");
  assert.equal(csv[index].复报出处,"模拟回函 R-43 第 2 行");
  assert.equal(csv.filter(r=>r.维修方复报单价).length,1);
});
