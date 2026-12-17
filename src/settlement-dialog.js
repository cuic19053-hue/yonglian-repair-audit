import demoBills from "../samples/模拟结算拆行.csv?raw";
import { centsOf, demoRepairs } from "./repair-audit.js";
import { money, rateEvidence } from "./repair-ledger.js";
import { detailsCsv } from "./repair-pack.js";
import { decimalText } from "./repair-kit.js";
import { fields, maxLines, emptyPlan, blankLine, readBills, billIndex, reconcile, settlementRecords } from "./repair-settlement.js";

const $ = key => document.getElementById("settle-"+key);
const example = (data,i) => data.example && data.repairs[i]?.source===demoRepairs[0].source;
function start(data,index) {
  if (!example(data,index)) return emptyPlan();
  return {...emptyPlan(),order:"WT-07 第 2 行",allowed:"2",receipt:"YS-07 第 4 行",received:"3",
    expected:"2",same:true,lines:readBills(demoBills,"模拟结算拆行.csv",data.repairs[index].asOf)};
}
function value(r) {
  return !r.gap ? "" : "涉及 ¥"+r.low+(r.low===r.high ? "" : " 至 ¥"+r.high);
}
function breakdown(r,u) {
  if (r.held) return "行字段相符 "+r.valid+" / "+r.rows.length+" · 未合计，待核 "+r.issues.length+" 处。"+r.issues.slice(1,4).join("。")+(r.issues.length>4?"。其余见下方明细和导出表。":"");
  const sum = r.rows.map(l=>l.qty).join(" + ");
  const equation = "结算 "+sum+" = "+r.total+" "+u+"，委托与验收取较小值 "+r.cap+" "+u+"。";
  if (!r.gap) return equation+"缺证 0 "+u+"。";
  return equation+"重叠缺口只计一次。"+(r.rows.every(l=>l.price===r.rows[0].price) ?
    r.gap+" × ¥"+decimalText(r.rows[0].price)+" = ¥"+r.low+"。" :
    "缺证的 "+r.gap+" "+u+" 按单价从低到高、从高到低分别取足，实际归属待核。");
}
export function settlementHandoff(data,add,code) {
  const owners = billIndex(data.settlements);
  for (const [key,plan] of Object.entries(data.settlements)) {
    const i = Number(key), row = data.repairs[i];
    const r = reconcile(data,i,plan,owners);
    add("扩展 · 结算核对","明细 "+(i+1)+" "+row.name+" · "+r.title,
      [code,row.source,r.rate?.source,"委托 "+plan.order+" × "+plan.allowed,"追加 "+(plan.change || "未列")+" × "+plan.extra,
        "验收 "+plan.receipt+" × "+plan.received,plan.lines.map(l=>l.bill+"#"+l.line).join("、"),
        breakdown(r,row.unit),value(r),"不计入核价差额"].filter(Boolean).join(" / "),
      r.action+"。请附本项结算 CSV 和原件。", r.state==="fit" ? 2 : 1);
  }
}

const keys = ["order","allowed","change","extra","receipt","received","expected"];
// Clearing a mistaken entry must also withdraw the associated handoff task.
const empty = plan => !plan.same && !plan.lines.length &&
  keys.every(k=>!plan[k].trim() || (k==="extra" && plan[k]==="0"));
