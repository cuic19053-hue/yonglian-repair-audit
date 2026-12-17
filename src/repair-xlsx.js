import readExcel from "read-excel-file";
import { strFromU8, unzipSync } from "fflate";

function xml(bytes, path) {
  const entry = unzipSync(bytes, { filter: file => file.name === path })[path];
  if (!entry) throw Error("Missing worksheet part");
  const doc = new DOMParser().parseFromString(strFromU8(entry), "application/xml");
  if (doc.querySelector("parsererror")) throw Error("Invalid worksheet XML");
  return doc;
}

function position(ref) {
  const [, label, number] = /^\$?([A-Z]+)\$?([1-9]\d*)$/.exec(ref);
  const column = [...label].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  return {row:Number(number) - 1, col:column - 1};
}

// Filtering can hide individual rows on an otherwise visible sheet. Keep
// their physical coordinates, including when a blank row precedes them.
function hiddenCells(sheet, data) {
  const flagged = el => ["1","true"].includes(el.getAttribute("hidden"));
  const hiddenRows = new Set();
  for (const row of sheet.querySelectorAll("sheetData row[hidden]")) {
    if (!flagged(row)) continue;
    const ref = row.querySelector("c[r]")?.getAttribute("r");
    if (ref) hiddenRows.add(position(ref).row);
    else if (row.hasAttribute("r")) hiddenRows.add(Number(row.getAttribute("r")) - 1);
  }
  const hiddenColumns = new Set();
  const width = data[0]?.length ?? 0;
  for (const col of sheet.querySelectorAll("cols col[hidden]")) {
    if (!flagged(col)) continue;
    const first = Number(col.getAttribute("min")), last = Number(col.getAttribute("max"));
    if (!Number.isInteger(first) || first < 1 || !Number.isInteger(last) || last < first)
      throw Error("Invalid hidden column range");
    for (let i = first - 1; i < Math.min(last, width); i++) hiddenColumns.add(i);
  }
  return {hiddenRows, hiddenColumns};
}

// Read the same part as the worksheet reader. Never assume sheet1.xml or
// execute an expression. Excel's <v> beside <f> is only a cached result.
export async function readEvidenceSheet(input, sheetNumber = 1) {
  const { data, properties } = await readExcel(input, {
    sheet:sheetNumber, properties:true, parseNumber:digits => digits,
  });
  const selected = properties.sheets[sheetNumber - 1];
  const bytes = new Uint8Array(input);
  const workbook = xml(bytes, "xl/workbook.xml");
  const sheets = workbook.querySelectorAll("sheets sheet");
  if (sheets.length !== properties.sheets.length) throw Error("Unknown worksheet");
  const visibility = sheets[sheetNumber - 1].getAttribute("state") || "visible";
  const flag = workbook.querySelector("workbookPr")?.getAttribute("date1904") ?? "0";
  if (!["0","1","false","true"].includes(flag)) throw Error("Unknown date system");
  // read-excel-file 6.0.3 handles '1' but not the equivalent 'true'.
  const shift = (flag === "true" || flag === "1") && !properties.epoch1904;
  const relations = xml(bytes, "xl/_rels/workbook.xml.rels");
  const target = [...relations.querySelectorAll("Relationship")]
    .find(node => node.getAttribute("Id") === selected.relationId)?.getAttribute("Target");
  const sheet = xml(bytes, target.startsWith("/") ? target.slice(1) : "xl/" + target);
  const formulas = new Map();
  const mark = (row, col) => {
    if (!formulas.has(row)) formulas.set(row, new Set());
    formulas.get(row).add(col);
  };
  for (const cell of sheet.querySelectorAll("sheetData c")) {
    const {row, col} = position(cell.getAttribute("r"));
    const kind = cell.getAttribute("t") || "n";
    const value = data[row]?.[col];
    if (value instanceof Date && kind === "n" && shift)
      data[row][col] = new Date(value.valueOf() + 1462 * 86400000);
    if (kind === "d" && value instanceof Date) {
      // Do not let Date silently roll an invalid ISO day into the next month.
      const iso = cell.querySelector("v")?.textContent.trim();
      if (iso) data[row][col] = iso.replace(/T00:00:00(?:\.0+)?Z?$/, "");
    }
    const formula = cell.querySelector("f");
    if (!formula) continue;
    mark(row, col);
    // Array/shared formulas can have just one anchor and many cached cells.
    const range = formula.getAttribute("ref");
    if (range?.includes(":")) {
      const [from, to] = range.split(":").map(position);
      for (let r = from.row; r <= to.row && r < data.length; r++)
        for (let c = from.col; c <= to.col && c < data[r].length; c++) mark(r, c);
    }
  }
  return {data, sheet:{name:selected.name, formulas, hidden:visibility !== "visible",
    ...hiddenCells(sheet,data)}, count:sheets.length};
}
