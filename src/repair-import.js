import { vehicleCode } from "./vehicle-history.js";
import Papa from "papaparse";
import readExcel from "read-excel-file";
import { parseRepairTable, parseContractTable, demoRepairs, demoContract } from "./repair-audit.js";
import { recognizeRepairImage } from "./repair-web-ocr.js";
import "./repair-import.css";

const columns = [
  ["name", "配件名称"], ["spec", "规格"], ["unit", "单位"],
  ["qty", "数量"], ["price", "维修单价"],
];
const repairHeaders = columns.map(([, label]) => label);
const files = {
  repair: {
    title: "维修单", accept: ".csv,.xlsx,.png,.jpeg,.jpg", headers: repairHeaders,
    parse: parseRepairTable, sample: demoRepairs,
  },
  contract: {
    title: "合同价目表", accept: ".csv,.xlsx",
    headers: ["配件名称", "规格", "单位", "合同单价", "别名"],
    parse: parseContractTable, sample: demoContract,
  },
};

async function readTable(file) {
  if (/\.xlsx$/i.test(file.name)) {
    try {
      return await readExcel(file, { sheet: 1 });
    } catch {
      throw new Error("第一张工作表读取失败，请检查工作簿是否损坏或加密。");
    }
  }
  if (!/\.csv$/i.test(file.name)) throw new Error("请选择支持的文件格式。");
  let csv;
  try {
    csv = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error("请将文件另存为 UTF-8 编码的 CSV。");
  }
  const parsed = Papa.parse(csv, { delimiter: "," });
  if (parsed.errors.length) throw new Error("CSV 格式有误，请检查逗号和引号。");
  return parsed.data;
}

export function asDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("照片预览读取失败。"));
    reader.readAsDataURL(blob);
  });
}

async function uprightPng(file, signal) {
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => byte === signature[i]);
  if (!png && !(signature[0] === 255 && signature[1] === 216 && signature[2] === 255)) {
    throw new Error("图片格式有误，请选择 PNG 或 JPEG 照片。");
  }
  const url = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    // HTMLImageElement decodes JPEGs in their EXIF display orientation.
    const image = new Image();
    image.src = url;
    await image.decode();
    const context = canvas.getContext("2d");
    let scale = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
    for (;;) {
      signal.throwIfAborted();
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("图片转换失败");
      if (blob.size <= 8 * 1024 * 1024) return blob;
      scale *= 0.84;
    }
  } catch {
    throw new Error("照片解码失败，请重新选择可打开的 PNG 或 JPEG 照片。");
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}

const headerNames = {
  name: ["配件名称", "配件名", "配件品名", "材料名称", "零件名称", "项目名称", "商品名称", "名称", "品名", "维修项目"],
  spec: ["规格型号", "型号规格", "规格", "型号"],
  unit: ["计量单位", "单位"],
  qty: ["维修数量", "报价数量", "数量"],
  price: ["维修单价", "报价单价", "含税单价", "单价"],
  ignore: ["序号", "编号", "配件编码", "合计金额", "金额", "总价", "小计", "备注"],
};
const headerKeys = new Map(Object.entries(headerNames).flatMap(
  ([key, names]) => names.map((name) => [name, key]),
));
const headerPattern = new RegExp([...headerKeys.keys()].sort((a, b) => b.length - a.length).join("|"), "g");

function wordLines(words) {
  const tokens = [];
  for (const word of words) {
    if (!word || typeof word.text !== "string" || !word.text.trim()) continue;
    const { x, y, w, h } = word;
    if (![x, y, w, h].every(Number.isFinite)) continue;
    const left = Math.max(0, x), top = Math.max(0, y);
    const width = Math.min(1, x + w) - left, height = Math.min(1, y + h) - top;
    if (width > 0 && height > 0) {
      tokens.push({ text: word.text.trim(), x: left, y: top, w: width, h: height, cy: top + height / 2 });
    }
  }
  const lines = [];
  for (const word of tokens.sort((a, b) => a.cy - b.cy || a.x - b.x)) {
    let line = lines.at(-1);
    // Small punctuation often sits below the center of full-height Chinese text.
    const overlap = line ? (line.height + word.h) / 2 - (word.cy - line.cy) : 0;
    if (!line || overlap < Math.min(line.height, word.h) * 0.35) {
      line = { words: [], cy: word.cy, height: word.h };
      lines.push(line);
    }
    line.words.push(word);
    line.cy += (word.cy - line.cy) / line.words.length;
    line.height += (word.h - line.height) / line.words.length;
  }
  return lines.map((line) => line.words.sort((a, b) => a.x - b.x));
}