export function bindSettlement({current,commit,download,node}) {
  const button = document.getElementById("open-settlement");
  const dialog = $("dialog"), list = $("lines"), scroll = dialog.querySelector(".st-scroll");
  const status = () => document.getElementById("workspace-status").textContent;
  let data,index,row,draft,result,dirty,request = 0;
  function preview() {
    const d = current(), i = d.selected;
    if (!d.repairs[i]) return;
    const saved = d.settlements[i];
    const demo = example(d,i);
    const r = saved || demo ? reconcile(d,i,saved || start(d,i)) : null;
    button.dataset.state = r?.state || "";
    const summary = r && !r.held ? "委托含追加 "+r.authorized+"　/　验收 "+r.received+"　/　结算 "+r.total : "";
    $("preview").textContent = r ? [demo?"模拟":"本项",r.rows.length+" 行",r.title].join(" · ") :
      d.audits[i].match ? "核对委托、验收与拆行数量" : "原行待核 · 可先留存结算依据";
    $("compare").textContent = summary;
    $("go").textContent = r ? "查看依据" : "开始核对";
  }
  function drawScale(r) {
    const max = Math.max(r.authorized || 0, r.received || 0, r.total || 0, 1);
    for (const [key,n] of Object.entries({order:r.allowed,extra:r.extra,received:r.received,covered:r.total-r.gap,missing:r.gap}))
      document.getElementById("st-"+key).style.width = ((n || 0)/max*100)+"%";
    for (const [key,n] of Object.entries({a:r.authorized,b:r.received,c:r.total}))
      document.getElementById("st-"+key).textContent = n==null ? "—" : n+" "+row.unit;
  }
  function update(changed=true) {
    if (changed) {
      dirty = true;
      $("save").dataset.dirty = "yes";
      $("status").textContent = "关闭时保存到本单";
      $("message").textContent = "";
    }
    result = reconcile(data,index,draft);
    $("export").disabled = empty(draft);
    $("save").disabled = empty(draft) && !data.settlements[index];
    if (changed && empty(draft)) $("status").textContent = data.settlements[index] ? "关闭时清除此项交接" : "尚无本项记录";
    const r = result;
    dialog.dataset.state = r.state;
    drawScale(r);
    $("title").textContent = r.title;
    $("value").textContent = value(r);
    $("why").textContent = r.action;
    const ready = !r.held && r.rate && r.rows.length && r.rows.every(l=>l.price===r.rows[0].price);
    $("warranty").disabled = !ready;
    $("warranty-note").textContent = ready ? "" : "请先核齐凭据，确认合同唯一且各行同价。";
    $("warranty").onclick = ready ? ()=>window.ylOpenTrial({
      qty:r.total,warranty:0,allowed:r.cap,actual:Number(r.rows[0].price),contract:Number(centsOf(r.rate.price))
    },"已带入结算数量、依据上限及单价。质保暂填 0 件，请凭单核定自费上限。") : null;
    $("math").textContent = breakdown(r,row.unit);
    $("jump").textContent = "↑ "+(r.held ? r.action : r.title);
    $("empty").hidden = !!r.rows.length;
    $("add").disabled = r.rows.length>=maxLines;
    for (const [i,l] of r.rows.entries()) {
      const card = list.children[i];
      card.dataset.issue = String(!!(l.problems.length || l.flags.length || !r.rate));
      const info = l.problems.length ? l.problems.join("，") : !r.rate ? "原行待核" :
        (l.flags.length ? l.flags.join("、") : "未超合同与最新报价")+
        " · "+l.qty+" × ¥"+decimalText(l.price)+" = ¥"+decimalText(BigInt(l.qty)*l.price);
      const line = draft.lines[i];
      card.querySelector("small").textContent = (line.source || "手录")+(line.edited ? " · 已改" : "");
      card.querySelector("b").textContent = info;
    }
  }
  function unscope() {
    draft.same = $("same").checked = false;
  }
  function drawLines() {
    list.replaceChildren(...draft.lines.map((l,i)=>{
      const group = node("div",null,"st-item");
      group.setAttribute("role","group");
      group.setAttribute("aria-label","结算第 "+(i+1)+" 条");
      const inputs = node("div",null,"st-grid");
      for (const [key,title] of Object.entries(fields)) {
        const label = node("label",key==="price"?"结算单价":title);
        const control = node(key==="tax"?"select":"input");
        if (key==="tax") {
          control.add(new Option("待核",""));
          for (const t of ["含税","未税"]) control.add(new Option(t,t));
          if (l.tax && !["含税","未税"].includes(l.tax)) control.add(new Option(l.tax,l.tax));
        } else {
          control.maxLength=120;
          if (["line","qty","price"].includes(key)) control.inputMode=key==="price"?"decimal":"numeric";
        }
        control.dataset.key = key;
        control.value = l[key];
        control.oninput = () => {
          l[key] = control.value;
          if (l.original) {
            const original = JSON.parse(l.original);
            l.edited = Object.keys(fields).some(k=>l[k]!==original[k]);
          }
          if (!["qty","price"].includes(key)) unscope();
          update();
        };
        label.append(control);
        inputs.append(label);
      }
      const remove = node("button","移除");
      remove.setAttribute("aria-label","移除第 "+(i+1)+" 条");
      remove.onclick = () => {
        if (!confirm("只移除第 "+(i+1)+" 条结算记录？应有行数不变。")) return;
        draft.lines.splice(i,1);
        unscope();
        drawLines();
        update();
        $("add").focus();
      };
      const desc = node("div",null,"st-line-info");
      desc.append(node("small"),node("b"),remove);
      group.append(inputs,desc);
      return group;
    }));
  }
  function fill() {
    for (const key of keys) $(key).value = draft[key];
    $("same").checked = draft.same;
    drawLines();
    update(false);
  }
  function save() {
    const plan = empty(draft) ? null : structuredClone(draft);
    if (!plan && !data.settlements[index]) return;
    if (dirty || !data.settlements[index] || document.getElementById("workspace-status").dataset.warning==="true") {
      commit(index,plan);
      data = current();
      preview();
    }
    $("save").disabled = !plan;
    dirty = false;
    delete $("save").dataset.dirty;
    $("status").textContent = status();
  }
  button.onclick = () => {
    data = current();
    index = data.selected;
    row = data.repairs[index];
    if (!row) return;
    const stored = data.settlements[index];
    draft = stored ? structuredClone(stored) : start(data,index);
    dirty = false;
    if (stored) delete $("save").dataset.dirty;
    else $("save").dataset.dirty = "new";
    $("message").textContent = "";
    $("status").textContent = stored ? status() : "未保存 · 仅供人工核对";
    $("reset").textContent = example(data,index)?"复位演练":"清空本项";
    $("heading").textContent = "结算核对　/　"+row.name;
    $("part").textContent = [data.example?"合成演练":"本单明细 "+(index+1),data.vehicle?.code,row.spec,row.unit,row.tax,row.asOf].filter(Boolean).join(" · ");
    fill();
    const {rate,ledger} = result;
    $("source").textContent = ["查原行","报价 "+(row.qty ?? "待核")+" "+row.unit+" × "+money(row.price),ledger.quote && "复报 "+money(ledger.price),
      rate?"合同 "+money(rate.price)+" / "+rate.unit:"缺少唯一合同行"].filter(Boolean).join(" · ");
    $("trace").textContent = [row.source,ledger.reference,rate && rateEvidence(row,rate,data.audits[index])].filter(Boolean).join(" / ");
    dialog.querySelector("details").open = false;
    dialog.showModal();
    scroll.scrollTop = 0;
  };
  for (const key of keys) $(key).oninput = () => {
    draft[key] = $(key).value;
    if (["order","receipt","change"].includes(key)) unscope();
    update();
  };
  $("same").onchange = () => { draft.same = $("same").checked; update(); };
  $("jump").onclick = () => { scroll.scrollTop = 0; $("close").focus({preventScroll:true}); };
  $("add").onclick = () => {
    if (draft.lines.length>=maxLines) return;
    draft.lines.push(blankLine());
    unscope();
    drawLines();
    update();
    list.lastElementChild.querySelector("input").focus();
  };
  $("template").onclick = () => {
    const line = Object.fromEntries(Object.values(fields).map(k=>[k,""]));
    download(new File([detailsCsv([{...line,币种:"CNY",核价基准日:row.asOf}])],"单项结算模板.csv",{type:"text/csv;charset=utf-8"}));
  };
  $("import").onclick = () => $("file").click();
  $("file").onchange = async () => {
    const file = $("file").files[0];
    $("file").value = "";
    if (!file) return;
    const token = ++request;
    try {
      if (file.size>256*1024) throw Error("请拆分为本项 256 KB 以内的 CSV。");
      const text = await file.text();
      if (!dialog.open || token!==request) return;
      const lines = readBills(text,file.name,row.asOf);
      if (draft.lines.length && !confirm("用 "+lines.length+" 条新记录替换本项结算行？委托与验收保留，请重新核实范围和行数。")) return;
      draft.lines = lines;
      draft.expected = $("expected").value = "";
      unscope();
      drawLines();
      update();
      $("expected").focus();
    } catch (err) {
      if (dialog.open && token===request) $("message").textContent = "未替换原记录。"+err.message;
    }
  };
  $("reset").onclick = () => {
    if (!confirm("替换本项结算输入？报价、复报和其他配件不变。")) return;
    request++;
    draft = start(data,index);
    fill();
    update();
    scroll.scrollTop = 0;
  };
  $("save").onclick = save;
  function close() {
    request++;
    if (dirty) save();
    dialog.close();
  }
  $("close").onclick = close;
  dialog.oncancel = e => { e.preventDefault(); close(); };
  $("export").onclick = () => {
    save();
    const rows = settlementRecords(current(),index,draft,result);
    download(new File([detailsCsv(rows)],"明细"+(index+1)+"-结算核对-"+current().reviewCode+".csv",{type:"text/csv;charset=utf-8"}));
  };
  return preview;
}
