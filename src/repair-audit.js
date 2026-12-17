// Preserve absent columns separately from empty/invalid cells. A document-level
// supplement can supply a missing column, never silently replace a cell.
const headers = {
  name: ["配件名称", "配件名", "品名", "名称", "项目名称", "材料名称"],
  spec: ["规格", "规格型号", "型号"],
  unit: ["单位", "计量单位"],
  qty: ["数量", "维修数量", "报价数量"],
  repairPrice: ["维修单价", "报价单价", "单价"],
  contractPrice: ["合同单价", "单价"],
  aliases: ["别名", "配件别名"],
  tax: ["税口径", "含税口径", "含税情况", "是否含税", "税费口径"],
  asOf: ["核价基准日", "核价日期", "比价基准日"],
  amount: ["行金额", "行合计", "金额", "小计", "报价金额"],
  contractId: ["合同编号", "合同号", "引用合同编号"],
  version: ["合同版本", "合同版本号", "引用合同版本"],
  currency: ["币种", "货币", "货币代码", "币别", "结算币种", "报价币种", "合同币种"],
  start: ["生效日期", "生效日", "有效期自", "有效期起", "合同生效日", "有效期开始"],
  end: ["有效期至", "有效期止", "到期日", "到期日期", "截止日期", "合同到期日", "有效期结束"],
  expires: ["失效日期", "失效日", "合同失效日"],
};

function cellText(value) {
  if (typeof value === "string") return value.trim();
  if (Number.isFinite(value)) return String(value);
  return "";
}

function normalized(value) {
  return cellText(value).normalize("NFKC").replace(/\s+/gu, " ");
}

function dateText(value) {
  if (value instanceof Date && Number.isFinite(value.valueOf())) {
    const iso = value.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  const text = normalized(value);
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
    ?? /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text)
    ?? /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(text);
  return match ? [match[1], match[2].padStart(2, "0"), match[3].padStart(2, "0")].join("-") : text;
}

function validDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith("0000")) return false;
  const date = new Date(text + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === text;
}

export function taxBasis(value) {
  const text = normalized(value);
  if (["含税", "是", "价税合计"].includes(text)) return "含税";
  if (["不含税", "未税", "否"].includes(text)) return "未税";
  return null;
}