// Vision can return several cells in one observation. For those, estimate
// positions within that observation; keep the original union for highlighting.
function spanCenter(word, index, length) {
  const width = (text) => text.replace(/[^\x00-\xff]/gu, "xx").length;
  const before = width(word.text.slice(0, index));
  return word.x + word.w * (before + width(word.text.slice(index, index + length)) / 2) / width(word.text);
}

function headerAnchors(line) {
  const anchors = [];
  for (let i = 0; i < line.length; i++) {
    const word = line[i];
    let text = word.text.replace(/\s+/g, "").replace(/[（(](?:元(?:\/[^）)]+)?|人民币)[)）]/g, "");
    let right = word.x + word.w;
    // Browser OCR can split a Chinese header into individual characters.
    while (i + 1 < line.length) {
      const next = line[i + 1];
      const joined = text + next.text.trim();
      if (![...headerKeys.keys()].some((label) => label.startsWith(joined))) break;
      text = joined;
      right = next.x + next.w;
      i++;
    }
    const matches = [...text.matchAll(headerPattern)];
    if (!matches.length || matches.map((m) => m[0]).join("") !== text) {
      anchors.push({ key: "ignore", x: (word.x + right) / 2 });
      continue;
    }
    for (const match of matches) {
      anchors.push({ key: headerKeys.get(match[0]), x: spanCenter({ ...word, text, w: right - word.x }, match.index, match[0].length) });
    }
  }
  const keys = new Set(anchors.map((a) => a.key));
  return keys.has("name") && (keys.has("qty") || keys.has("price")) ? anchors : null;
}

function emptyRow(source) {
  return { name: "", spec: "", unit: "", qty: "", price: "", source };
}

function photoDraft(words, name, engine) {
  const lines = wordLines(words);
  const firstHeader = lines.findIndex((line) => headerAnchors(line));
  const rows = [];
  let anchors = null;
  for (const line of lines.slice(Math.max(firstHeader, 0))) {
    const header = headerAnchors(line);
    if (header) {
      anchors = header;
      continue;
    }
    const prefix = line.slice(0, 4).map((word) => word.text).join("");
    if (/^(?:小计|合计|总计|金额合计|价税合计|备注|签字|签名)/.test(prefix)) continue;
    const row = emptyRow(name);
    if (anchors) {
      for (const word of line) {
        for (const match of word.text.matchAll(/\S+/gu)) {
          const center = spanCenter(word, match.index, match[0].length);
          const { key } = anchors.reduce((a, b) => Math.abs(a.x - center) <= Math.abs(b.x - center) ? a : b);
          if (key !== "ignore") {
            const adjacentHan = /\p{Script=Han}$/u.test(row[key]) && /^\p{Script=Han}/u.test(match[0]);
            row[key] += (row[key] && !adjacentHan ? " " : "") + match[0];
          }
        }
      }
      if (!columns.some(([key]) => row[key])) continue;
    } else {
      row.name = line.map((word) => word.text).join(" ");
    }
    const x = Math.min(...line.map((word) => word.x));
    const y = Math.min(...line.map((word) => word.y));
    row.ocr = {
      engine, line: rows.length + 1, values: Object.fromEntries(columns.map(([key]) => [key, row[key]])),
      bbox: { x, y, w: Math.max(...line.map(word => word.x + word.w)) - x,
        h: Math.max(...line.map(word => word.y + word.h)) - y },
    };
    rows.push(row);
  }
  return { rows, foundHeader: firstHeader >= 0 };
}

