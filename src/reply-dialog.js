import { requestRows, createRequest, inspectReplies, applyReplies } from "./repair-replies.js";
import { responseText } from "./repair-ledger.js";
import "./reply-dialog.css";

export function bindReplies({current, save, saveChange, download, archive, retrieve, node, rerender}) {
  const $ = id => document.getElementById(id);
  const dialog = $("reply-dialog");
  const preview = $("reply-preview"), message = $("reply-message"), fileInput = $("reply-file");
  const exportButton = $("download-request"), apply = $("reply-apply"), reset = $("reply-reset");
  const all = $("reply-all"), close = $("close-replies"), read = $("read-replies");
  let busy = false, file = null, entries = [], ticket = 0;
  const selected = () => [...preview.querySelectorAll("input:checked")].map(input=>entries[Number(input.value)]);

  function update() {
    const count = selected().length;
    const available = preview.querySelectorAll("input").length;
    all.checked = count > 0 && count === available;
    all.indeterminate = count > 0 && count !== available;
    all.disabled = busy || !available;
    exportButton.disabled = apply.disabled = busy || !count;
    exportButton.textContent = "下载回填表（" + count + " 行）";
    apply.textContent = "登记勾选行（" + count + "）";
    close.disabled = reset.disabled = read.disabled = busy;
    preview.inert = busy;
  }
  function render(items, source) {
    entries = items;
    file = source;
    exportButton.hidden = Boolean(file);
    reset.hidden = apply.hidden = !file;
    const cards = entries.map((entry,index)=>{
      const card = node("label");
      const div = node("div");
      const problem = entry.error || entry.empty;
      if (!problem) {
        const input = node("input");
        input.type = "checkbox";
        input.checked = true;
        input.value = String(index);
        input.onchange = update;
        card.append(input);
      }
      if (file) {
        card.dataset.state = entry.error ? "error" : entry.empty ? "empty" : "valid";
        div.append(node("strong", "第" + entry.line + "行 · " + entry.label),
          node("p",entry.error || (entry.empty ? "未填写，跳过" : entry.info)));
      } else {
        const [number,name,spec,unit,qty,tax,task] = entry.values;
        div.append(node("strong", "明细 " + number + " · " + name),
          node("p",[spec,qty + " " + unit,tax,task].join(" · ")));
      }
      card.append(div);
      return card;
    });
    preview.replaceChildren(...cards);
    const valid = items.filter(e=>e.key && !e.empty && !e.error).length;
    const errors = items.filter(e=>e.error).length;
    message.textContent = file
      ? file.name + " · 可登记 " + valid + " 行，需修正 " + errors + " 行，空白 " + (items.length-valid-errors) + " 行。确认后保存回函原件与所选记录。"
      : entries.length ? "可选择 " + entries.length + " 行。仅导出勾选项。" : "当前没有待回填的异常行。";
    update();
    dialog.querySelector(".reply-body").scrollTop = 0;
  }

  function start() {
    ticket++;
    render(requestRows(current()), null);
  }
  $("open-replies").onclick = () => {
    if (!dialog.open) dialog.showModal();
    start();
  };
  reset.onclick = start;
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => { ticket++; file = null; entries = []; preview.replaceChildren(); };
  all.onchange = () => {
    for (const input of preview.querySelectorAll("input")) input.checked = all.checked;
    update();
  };
  exportButton.onclick = () => {
    const state = current();
    const csv = createRequest(state, new Set(selected().map(item=>item.i)));
    save("生成补证与复报回填表");
    download(new File([csv], "车辆维修回填表.csv", {type:"text/csv;charset=utf-8"}));
    message.textContent = "已生成回填表。请留在同一工作区回填，并在离页前确认进度已保存。";
  };
  read.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const incoming = fileInput.files[0];
    fileInput.value = "";
    if (!incoming || busy) return;
    const id = ++ticket;
    // Discard any earlier preview before reading a replacement, even if it fails.
    render([], null);
    message.textContent = "正在读取回填表…";
    try {
      if (!/\.csv$/i.test(incoming.name) || !incoming.size || incoming.size>8*1024*1024)
        throw Error("请选择 8 MiB 以内的非空 CSV。");
      const bytes = await incoming.arrayBuffer();
      if (!dialog.open || ticket !== id) return;
      const csv = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
      render(inspectReplies(current(),csv,incoming.name), incoming);
    } catch (error) {
      if (ticket !== id) return;
      start();
      message.textContent = error instanceof TypeError ? "请另存为 UTF-8 编码后重试。" : error.message;
    }
  };
  apply.onclick = async () => {
    const rows = selected();
    if (busy || !file || !rows.length) return;
    busy = true;
    update();
    message.textContent = "正在保存回函原件…";
    try {
      const ref = await archive(file);
      applyReplies(current(),rows,ref);
      rerender(rows[0].i);
      saveChange("登记回填表 " + rows.length + " 行 · " + file.name);
      start();
      message.textContent = "已登记 " + rows.length + " 行，未勾选或异常行未变。处置仍须人工核实，请检查工作区保存状态。";
    } catch (error) {
      message.textContent = "未登记，" + error.message + " 可重试或重新读取。";
    } finally {
      busy = false;
      update();
    }
  };

  return function showResponses(record) {
    const host = $("response-evidence");
    host.hidden = !record?.responses?.length;
    host.replaceChildren();
    for (const entry of record?.responses ?? []) {
      const row = node("div");
      row.append(node("p",responseText(entry)));
      if (entry.ref) {
        const button = node("button","下载回函原件");
        const status = node("span");
        button.type = "button";
        button.onclick = async () => {
          button.disabled = true;
          try { download(await retrieve(entry.ref)); status.textContent = ""; }
          catch { status.textContent = "原件读取失败，请重试。"; }
          finally { button.disabled = false; }
        };
        row.append(button,status);
      } else row.append(node("span","回函原件未存档"));
      host.append(row);
    }
  };
}