// The legacy templates are denominated in yuan. An explicit currency column
// must confirm that scope; an empty cell or the ¥ symbol alone cannot do that.
export function isYuan(row) {
  return !("currency" in row) || ["CNY","RMB","人民币","人民币元"].includes(normalized(row.currency).toUpperCase());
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

export function centsOf(value) {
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

function address(row, column) {
  let label = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label + (row + 1);
}

export const formulaText = item => Object.values(item?.formulas ?? {}).join("、");
const formulaWarning = item => formulaText(item) + " 是公式缓存，请核对原件并用数值副本重试";

function parseTable(rows, sourceName, isRepair, sheet) {
  if (typeof sourceName !== "string" || !sourceName.trim()) throw new Error("缺少来源文件名");
  if (!Array.isArray(rows) || !Array.isArray(rows[0])) throw new Error(sourceName + " 缺少表头");
  const price = isRepair ? "repairPrice" : "contractPrice";
  const required = ["name", "spec", "unit", ...(isRepair ? ["qty"] : []), price];
  const optional = ["tax", "currency", "contractId", "version",
    ...(isRepair ? ["asOf", "amount"] : ["aliases", "start", "end", "expires"])];
  const fields = [...required, ...optional];
  const indexes = new Map();
  rows[0].forEach((cell, i) => {
    const label = normalized(cell).replace(/\(元\)$/, "").trim();
    const field = fields.find((key) => headers[key].includes(label));
    if (!field) return;
    if (sheet?.formulas.get(0)?.has(i))
      throw Error(sourceName + " 表头 " + address(0,i) + " 含公式，请核对后用数值副本导入");
    if (indexes.has(field)) throw new Error(sourceName + " 表头重复：" + headers[field][0]);
    indexes.set(field, i);
  });
  if (indexes.has("expires") && indexes.has("end"))
    throw new Error(sourceName + " 同时列出失效日期与有效期至，请核实截止口径后保留一列");
  const missing = required.filter((key) => !indexes.has(key));
  if (missing.length) throw new Error(sourceName + " 表头缺少列：" + missing.map((key) => headers[key][0]).join("、"));

  const items = [];
  const blank = (value) => value == null || (typeof value === "string" && !value.trim());
  const hiddenFields = [...indexes].filter(([, col]) => sheet?.hiddenColumns?.has(col));
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const source = sourceName + (sheet ? "「" + sheet.name + "」" + (sheet.hidden ? "（隐藏表）" : "") : "") + " 第" + (i + 1) + "行" +
      (sheet ? " · 单价 " + address(i, indexes.get(price)) : "");
    if (!Array.isArray(row)) throw new Error(source + " 无法读取数据行");
    const formulas = {};
    if (sheet?.formulas.has(i)) {
      for (const [key, col] of indexes) {
        if (sheet.formulas.get(i).has(col)) formulas[key] = address(i,col) + "（" + headers[key][0] + "）";
      }
    }
    if (row.every(blank) && !Object.keys(formulas).length) continue;
    if (row.slice(rows[0].length).some((cell) => !blank(cell))) throw new Error(source + " 数据超出表头列数");
    const cell = (field) => row[indexes.get(field)];
    const item = {
      name: cellText(cell("name")),
      spec: cellText(cell("spec")),
      unit: cellText(cell("unit")),
      price: centsOf(cell(price)) === null ? null : Number(cell(price)),
      source,
    };
    if (Object.keys(formulas).length) item.formulas = formulas;
    if (sheet?.hidden) item.hiddenSheet = true;
    const visibility = [];
    if (sheet?.hiddenRows?.has(0)) visibility.push("隐藏表头行 1");
    if (sheet?.hiddenRows?.has(i)) visibility.push("隐藏行 " + (i+1));
    for (const [key,col] of hiddenFields) {
      if (!required.includes(key) && blank(cell(key)) && !formulas[key]) continue;
      visibility.push("隐藏列 " + address(i,col) + "（" + headers[key][0] + "）");
    }
    if (visibility.length) {
      item.hiddenEvidence = visibility.join("、");
      item.source += " · " + item.hiddenEvidence;
    }
    if (isRepair) item.qty = decimal(cell("qty"))?.number ?? null;
    else item.aliases = cellText(cell("aliases")).split(/[、,，;；|\n]+/u).map((s) => s.trim()).filter(Boolean);
    for (const key of optional) {
      if (!indexes.has(key) || key === "aliases") continue;
      item[key] = ["asOf", "start", "end", "expires"].includes(key) ? dateText(cell(key)) : cellText(cell(key));
    }
    items.push(item);
  }
  return items;
}

export function parseRepairTable(rows, sourceName, sheet) {
  return parseTable(rows, sourceName, true, sheet);
}

export function parseContractTable(rows, sourceName, sheet) {
  return parseTable(rows, sourceName, false, sheet);
}

function contractIndex(rows) {
  const names = new Map();
  const unnamed = [];
  for (const row of rows) {
    if (!nameKey(row?.name) || row.formulas?.name || row.formulas?.aliases) {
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
    const candidateSpec = item?.formulas?.spec ? "" : normalized(item?.spec);
    const candidateUnit = item?.formulas?.unit ? "" : normalized(item?.unit);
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

export function withBasis(row, isRepair, basis = {}) {
  const keys = isRepair ? ["asOf", "tax"] : ["tax", "start", "end"];
  const item = { ...row };
  const supplied = [];
  for (const key of keys) {
    if (key in item || !basis[key] || (key === "end" && "expires" in item)) continue;
    item[key] = basis[key];
    supplied.push(headers[key][0]);
  }
  if (supplied.length) item.supplement = supplied.join("、") + "（人工补列）";
  return item;
}

export function periodCheck(contract, asOf) {
  if (["start","end","expires"].some(key => contract.formulas?.[key]))
    return {issue:"合同 " + formulaWarning(contract)};
  const { start, end, expires } = contract;
  const last = expires ?? end;
  if (!validDate(start) || !validDate(last) || start > last)
    return { issue: "合同有效期缺失或无效，请核对起止日期" };
  if (!validDate(asOf)) return { issue: "核价基准日缺失或无效，请按合同约定补证" };
  if (asOf < start) return { excluded: "尚未生效" };
  if (asOf > last) return { excluded: "已过期" };
  if (asOf === expires) return { issue: "基准日恰逢失效日，请明确最后有效日" };
  return {};
}

function checkLine(line, duplicates, emptyContract) {
  const { row, name, spec, unit, candidates } = line;
  const uncertain = (status, reason) => ({ status, reason, match: null, candidates, unitDelta: null, excess: null });
  const review = (reason) => uncertain("review", reason);
  if (row?.formulas) return review("报价 " + formulaWarning(row));
  if (row?.hiddenSheet) return review("报价来自隐藏工作表，请核对原件和适用范围");
  if (row?.hiddenEvidence) return review("报价有" + row.hiddenEvidence + "，请在副本取消隐藏或筛选，核实后重新导入");
  if (!name || !spec || !unit) return review("维修行缺少配件名称、规格或单位");
  if (typeof row.source !== "string" || !row.source.trim()) return review("维修行缺少来源");
  if (duplicates.length) return review("疑似重复报价，请交叉核对 " + duplicates.join("、") + "，相关行均不计差额");
  const qty = decimal(row.qty);
  const price = centsOf(row.price);
  if (!qty || qty.number === 0) return review("维修数量无效，须为可精确表示的正数");
  if (price === null) return review("维修单价无效，须为可精确到分的非负金额");
  if (row.amount != null) {
    const amount = centsOf(row.amount);
    const expected = lineExcess(price, qty);
    if (amount === null || expected === null) return review("行金额缺失、无效或超出范围，请核对原单金额");
    if (amount !== centsOf(expected))
      return review(`行金额 ${row.amount} 与单价 × 数量 ${expected.toFixed(2)} 不符，请核对小数点、数量或折扣`);
  }
  if (emptyContract) return review("合同没有可核对的明细");
  const rate = resolveRate(line, row, review, uncertain);
  if (!rate.match) return rate;
  const { match, agreed, tax } = rate;
  if (row.photo && row.amount == null && agreed > 0n && (price >= agreed * 10n || price * 10n <= agreed))
    return review("照片单价与合同相差一个数量级或以上，请核对小数点并补录原单行金额");
  const delta = price - agreed;
  const unitDelta = yuan(delta);
  const excess = lineExcess(delta, qty);
  if (unitDelta === null || excess === null) return review("金额超出可精确表示的范围");
  const over = delta > 0n;
  const reason = over ? "维修单价高于合同单价" : "维修单价在合同单价以内";
  return { status: over ? "over" : "ok", reason: reason + "（" + tax + " · 基准日唯一有效条目）", match, candidates, unitDelta, excess };
}

// The rate identity and the quote's date, currency and tax context are separate
// when a person maps component rows to one kit. Never substitute a kit unit price
// for a component price in the ordinary audit.
function resolveRate(line, row, review, uncertain) {
  const { named, possible, candidates, spec } = line;
  if (line.unknownName) {
    const suspect = candidates.find(item => item.formulas?.name || item.formulas?.aliases);
    return review(suspect ? "合同 " + formulaWarning(suspect) : "合同存在缺少名称的候选行");
  }
  if (!named.length) return uncertain("outside", "合同中找不到该配件名称或明确别名");
  if (!possible.length) {
    const sameSpec = named.some(item => normalized(item.spec) === spec);
    return uncertain("spec", "合同有同名或别名配件，但规格或单位不同。" +
      (sameSpec ? "请补同计价单位的价目，不自动换算包装" : "请补对应型号的合同页"));
  }
  const periods = possible.map(item => periodCheck(item, row.asOf));
  const issue = periods.find(period => period.issue);
  if (issue) return review(issue.issue);
  const active = possible.filter((_, i) => !periods[i].excluded);
  if (!active.length) return review("基准日无有效合同行，请补当期合同或续签页");
  if (active.length > 1) return review("合同有效期交叠或重复，请核对适用版本及补充协议");
  const [match] = active;
  if (match.hiddenSheet) return review("唯一有效候选来自隐藏工作表，请先核对适用范围和原合同");
  if (match.hiddenEvidence) return review("合同有" + match.hiddenEvidence + "，请在副本取消隐藏或筛选，核实后重新导入");
  if (match.formulas) return review("合同 " + formulaWarning(match));
  if (!normalized(match.spec) || !normalized(match.unit)) return review("合同候选行缺少规格或单位");
  if (typeof match.source !== "string" || !match.source.trim()) return review("合同候选行缺少来源");
  if (!isYuan(row) || !isYuan(match))
    return review("币种不明或非人民币，请核对双方人民币单价，不自动换汇");
  for (const key of ["contractId", "version"]) {
    if (normalized(row[key]) && normalized(row[key]) !== normalized(match[key]))
      return review("报价引用的" + headers[key][0] + "与候选不符或依据缺失，请核对原件");
  }
  const agreed = centsOf(match.price);
  if (agreed === null) return review("合同单价无效，须为可精确到分的非负金额");
  const tax = taxBasis(row.tax);
  if (!tax || !taxBasis(match.tax)) return review("税口径不明，请补报价与合同的含税或未税依据");
  if (tax !== taxBasis(match.tax)) return review("报价与合同税口径不同，请补同口径单价，不自动折税");
  return { match, agreed, tax };
}

export function kitRateCheck(rate, catalog) {
  const line = quoteLine(rate, contractIndex(catalog));
  return row => {
    const result = resolveRate(line, row, reason => ({reason}), (_,reason) => ({reason}));
    return result.reason || (result.match !== rate ? "所选套价不是基准日的有效版本" : "");
  };
}

export function evaluateRequote(result, quantity, price) {
  if (result?.status !== "over") return null;
  if (typeof price === "string" && !/^\d+(?:\.\d{1,2})?$/.test(price.trim())) return null;
  const cents = centsOf(price);
  const qty = decimal(quantity);
  if (cents === null || !qty || qty.number <= 0) return null;
  const excess = lineExcess(cents - centsOf(result.match.price), qty);
  return excess === null ? null : {price: Number(price), excess};
}

export function difference(latest, original) {
  const a = centsOf(latest), b = centsOf(original);
  return a === null || b === null ? null : yuan(a - b);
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
  const groups = new Map();
  for (const line of lines) {
    if (line.row?.source) line.keys.push("source:" + line.row.source);
    for (const key of line.keys) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(line);
    }
  }
  return lines.map(line => {
    // Bound the number of cross-references even for a file repeating one row thousands of times.
    const peers = new Set(line.keys.flatMap(key => groups.get(key).slice(0, 5)));
    peers.delete(line);
    const duplicates = [...peers].slice(0, 3).map(peer => peer.row?.source || "缺少来源的行");
    if (peers.size > 3) duplicates.push("等其他行");
    return checkLine(line, duplicates, !contracts.length);
  });
}

const demoVehicleGroup = "合成示例-社会服务车辆-DEMO-SS02";

export const demoContract = parseContractTable([
  ["配件名称", "规格", "单位", "合同单价", "别名"],
  ["车辆启动蓄电池", "12V 60Ah", "块", 480, ""],
  ["空气滤芯", "AF-10", "只", 120, ""],
  ["制动衬片", "前轴套装", "套", 220, "刹车片"],
  ["机油滤芯", "OF-10", "只", 65, ""],
], demoVehicleGroup + "-配件合同（同一含税口径）.xlsx").map(row => ({
  ...row, contractId: "DEMO-26", start: "2026-01-01", end: "2026-12-31", tax: "含税",
}));

export const demoRepairs = parseRepairTable([
  ["配件名称", "规格", "单位", "数量", "维修单价"],
  ["车辆启动蓄电池", "12V 60Ah", "块", 2, 520],
  ["空气滤芯", "AF-20", "只", 1, 150],
  ["雨刷连杆", "前挡总成", "套", 1, 95],
  ["刹车片", "前轴套装", "套", 1, 220],
], demoVehicleGroup + "-维修报价（同一含税口径）.csv").map((row, i) => ({
  ...row, asOf: "2026-11-24", tax: "含税",
  bbox: { x: 0.05, y: (28 + i * 12) / 100, w: 0.9, h: 0.1 },
}));
