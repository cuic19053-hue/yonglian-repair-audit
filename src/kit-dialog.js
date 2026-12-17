import Papa from "papaparse";
import sampleQuotes from "../samples/模拟套件-报价.csv?raw";
import sampleRates from "../samples/模拟套件-价目.csv?raw";
import { auditRepair, parseRepairTable, parseContractTable } from "./repair-audit.js";
import { contractLabel, periodText, sourcePrice } from "./repair-ledger.js";
import { auditKit, blankPart, decimalText, kitDraft, kitExport } from "./repair-kit.js";

// Only the built-in demo uses the side-by-side practice files. An applied
// import always references its own immutable rows, even if no kit is present.
const csvRows = text => Papa.parse(text, {delimiter:",",skipEmptyLines:true}).data;
const repairs = parseRepairTable(csvRows(sampleQuotes),"模拟套件-报价.csv");
const catalog = parseContractTable(csvRows(sampleRates),"模拟套件-价目.csv");
const sample = {example:true, repairs, catalog, audits:auditRepair(repairs,catalog)};
const cash = n => n == null ? "—" : (n > 0n ? "+" : "") + decimalText(n) + " 元";
const amount = n => n == null ? "—" : decimalText(n) + " 元";
const verdict = r => r.delta == null ? "暂不可核价 · " + r.issues.join("，") :
  "首报" + (r.delta === 0n ? "与套价持平" : r.delta > 0n ? "高于套价 " + amount(r.delta) : "低于套价 " + amount(-r.delta));
const stats = r => "可核 " + r.ok + "/" + r.rows.length + " 行 · 缺独立引用 " + (r.gap ?? "待核") + " · 重复多引 " + r.dup;
const refText = row => [row.source, row.asOf, row.tax, row.supplement].filter(Boolean).join(" · ");
const rateText = rate => [rate.source, contractLabel(rate), periodText(rate), rate.tax, rate.supplement].filter(Boolean).join(" · ");

export function kitHandoff(review, add, code) {
  const plan = review.kitPlan;
  const r = auditKit(plan,plan.example ? sample : review);
  const problems = r.rows.flatMap(({row,reasons,replyIssue},i) => {
    const why = [...reasons,replyIssue].filter(Boolean);
    return why.length ? [(row?.source || "清单行 " + (i+1)) + " " + why.join("、")] : [];
  });
  add("扩展 · 套件试算", (plan.example ? "独立合成演练 · " : "") + verdict(r),
    [code, r.rate && rateText(r.rate), stats(r), plan.basis, plan.reply, "复报减首报 " + cash(r.change),
      ...problems, "试算未计入全单，差额不等于节省"].filter(Boolean).join(" / "),
    "核价岗复核清单与原件，按套件试算 CSV 逐行核对。", problems.length || r.delta == null ? 1 : 2);
}

