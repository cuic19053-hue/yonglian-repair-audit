// Start the app with npm start, then run npm run test:browser.
// Against Pages: TEST_URL=https://owner.github.io/yonglian-repair-audit/ npm run test:browser
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { buffer } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import Papa from "papaparse";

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

async function openHome(t, url = home, viewport = { width: 1280, height: 860 }, setup) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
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
