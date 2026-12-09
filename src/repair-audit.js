// The frontend decodes CSV/XLSX into rows. Both documents must use the same tax basis.
const headers = {
  name: ["配件名称", "配件名", "品名", "名称", "项目名称", "材料名称"],
  spec: ["规格", "规格型号", "型号"],
  unit: ["单位", "计量单位"],
  qty: ["数量", "维修数量", "报价数量"],
  repairPrice: ["维修单价", "报价单价", "单价"],
  contractPrice: ["合同单价", "单价"],
  aliases: ["别名", "配件别名"],
};

function cellText(value) {
  if (typeof value === "string") return value.trim();
  if (Number.isFinite(value)) return String(value);
  return "";
}

function normalized(value) {
  return cellText(value).normalize("NFKC").replace(/\s+/gu, " ");
}

const nameKey = (value) => normalized(value).toLowerCase();
const maxCents = BigInt(Number.MAX_SAFE_INTEGER);
const decimalSyntax = /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function decimalParts(token) {
  const [mantissa, exponent = "0"] = token.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(/^\+?0*/, "");
  const significant = digits.replace(/0+$/, "");
  return {
    digits: significant || "0",
    power: significant ? Number(exponent) - fraction.length + digits.length - significant.length : 0,
  };
}

// Keep only decimals that survive the public Number representation unchanged.
// Checking the original token first prevents rounded CSV strings becoming valid prices.
function decimal(value) {
  const token = cellText(value);
  if (!decimalSyntax.test(token)) return null;
  const number = Number(token);
  if (!Number.isFinite(number) || (Number.isInteger(number) && !Number.isSafeInteger(number)))
    return null;
  const raw = decimalParts(token);
  const stored = decimalParts(String(number));
  if (raw.digits !== stored.digits || raw.power !== stored.power) return null;
  return { number, coefficient: BigInt(raw.digits), power: raw.power };
}

function centsOf(value) {
  const amount = decimal(value);
  if (!amount || amount.power < -2) return null;
  const cents = amount.coefficient * 10n ** BigInt(amount.power + 2);
  return cents <= maxCents ? cents : null;
}

function yuan(cents) {
  const absolute = cents < 0n ? -cents : cents;
  if (absolute > maxCents) return null;
  const number = Number(cents) / 100;
  return centsOf(Math.abs(number)) === absolute ? number : null;
}

function lineExcess(delta, qty) {
  if (delta <= 0n) return 0;
  const product = delta * qty.coefficient;
  if (qty.power >= 0) return yuan(product * 10n ** BigInt(qty.power));
  const divisor = 10n ** BigInt(-qty.power);
  return yuan((product + divisor / 2n) / divisor);
}

function parseTable(rows, sourceName, isRepair) {
  if (typeof sourceName !== "string" || !sourceName.trim()) throw new Error("缺少来源文件名");
  if (!Array.isArray(rows) || !Array.isArray(rows[0])) throw new Error(sourceName + " 缺少表头");
  const price = isRepair ? "repairPrice" : "contractPrice";
  const required = ["name", "spec", "unit", ...(isRepair ? ["qty"] : []), price];
  const fields = isRepair ? required : [...required, "aliases"];
  const indexes = new Map();
  rows[0].forEach((cell, i) => {
    const label = normalized(cell).replace(/\(元\)$/, "").trim();
    const field = fields.find((key) => headers[key].includes(label));
    if (!field) return;
    if (indexes.has(field)) throw new Error(sourceName + " 表头重复：" + headers[field][0]);
    indexes.set(field, i);
  });
  const missing = required.filter((key) => !indexes.has(key));
  if (missing.length) throw new Error(sourceName + " 表头缺少列：" + missing.map((key) => headers[key][0]).join("、"));

  const items = [];
  const blank = (value) => value == null || (typeof value === "string" && !value.trim());
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const source = sourceName + " 第" + (i + 1) + "行";
    if (!Array.isArray(row)) throw new Error(source + " 无法读取数据行");
    if (row.every(blank)) continue;
    if (row.slice(rows[0].length).some((cell) => !blank(cell))) throw new Error(source + " 数据超出表头列数");
    const cell = (field) => row[indexes.get(field)];
    const item = {
      name: cellText(cell("name")),
      spec: cellText(cell("spec")),
      unit: cellText(cell("unit")),
      price: centsOf(cell(price)) === null ? null : Number(cell(price)),
      source,
    };
    if (isRepair) item.qty = decimal(cell("qty"))?.number ?? null;
    else item.aliases = cellText(cell("aliases")).split(/[、,，;；|\n]+/u).map((s) => s.trim()).filter(Boolean);
    items.push(item);
  }
  return items;
}

export function parseRepairTable(rows, sourceName) {
  return parseTable(rows, sourceName, true);
}

export function parseContractTable(rows, sourceName) {
  return parseTable(rows, sourceName, false);
}

function contractIndex(rows) {
  const names = new Map();
  const unnamed = [];
  for (const row of rows) {
    if (!nameKey(row?.name)) {
      unnamed.push(row);
      continue;
    }
    const aliases = Array.isArray(row.aliases) ? row.aliases : [];
    for (const key of new Set([row.name, ...aliases].map(nameKey).filter(Boolean))) {
      if (!names.has(key)) names.set(key, []);
      names.get(key).push(row);
    }
  }
  return { names, unnamed };
}