function photoMode({ protocol, hostname }) {
  if (!["http:", "https:"].includes(protocol)) return "manual";
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(host) ? "local" : "browser";
}

async function recognizeLocal(blob, signal) {
  const response = await fetch("/api/repair-ocr", {
    method: "POST", body: blob, headers: { "Content-Type": "image/png" },
    signal, mode: "same-origin", redirect: "error", cache: "no-store",
  });
  if (!response.ok) throw new Error("本机文字识别不可用");
  return response.json();
}

function el(tag, label) {
  const node = document.createElement(tag);
  if (label !== undefined) node.textContent = label;
  return node;
}

function button(label, action) {
  const node = el("button", label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function numericCell(value, money) {
  let text = value.normalize("NFKC").trim();
  if (money) text = text.replace(/^¥\s*/, "").replace(/\s*元$/, "");
  return /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text) ? text.replaceAll(",", "") : text;
}

// Classify the values being applied, including edits restored to their OCR value.
function photoProvenance(row) {
  const original = row.ocr?.values;
  if (!original) return { kind: "manual", label: "手工录入" };
  const edits = columns.filter(([key]) => row[key] !== original[key]);
  if (!edits.length) return { kind: "original", label: "原图OCR" };
  const retained = columns.some(([key]) => original[key].trim() && original[key].trim() === row[key].trim());
  if (!retained) return { kind: "manual", label: "手工录入" };
  const changes = edits.map(([key, label]) => (original[key].trim() ? "修改" : "补录") + label);
  return { kind: "edited", label: "原图OCR + 人工校订（" + changes.join("、") + "）" };
}

function normalizedDraft(row, index) {
  const cells = [row.name, row.spec, row.unit, numericCell(row.qty, false), numericCell(row.price, true)];
  const [item] = parseRepairTable([repairHeaders, cells], row.source);
  if (!item?.name || item.qty === null || item.price === null) return null;
  const provenance = photoProvenance(row);
  if (provenance.kind === "manual") {
    item.source = `${row.source} · 手工录入 · 草稿第 ${index + 1} 行`;
  } else {
    item.source = `${row.source} · ${provenance.label} · ${row.ocr.engine} · 照片第 ${row.ocr.line} 行`;
    item.bbox = row.ocr.bbox;
  }
  return item;
}

export function createRepairImport({ onApply, onChange, registerOriginal, downloadOriginal }) {
  const mode = photoMode(window.location);
  const ocrSource = mode === "local" ? "本机 Vision OCR" : "浏览器 OCR";
  const trigger = document.getElementById("repair-import");
  const dialog = el("dialog");
  dialog.id = "repair-import-dialog";
  dialog.setAttribute("aria-labelledby", "repair-import-title");
  dialog.innerHTML = `
    <header class="rimp-head"><h2 id="repair-import-title">导入维修单与合同</h2>
      <button type="button" data-close>关闭</button></header>
    <div class="rimp-body">
      <p class="rimp-hint"></p>
      <p id="import-storage" role="status"></p>
      <button type="button" id="import-retry-save" hidden>重试保存</button>
      <button type="button" id="import-retry" hidden>重试原件</button>
      <div class="rimp-slots"></div>
      <fieldset class="vehicle-fields" hidden><legend>关联本车维修记录（选填）</legend>
        <label>车辆编号或车牌<input id="vehicle-code" name="vehicle" maxlength="32" autocomplete="off" spellcheck="false" placeholder="例如：服务车07…"></label>
        <label>维修单日期<input id="vehicle-date" name="receipt-date" type="date" autocomplete="off"></label>
      </fieldset>
      <section id="repair-draft" hidden aria-labelledby="repair-draft-title">
        <h3 id="repair-draft-title">照片明细草稿</h3>
        <div class="rimp-progress" hidden>
          <progress max="1" aria-label="照片文字识别进度"></progress>
          <span role="status" data-progress></span>
          <button type="button" data-manual>转为手工录入</button>
        </div>
        <figure><div class="rimp-image"><img alt="转正后的维修单照片"><span data-bbox hidden></span></div></figure>
        <div data-draft-rows></div>
        <button type="button" data-add-row>添加一行</button>
        <label class="rimp-confirm"><input type="checkbox" id="repair-reviewed">我已对照原图复核每一行明细</label>
      </section>
    </div>
    <footer class="rimp-foot"><p role="status" data-summary></p>
      <button type="button" id="repair-import-apply" disabled>应用明细</button></footer>`;
  document.body.append(dialog);
  const find = (selector) => dialog.querySelector(selector);
  const draft = find("#repair-draft"), photo = find("img"), box = find("[data-bbox]");
  const editor = find("[data-draft-rows]"), reviewed = find("#repair-reviewed");
  const apply = find("#repair-import-apply"), summary = find("[data-summary]");
  const code = find("#vehicle-code"), date = find("#vehicle-date");
  for (const input of [code, date]) {
    input.oninput = refresh;
    input.onchange = () => { refresh(); onChange("登记维修单车辆与日期"); };
  }
  const progressArea = find(".rimp-progress"), progress = find("progress"), progressText = find("[data-progress]");
  const guidance = {
    local: "照片由本机 Vision OCR 识别。",
    browser: "照片在浏览器内识别。首次识别需加载识别引擎和语言数据。",
    manual: "当前为离线文件模式，请对照照片手工录入维修明细。",
  };
  find(".rimp-hint").textContent = "选择文件后，维修单和合同原件会上传至本项目数据库。OCR 校订草稿和逐行处置进度也会随操作保存。表格在浏览器内读取。" + guidance[mode];
  const slots = { repair: null, contract: null };
  const views = {};
  let applying = false;

  function slotOrigin(slot) {
    if (!slot.isPhoto || !slot.rows) return slot.origin;
    if (!slot.rows.length) return "本地照片";
    const totals = { original: 0, edited: 0, manual: 0 };
    for (const row of slot.rows) totals[photoProvenance(row).kind]++;
    if (totals.manual === slot.rows.length) return "本地照片 · 手工录入";
    const counts = [
      ["识别原值", totals.original], ["人工校订", totals.edited], ["手工录入", totals.manual],
    ].filter(([, count]) => count > 0);
    return "本地照片 · " + (slot.engine || ocrSource) + " · " + counts.map(([label, count]) => label + " " + count + " 行").join("、");
  }

  function sourceLabel() {
    return Object.entries(files).map(([key, { title }]) => {
      const slot = slots[key];
      return title + "：" + slotOrigin(slot) + (slot.name ? "「" + slot.name + "」" : "");
    }).join(" · ");
  }

  function refresh() {
    let ready = true;
    for (const [key, view] of Object.entries(views)) {
      const slot = slots[key];
      view.note.textContent = slot ? [slotOrigin(slot), slot.name, slot.message].filter(Boolean).join(" · ") : "尚未选择";
      view.note.classList.toggle("rimp-error", Boolean(slot?.error));
      view.download.hidden = !slot?.original?.file;
      view.resume.hidden = !(slot?.original?.file && !slot.rows && !slot.controller && !slot.error);
      if (!slot?.rows?.length || (slot.isPhoto && !slot.photoUrl)) ready = false;
    }
    const repair = slots.repair;
    find(".vehicle-fields").hidden = !repair?.original;
    const id = vehicleCode(code.value);
    const linking = repair?.original && Boolean(id || date.value);
    const invalidLink = linking && (!id || !date.validity.valid || !/^\d{4}-\d{2}-\d{2}$/.test(date.value) || /[〔〕]/u.test(id) || id.length > 32);
    const needsReview = Boolean(repair?.isPhoto && repair.rows);
    const bad = needsReview ? repair.rows.findIndex((row, index) => !normalizedDraft(row, index)) : -1;
    reviewed.disabled = !repair?.photoUrl || !needsReview || !repair.rows.length || bad >= 0;
    let message = "请选择维修单和合同价目表，也可分别使用示例。";
    if (needsReview && !repair.rows.length) message = "请添加维修明细。";
    else if (bad >= 0) message = "请检查草稿第 " + (bad + 1) + " 行：填写名称、非负数量和精确到分的单价。";
    else if (needsReview && !reviewed.checked) message = "请对照照片检查明细，并勾选复核确认。";
    else if (ready) message = sourceLabel();
    if (invalidLink) message = "请填写有效的车辆编号和维修单日期，或清空两项后仅核价。";
    summary.textContent = message;
    apply.disabled = applying || invalidLink || !ready || (needsReview && (bad >= 0 || !reviewed.checked));
  }

  function highlight(bbox) {
    box.hidden = !bbox;
    if (bbox) Object.assign(box.style, {
      left: bbox.x * 100 + "%", top: bbox.y * 100 + "%",
      width: bbox.w * 100 + "%", height: bbox.h * 100 + "%",
    });
  }

  function renderEditor(focusIndex) {
    const slot = slots.repair;
    editor.replaceChildren();
    highlight(null);
    draft.hidden = !slot?.isPhoto || slot.error || (!slot.photoUrl && !slot.rows);
    if (draft.hidden) {
      photo.removeAttribute("src");
      progress.removeAttribute("value");
      progressArea.hidden = true;
      return;
    }
    photo.closest("figure").hidden = !slot.photoUrl;
    if (!slot.photoUrl) photo.removeAttribute("src");
    else if (photo.getAttribute("src") !== slot.photoUrl) photo.src = slot.photoUrl;
    const editable = Boolean(slot.rows);
    progressArea.hidden = editable || !slot.controller || mode === "manual";
    find("[data-add-row]").disabled = !editable;
    for (const [index, row] of (slot.rows || []).entries()) {
      const group = el("fieldset");
      group.dataset.draftRow = "";
      group.append(el("legend", "第 " + (index + 1) + " 行"));
      const showPosition = () => highlight(photoProvenance(row).kind === "manual" ? null : row.ocr.bbox);
      group.addEventListener("focusin", showPosition);
      for (const [key, label] of columns) {
        const field = el("label", label);
        const input = el("input");
        input.type = "text";
        if (key === "qty" || key === "price") input.inputMode = "decimal";
        input.dataset.field = key;
        input.value = row[key];
        input.addEventListener("input", () => {
          row[key] = input.value;
          showPosition();
          reviewed.checked = false;
          refresh();
          onChange("校订照片明细");
        });
        field.append(input);
        group.append(field);
      }
      const remove = button("删除", () => {
        slot.rows.splice(index, 1);
        if (!slot.rows.some(item => item.ocr)) slot.message = "请对照照片填写明细。";
        reviewed.checked = false;
        renderEditor(Math.min(index, slot.rows.length - 1));
        refresh();
        onChange("删除草稿行");
      });
      remove.dataset.deleteRow = "";
      remove.setAttribute("aria-label", "删除第 " + (index + 1) + " 行");
      group.append(remove);
      editor.append(group);
    }
    if (focusIndex >= 0) editor.children[focusIndex]?.querySelector("input")?.focus();
    else if (focusIndex === -1) find("[data-add-row]").focus();
  }

  function replace(key, slot) {
    slots[key]?.controller?.abort();
    if (key === "repair" && slots[key]?.original !== slot.original) { code.value = ""; date.value = ""; }
    slots[key] = slot;
    if (key === "repair") {
      reviewed.checked = false;
      renderEditor();
    }
    refresh();
  }

  function manualDraft(slot, reason) {
    if (slots.repair !== slot) return;
    slot.rows = [emptyRow(slot.name)];
    slot.origin = "本地照片 · 手工录入";
    slot.message = reason + "请对照照片填写明细。";
    slot.controller?.abort();
    renderEditor();
    refresh();
    onChange("手工录入草稿");
  }

  async function loadPhoto(file, slot) {
    const { signal } = slot.controller;
    const blob = await uprightPng(file, signal);
    signal.throwIfAborted();
    slot.photoUrl = await asDataUrl(blob);
    signal.throwIfAborted();
    if (mode === "manual") return manualDraft(slot, "离线文件模式。");
    slot.engine = ocrSource;
    slot.origin = "本地照片 · " + ocrSource;
    slot.message = "正在识别照片…";
    progress.removeAttribute("value");
    progressText.textContent = mode === "local" ? "本机 Vision 正在识别…" : "正在准备浏览器识别引擎…";
    renderEditor();
    refresh();
    function onProgress(fraction) {
      if (signal.aborted || slots.repair !== slot || slot.rows || !Number.isFinite(fraction)) return;
      progress.value = Math.min(1, Math.max(0, fraction));
      progressText.textContent = "浏览器识别进度 " + Math.round(progress.value * 100) + "%";
    }
    const timer = mode === "local" ? setTimeout(() => slot.controller.abort(), 110000) : null;
    try {
      const result = mode === "local" ? await recognizeLocal(blob, signal) :
        await recognizeRepairImage(blob, { onProgress, signal });
      if (slots.repair !== slot || slot.rows) return;
      if (!Array.isArray(result?.words)) throw new Error("识别结果格式有误");
      const { rows, foundHeader } = photoDraft(result.words, file.name, ocrSource);
      if (!rows.length) return manualDraft(slot, ocrSource + " 未识别到明细。");
      slot.rows = rows;
      slot.message = foundHeader ? "已按表头分列，请逐行复核。" : "未找到表头，请将每行识别文字整理到对应字段。";
      renderEditor();
    } catch {
      if (!slot.rows) manualDraft(slot, ocrSource + " 暂不可用。");
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadFile(key, file, original = registerOriginal(file)) {
    const isPhoto = key === "repair" && /\.(png|jpe?g)$/i.test(file.name);
    const slot = { original, isPhoto, origin: isPhoto ? "本地照片" : "本地表格", name: file.name,
      message: "正在读取…", controller: new AbortController() };
    replace(key, slot);
    onChange("选择" + files[key].title);
    try {
      if (isPhoto) await loadPhoto(file, slot);
      else {
        const table = await readTable(file);
        if (slots[key] !== slot) return;
        const rows = files[key].parse(table, file.name);
        if (!rows.length) throw new Error("未找到明细，请按模板填写表头与数据。");
        slot.rows = rows;
        slot.message = (/\.xlsx$/i.test(file.name) ? "第一张工作表 · " : "") + rows.length + " 行";
      }
    } catch (error) {
      slot.error = true;
      slot.message = error.message || "文件读取失败，请重新选择。";
    }
    if (slots[key] === slot) {
      refresh();
      onChange(files[key].title + (slot.error ? "读取失败" : "明细已读取"));
    }
  }

  for (const [key, config] of Object.entries(files)) {
    const card = el("section");
    card.dataset.slot = key;
    const input = el("input");
    input.type = "file";
    input.id = key + "-file";
    input.accept = config.accept;
    input.setAttribute("aria-label", "选择" + config.title);
    input.addEventListener("change", () => {
      const file = input.files[0];
      input.value = "";
      if (file) void loadFile(key, file);
    });
    const controls = el("div");
    controls.className = "rimp-actions";
    input.hidden = true;
    const choose = button("选择文件", () => input.click());
    choose.setAttribute("aria-label", "选择" + config.title + "文件");
    const sample = button("使用示例", () => {
      replace(key, { origin: "合成示例", rows: config.sample, message: config.sample.length + " 行" });
      onChange("使用" + config.title + "示例");
    });
    sample.dataset.sample = key;
    sample.setAttribute("aria-label", "使用" + config.title + "示例");
    const template = el("a", "下载 CSV 模板");
    template.dataset.template = key;
    template.download = "SS02-车辆" + config.title + "模板.csv";
    const examples = config.sample.map((row) => key === "repair" ?
      [row.name, row.spec, row.unit, row.qty, row.price] :
      [row.name, row.spec, row.unit, row.price, row.aliases.join("、")]);
    template.href = "data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + Papa.unparse([config.headers, ...examples]) + "\r\n");
    template.setAttribute("aria-label", "下载" + config.title + " CSV 模板");
    const resume = button("继续读取原件", () => {
      const original = slots[key].original;
      void loadFile(key, original.file, original);
    });
    const download = button("下载原件", () => downloadOriginal(slots[key].original.file));
    controls.append(choose, sample, template, download, resume);
    const note = el("p");
    note.setAttribute("role", "status");
    views[key] = { note, resume, download };
    card.append(el("h3", config.title),
      el("small", (key === "repair" ? "PNG、JPEG、" : "") + "UTF-8 CSV 或 XLSX 首张表"),
      input, controls, note);
    find(".rimp-slots").append(card);
  }

  find("[data-manual]").addEventListener("click", () => manualDraft(slots.repair, "已切换到手工录入。"));
  find("[data-add-row]").addEventListener("click", () => {
    const slot = slots.repair;
    slot.rows.push(emptyRow(slot.name));
    reviewed.checked = false;
    renderEditor(slot.rows.length - 1);
    refresh();
    onChange("添加草稿行");
  });
  reviewed.addEventListener("change", () => { refresh(); onChange("更新照片复核确认"); });
  apply.addEventListener("click", () => {
    if (apply.disabled || !dialog.open) return;
    const { repair, contract } = slots;
    const repairRows = repair.photoUrl ? repair.rows.map(normalizedDraft) : repair.rows;
    applying = true;
    find(".rimp-body").inert = true;
    refresh();
    let failed = false;
    try {
      onApply({
        ...structuredClone({ repairRows, contractRows: contract.rows }),
        photoUrl: repair.photoUrl || null, sourceLabel: sourceLabel(),
        vehicle: repair.original && vehicleCode(code.value) ? { code: vehicleCode(code.value), date: date.value } : null,
        originals: { repair: repair.original, contract: contract.original },
      });
      dialog.close();
      onChange("应用维修单与合同");
    } catch {
      failed = true;
    } finally {
      applying = false;
      find(".rimp-body").inert = false;
      refresh();
      if (failed) summary.textContent = "应用失败，请重试。";
    }
  });
  function closeDraft() {
    dialog.close();
    onChange("关闭导入草稿");
  }
  find("[data-close]").addEventListener("click", closeDraft);
  dialog.addEventListener("cancel", event => { event.preventDefault(); closeDraft(); });
  trigger.addEventListener("click", () => {
    if (!dialog.open) dialog.showModal();
    onChange("打开导入草稿");
  });
  refresh();

  return {
    originals: () => Object.values(slots).map(slot => slot?.original).filter(Boolean),
    snapshot() {
      const state = { reviewed: reviewed.checked, open: dialog.open, vehicleCode: code.value, vehicleDate: date.value };
      for (const [key, slot] of Object.entries(slots)) {
        if (!slot) continue;
        const { origin, name, isPhoto, engine, rows, error, message } = slot;
        state[key] = { origin, name, isPhoto, engine, rows, error, message, ref: slot.original?.ref };
      }
      return state;
    },
    restore(state = {}, lookup = () => null) {
      for (const key of Object.keys(slots)) {
        slots[key]?.controller?.abort();
        const saved = state[key];
        if (!saved) { slots[key] = null; continue; }
        const original = lookup(saved.ref);
        slots[key] = { ...saved, original, photoUrl: saved.isPhoto && original?.preview };
        if (!saved.rows && !saved.error) slots[key].message = "上次读取尚未完成，请继续读取原件。";
      }
      code.value = state.vehicleCode || "";
      date.value = state.vehicleDate || "";
      reviewed.checked = Boolean(state.reviewed);
      renderEditor();
      refresh();
      if (state.open && !dialog.open) dialog.showModal();
      if (!state.open && dialog.open) dialog.close();
    },
    updateOriginals() {
      if (slots.repair?.isPhoto && !slots.repair.photoUrl && slots.repair.original?.preview) {
        slots.repair.photoUrl = slots.repair.original.preview;
        renderEditor();
      }
      refresh();
    },
  };
}
