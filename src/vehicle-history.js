import Papa from "papaparse";
import { parseRepairTable } from "./repair-audit.js";

export const demoVehicle = { code: "示范车07", date: "2026-11-24", demo: true };
const priorDate = "2026-10-12";
const priorFile = "模拟维修单-示范车07-" + priorDate + ".csv";
const priorTable = [
  ["配件名称", "规格", "单位", "数量", "维修单价", "车辆编号", "维修单日期"],
  ["车辆启动蓄电池", "12V 60Ah", "块", 1, 470, demoVehicle.code, priorDate],
  ["机油滤芯", "OF-10", "只", 1, 65, demoVehicle.code, priorDate],
];

export function vehicleCode(value) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, "").toUpperCase();
}
const archivePrefix = code => "车档〔" + code + "〕 ";
export function archiveLabel(vehicle, ref, label) {
  return vehicle && !vehicle.demo && ref
    ? archivePrefix(vehicle.code) + vehicle.date + " " + ref.id + " " + label
    : label;
}

// Find distinct repair originals across saved versions, including after restoring an older workspace.
async function priorDocuments(store, vehicle, currentId) {
  const query = archivePrefix(vehicle.code);
  const found = new Map();
  let before;
  for (;;) {
    const page = await store.history({ query, before, limit: 100 });
    for (const entry of page) {
      if (!entry.label.startsWith(query)) continue;
      const [date, id] = entry.label.slice(query.length).split(" ", 2);
      if (date > vehicle.date || !/^[a-f0-9]{64}$/.test(id) || (id === currentId && date === vehicle.date)) continue;
      const key = date + "/" + id;
      if (!found.has(key)) found.set(key, { date, revision: entry.revision });
    }
    if (page.length < 100) break;
    before = page.at(-1).revision;
  }
  return [...found.values()].sort((a, b) => b.date.localeCompare(a.date) || b.revision - a.revision);
}

export function bindVehicleHistory({ current, sourcePrice, download, node, database }) {
  const dialog = document.getElementById("vehicle-history");
  const list = document.getElementById("vehicle-records");
  const message = document.getElementById("vehicle-message");
  let request = 0;

  function display(document, chosen) {
    const article = node("article");
    const matching = row => row.name === chosen.name && row.spec === chosen.spec && row.unit === chosen.unit;
    const rows = [...document.rows].sort((a, b) => Number(matching(b)) - Number(matching(a)));
    article.append(node("h3", document.date), node("p", document.name));
    const items = node("ul");
    for (const row of rows) {
      const li = node("li");
      if (matching(row)) li.append(node("small", "同配件同规格"));
      li.append(node("strong", [row.name, row.spec].filter(Boolean).join(" · ")),
        node("span", `${row.qty ?? "待核"} ${row.unit} · 报价 ${sourcePrice(row)} / ${row.unit}`),
        node("small", row.source));
      items.append(li);
    }
    const original = node("button", "下载这张维修原单");
    original.type = "button";
    original.onclick = async () => {
      original.disabled = true;
      try { download(await document.getOriginal()); }
      catch { message.textContent = "原件读取失败，请再点一次下载。"; }
      finally { original.disabled = false; }
    };
    article.append(items, original);
    list.append(article);
  }

  async function open() {
    const { vehicle, ref, row } = current();
    if (!vehicle || !row) return;
    const ticket = ++request;
    const active = () => dialog.open && ticket === request;
    list.replaceChildren();
    document.getElementById("vehicle-context").textContent =
      `${vehicle.code} · 本单 ${vehicle.date} · ${row.name}（${row.spec || "规格待核"}）`;
    if (!dialog.open) dialog.showModal();
    message.textContent = "正在读取本车维修单…";
    try {
      if (vehicle.demo) {
        display({ date: priorDate, name: priorFile, rows: parseRepairTable(priorTable, priorFile),
          getOriginal: () => new File(["\uFEFF" + Papa.unparse(priorTable)], priorFile, { type: "text/csv;charset=utf-8" }) }, row);
        message.textContent = "1 张往期模拟单，金额取自当次维修报价。";
        return;
      }
      const store = await database();
      const docs = await priorDocuments(store, vehicle, ref?.id);
      if (!active()) return;
      for (const item of docs) {
        const snapshot = await store.readRevision(item.revision);
        if (!active()) return;
        const source = snapshot.originals?.repair;
        if (!source || snapshot.vehicle?.code !== vehicle.code || snapshot.vehicle.date !== item.date) continue;
        display({ date: item.date, name: source.name, rows: snapshot.repairRows,
          getOriginal: () => store.getFile(source) }, row);
      }
      message.textContent = list.childElementCount
        ? `共 ${list.childElementCount} 张往期维修单，金额取自当次维修报价。`
        : "截至本单日期，当前工作区尚无这辆车的其他维修单。导入往期单据时填写同一车辆编号即可关联。";
    } catch {
      if (active()) message.textContent = "维修记录读取失败，请关闭后重试。";
    }
  }
  document.getElementById("open-vehicle").onclick = open;
  document.getElementById("vehicle-close").onclick = () => dialog.close();
  dialog.onclose = () => { request++; };
}