function quoteLine(row, index) {
  const name = nameKey(row?.name);
  const spec = normalized(row?.spec);
  const unit = normalized(row?.unit);
  const named = index.names.get(name) ?? [];
  // A missing identity field cannot rule a candidate out.
  const compatible = (item) => {
    const candidateSpec = normalized(item?.spec);
    const candidateUnit = normalized(item?.unit);
    return (!candidateSpec || candidateSpec === spec) && (!candidateUnit || candidateUnit === unit);
  };
  const possible = named.filter(compatible);
  const unnamed = named.length ? index.unnamed.filter(compatible) : index.unnamed;
  const relevant = possible.length ? possible : named;
  const candidates = [...relevant, ...unnamed].filter(Boolean);
  // A quote under a shared alias may also duplicate a quote under a canonical name.
  const identities = new Set([name, ...relevant.map((item) => nameKey(item.name))]);
  const keys = Array.from(identities, (identity) => JSON.stringify([identity, spec, unit]));
  return { row, name, spec, unit, named, possible, candidates, unknownName: unnamed.length > 0, keys };
}

function checkLine(line, duplicate, emptyContract) {
  const { row, name, spec, unit, named, possible, candidates } = line;
  const uncertain = (status, reason) => ({ status, reason, match: null, candidates, unitDelta: null, excess: null });
  const review = (reason) => uncertain("review", reason);
  if (!name || !spec || !unit) return review("维修行缺少配件名称、规格或单位");
  if (typeof row.source !== "string" || !row.source.trim()) return review("维修行缺少来源");
  if (duplicate) return review("同一配件、规格和单位有重复报价，请核对原始行");
  const qty = decimal(row.qty);
  const price = centsOf(row.price);
  if (!qty || qty.number === 0) return review("维修数量无效，须为可精确表示的正数");
  if (price === null) return review("维修单价无效，须为可精确到分的非负金额");
  if (emptyContract) return review("合同没有可核对的明细");
  if (line.unknownName) return review("合同存在缺少名称的候选行");
  if (!named.length) return uncertain("outside", "合同中找不到该配件名称或明确别名");
  if (!possible.length) return uncertain("spec", "合同有同名或别名配件，但规格或单位不同");
  if (possible.length > 1) return review("多条合同明细可能对应此报价，请核对冲突或重复行");
  const [match] = possible;
  if (!normalized(match.spec) || !normalized(match.unit)) return review("合同候选行缺少规格或单位");
  if (typeof match.source !== "string" || !match.source.trim()) return review("合同候选行缺少来源");
  const agreed = centsOf(match.price);
  if (agreed === null) return review("合同单价无效，须为可精确到分的非负金额");
  const delta = price - agreed;
  const unitDelta = yuan(delta);
  const excess = lineExcess(delta, qty);
  if (unitDelta === null || excess === null) return review("金额超出可精确表示的范围");
  const over = delta > 0n;
  const reason = over ? "维修单价高于合同单价" : "维修单价在合同单价以内";
  return { status: over ? "over" : "ok", reason: reason + "（按同一税口径核对）", match, candidates, unitDelta, excess };
}

export function evaluateRequote(result, quantity, price) {
  if (result?.status !== "over") return null;
  const cents = centsOf(price);
  const qty = decimal(quantity);
  if (cents === null || !qty || qty.number <= 0) return null;
  const excess = lineExcess(cents - centsOf(result.match.price), qty);
  return excess === null ? null : {price: Number(price), excess};
}

export function matchedExcessTotal(audits) {
  const total = audits.reduce((sum, row) =>
    row.status === "over" ? sum + centsOf(row.excess) : sum, 0n);
  return yuan(total);
}

export function auditRepair(repairRows, contractRows) {
  const contracts = contractRows ?? [];
  const index = contractIndex(contracts);
  const lines = repairRows.map((row) => quoteLine(row, index));
  const counts = new Map();
  for (const { keys } of lines) {
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return lines.map((line) => checkLine(line, line.keys.some((key) => counts.get(key) > 1), !contracts.length));
}

const demoVehicleGroup = "合成示例-社会服务车辆-DEMO-SS02";

export const demoContract = parseContractTable([
  ["配件名称", "规格", "单位", "合同单价", "别名"],
  ["车辆启动蓄电池", "12V 60Ah", "块", 480, ""],
  ["空气滤芯", "AF-10", "只", 120, ""],
  ["制动衬片", "前轴套装", "套", 220, "刹车片"],
  ["机油滤芯", "OF-10", "只", 65, ""],
], demoVehicleGroup + "-配件合同（同一含税口径）.xlsx");

export const demoRepairs = parseRepairTable([
  ["配件名称", "规格", "单位", "数量", "维修单价"],
  ["车辆启动蓄电池", "12V 60Ah", "块", 2, 520],
  ["空气滤芯", "AF-20", "只", 1, 150],
  ["雨刷连杆", "前挡总成", "套", 1, 95],
  ["刹车片", "前轴套装", "套", 1, 220],
], demoVehicleGroup + "-维修报价（同一含税口径）.csv").map((row, i) => ({
  ...row,
  bbox: { x: 0.05, y: (28 + i * 12) / 100, w: 0.9, h: 0.1 },
}));