export function bindKit({current, savePlan, locate, download}) {
  const $ = id => document.getElementById("kit-" + id);
  const dialog = $("dialog"), lines = $("lines"), save = $("save");
  let data, draft, result;
  const fields = ["rate","sets","expected","basis","reply"];
  function fillOptions(select, items, prompt, label) {
    select.replaceChildren(new Option(prompt,""));
    items.forEach((row,i) => {
      const text = label(row,i);
      if (text) select.add(new Option(text,String(i)));
    });
  }
  function update(changed = true) {
    if (changed) {
      save.dataset.dirty = "1";
      $("status").textContent = "有更改 · 关闭时保存试算";
    }
    const r = result = auditKit(draft,data);
    $("verdict").textContent = verdict(r);
    $("verdict").parentElement.dataset.state = r.delta == null ? "hold" : r.delta > 0n ? "over" : "within";
    $("metrics").replaceChildren(...[
      ["合同合计",amount(r.base)],["散件首报",amount(r.total)],["散件复报",amount(r.revised)],
      ["复报减合同",cash(r.after)],["复报减首报",cash(r.change)]
    ].map(([title,value]) => {
      const box = document.createElement("div"), number = document.createElement("b");
      number.textContent = value;
      box.append(title,number);
      return box;
    }));
    $("baseline").textContent = "错误示范　Σ［（件价 − 套价）× 报价件数］= " + cash(r.naive)
      + "。每件都扣整套价，不能据此判断。";
    const pending = r.rows.findIndex(row => row.replyIssue);
    $("explain").textContent = r.delta == null ? stats(r) :
      "首报 " + decimalText(r.total) + " − 合同 " + decimalText(r.base) + " = " + cash(r.delta) +
      (pending < 0 ? " · 差额不等于节省" : " · 第 " + (pending+1) + " 行" + r.rows[pending].replyIssue + "，暂停复报汇总");
    $("source").textContent = r.rate ? rateText(r.rate) + " · " + draft.sets + " 套 × " + sourcePrice(r.rate)
      : data.catalog.some(x=>x.unit==="套") ? "选择清单对应的套件版本，不自动取最低价。" : "本单没有按套计价的合同行，请先导入对应价目。";
    $("counts").textContent = stats(r);
    r.rows.forEach(({row,need,first,later,reasons,replyIssue},i) => {
      const card = lines.children[i];
      card.dataset.blocked = String(!!reasons.length);
      card.querySelector(".kit-ref span").textContent = row ?
        refText(row) + " · 应报 " + (need ?? "—") + " 件，原报 " + (row.qty ?? "—") + (row.unit || "单位待补") + " × " + sourcePrice(row)
        : "按清单选择对应报价，原行内容只读";
      card.querySelector(".kit-ref button").hidden = !row || data.example;
      const label = reasons.length ? "暂不可核价 · " + reasons.join("，") : "可核价";
      const change = !reasons.length && !replyIssue ? " · 变化 " + cash(later-first) : "";
      card.querySelector(".kit-line-result").textContent = label + "　首报 " + amount(first) + " · 复报 " + (replyIssue || amount(later)) + change;
    });
  }
  function input(target, obj, key) {
    const select = target.tagName === "SELECT";
    target.value = obj[key] ?? "";
    target[select ? "onchange" : "oninput"] = () => {
      const value = select ? target.value === "" ? null : Number(target.value) : target.value;
      // A new original must not inherit a price manually transcribed for another row.
      if (key === "index" && value !== obj.index) {
        obj.revised = "";
        target.closest(".kit-row").querySelector('[data-field="revised"]').value = "";
      }
      if (key === "rate" && obj.rate !== null && obj.rate !== value) {
        obj.basis = "";
        $("basis").value = "";
      }
      obj[key] = value;
      update();
    };
  }
  function drawRows() {
    lines.replaceChildren(...draft.parts.map((part,i) => {
      const card = $("row").content.firstElementChild.cloneNode(true);
      const select = card.querySelector("select");
      fillOptions(select,data.repairs,"选择散件原行",(row,j) =>
        (j+1) + " · " + [row.name,row.spec || "缺规格",row.unit].join(" / "));
      for (const field of card.querySelectorAll("[data-field]")) input(field,part,field.dataset.field);
      const remove = card.querySelector(".kit-remove");
      remove.disabled = draft.parts.length === 1;
      remove.onclick = () => { draft.parts.splice(i,1); drawRows(); update(); };
      card.querySelector(".kit-ref button").onclick = () => {
        commit();
        dialog.close();
        locate(part.index);
      };
      return card;
    }));
  }
  function fill() {
    for (const key of fields) input($(key),draft,key);
    drawRows();
    update(false);
  }
  function commit() {
    delete save.dataset.dirty;
    savePlan(structuredClone(draft));
    $("status").textContent = document.getElementById("workspace-status").textContent;
  }
  document.getElementById("open-kit").onclick = () => {
    const context = current();
    data = context.example ? sample : context;
    draft = context.kitPlan ? structuredClone(context.kitPlan) : {...kitDraft(data.example),example:data.example};
    $("context").textContent = data.example ? "独立合成演练 · 导入单据后改用本单原行" : "当前单据 · " + data.documentLabel;
    $("reset").textContent = data.example ? "恢复合成样例" : "重填清单";
    fillOptions($("rate"),data.catalog,"选择合同套件",r => r.unit === "套" &&
      [r.name,r.spec,contractLabel(r),sourcePrice(r)+"/套"].filter(Boolean).join(" · "));
    delete save.dataset.dirty;
    $("status").textContent = context.kitPlan ? document.getElementById("workspace-status").textContent : "试算独立保存，不改原单";
    fill();
    dialog.showModal();
    dialog.querySelector(".kit-body").scrollTop = 0;
  };
  $("add").onclick = () => {
    draft.parts.push(blankPart());
    drawRows();
    update();
    lines.lastElementChild.querySelector("select").focus();
  };
  $("reset").onclick = () => {
    if (!confirm("替换本次试算输入？原合同与报价不变。")) return;
    draft = {...kitDraft(data.example),example:data.example};
    fill();
    update();
  };
  save.onclick = commit;
  $("close").onclick = () => dialog.close();
  dialog.onclose = () => { if (save.dataset.dirty) commit(); };
  $("export").onclick = () => {
    if (save.dataset.dirty || !current().kitPlan) commit();
    const records = kitExport(draft,{...data,reviewCode:current().reviewCode},result);
    const csv = Papa.unparse(records,{escapeFormulae:/^[\s\uFEFF]*[=+@＝＋－＠]|^[\s\uFEFF]*-(?!\d+\.\d\d$)|^[\t\r\n]/u});
    download(new File(["\uFEFF",csv],(data.example ? "合成演练-" : "") + "套件试算-复核.csv",{type:"text/csv;charset=utf-8"}));
  };
}
