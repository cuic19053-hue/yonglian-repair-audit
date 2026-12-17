import { sourcePrice, periodText, rateStatus, contractLabel } from "./repair-ledger.js";
import { taxBasis } from "./repair-audit.js";
import { icon } from "./repair-art.js";

// A screen page is a window into parsed rows of ONE source sheet. Its ordinal
// has no relationship to a PDF page number or a row's original physical line.
const pageSize = 4;
export function readPosition(row) {
  const raw = row?.source || "";
  const suffix = " · " + row?.hiddenEvidence;
  const source = row?.hiddenEvidence && raw.endsWith(suffix) ? raw.slice(0,-suffix.length) : raw;
  const photo = / · (?:手工录入|原图OCR[^·]* · [^·]+) · (草稿|照片)第\s*(\d+)\s*行$/u.exec(source);
  const line = / 第(\d+)行(?: · 单价 ([A-Z]+\d+))?$/u.exec(source);
  if (photo) return {sheet:source.slice(0,photo.index), number:photo[2], location:photo[1]+"第"+photo[2]+"行"};
  if (line) return {sheet:source.slice(0,line.index), number:line[1], location:"第"+line[1]+"行", cell:line[2]};
  return {sheet:source, number:"—", location:"行号待核"};
}

export function indexSheets(rows) {
  const groups = new Map(), positions = new Map();
  rows.forEach((row, index) => {
    const position = readPosition(row);
    const key = JSON.stringify([row.contractKey ?? "", position.sheet]);
    if (!groups.has(key)) groups.set(key, []);
    const group = groups.get(key);
    const entry = {row, index, position, group, page:Math.floor(group.length / pageSize)};
    group.push(entry);
    positions.set(row, entry);
  });
  return positions;
}

const textKey = value => String(value ?? "").trim().normalize("NFKC").replace(/\s+/gu, " ");
function aliasMatch(row, rate) {
  const name = textKey(row.name).toLowerCase();
  return textKey(rate.name).toLowerCase() !== name &&
    rate.aliases?.some(alias => textKey(alias).toLowerCase() === name);
}

export function fieldDifferences(row, candidate) {
  if (!candidate) return [];
  return [["spec","规格"],["unit","单位"],["tax","税口径"]].filter(([k]) => {
    const compare = k === "tax" ? taxBasis : textKey;
    const value = compare(row[k]);
    return !value || value !== compare(candidate[k]);
  });
}

const byId = id => document.getElementById(id);
const reducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const effects = new Map();
function stopEffect(element) {
  const player = effects.get(element);
  if (!player) return;
  effects.delete(element);
  player.cancel();
}
reducedMotion?.addEventListener("change", event => {
  if (event.matches) for (const element of effects.keys()) stopEffect(element);
});
function el(name, content, cls) {
  const node = document.createElement(name);
  if (content != null) node.textContent = content;
  if (cls) node.className = cls;
  return node;
}

// Listing animations here would force a style update during each table write
// and could cancel the connector's independent CSS positioning transition.
export function transition(element, frames, duration = 260) {
  if (!element?.animate) return;
  stopEffect(element);
  if (reducedMotion?.matches) return;
  const player = element.animate(frames, {duration, easing:"cubic-bezier(.22,.8,.22,1)"});
  effects.set(element,player);
  player.onfinish = player.oncancel = () => {
    if (effects.get(element)===player) effects.delete(element);
  };
}

function createPaper(side, open) {
  const quote = side === "quote", root = byId("desk-"+side);
  const name = quote ? "维修报价" : "合同价目";
  const head = el("header", null, "paper-head");
  const symbol = el("i", null, "paper-symbol");
  symbol.append(icon(side));
  const heading = el("div");
  const file = el("p", null, "paper-file");
  const title = el("h3",name+(quote ? "单" : "表"));
  heading.append(title, file);
  const openSource = el("button", null, "open-source");
  openSource.type = "button";
  openSource.onclick = open;
  head.append(symbol, heading, openSource);
  const body = el("div",null,"grid-window");
  const table = el("table",null,"ledger-table");
  table.setAttribute("aria-label",name+"原行摘录");
  const labels = table.createTHead().insertRow();
  ["行号","配件名称","规格",quote ? "数量" : "单位","单价"].forEach(name => {
    const th = el("th",name);
    th.scope = "col";
    labels.append(th);
  });
  const rows = table.createTBody();
  const empty = el("div",null,"empty-paper");
  empty.append(icon("search"), el("strong","没有对应的合同原行"),el("p","请补充适用的合同页或核对配件名称"));
  body.append(table,empty);
  const foot = el("footer",null,"paper-foot");
  const locate = el("button",null,"paper-locate");
  locate.type = "button";
  const pageNav = el("div",null,"paper-pages");
  const count = el("span");
  const controls = ["left","right"].map((glyph,i) => {
    const button = el("button");
    button.type = "button";
    button.title = name+(i===0?"上一页":"下一页");
    button.setAttribute("aria-label",button.title);
    button.append(icon(glyph));
    return button;
  });
  pageNav.append(controls[0],count,controls[1]);
  const status = el("span",null,"paper-status");
  foot.append(locate,status,pageNav);
  root.append(head,body,foot);
  return {root,file,title,openSource,table,rows,empty,locate,status,pageNav,count,controls,
    tab:byId("tab-"+side),target:null,page:0,side,quote};
}

export function createEvidenceDesk({select, openPhoto, openCatalog, showProof}) {
  const board = byId("desk-docs"), link = byId("recenter"), live = byId("desk-location");
  let quoteIndex, rateIndex, context, pick = 0, differences = [];
  const left = createPaper("quote",() => context.photo ? openPhoto() : showProof("repair-row"));
  const right = createPaper("rate",() => openCatalog(candidate()));
  const both = [left,right];
  const narrow = matchMedia("(max-width: 1000px)");
  const bridge = document.createElementNS("http://www.w3.org/2000/svg","svg");
  bridge.setAttribute("aria-hidden","true");
  bridge.classList.add("row-wire");
  const path = document.createElementNS(bridge.namespaceURI,"path");
  bridge.append(path);
  board.append(bridge);
  // Anchor the wire to layout positions, not to temporary slide transforms.
  // Defer the measurement once so repeated selection cannot draw a stale pair.
  let geometryFrame;
  function alignRows() {
    cancelAnimationFrame(geometryFrame);
    geometryFrame = requestAnimationFrame(() => {
      if (narrow.matches || !context || !board.offsetWidth) return;
      const boardTop = board.getBoundingClientRect().top;
      const heights = both.map(paper => {
        const row = paper.rows.querySelector('[aria-current="true"]');
        // A moving tbody becomes the row's offsetParent. Measure the delta
        // from its first row so that the thead is always counted exactly once.
        return row ? paper.table.getBoundingClientRect().top - boardTop +
          paper.table.tHead.offsetHeight + (row.offsetTop-paper.rows.rows[0].offsetTop) + row.offsetHeight/2 : null;
      });
      const [a,b] = heights;
      const middle = a!=null && b!=null ? (a+b)/2 : (a ?? b ?? board.offsetHeight/2);
      link.style.top = (middle-link.offsetHeight/2)+"px";
      if (a==null || b==null || Math.abs(a-b)<2) {
        path.removeAttribute("d");
        return;
      }
      const gap = right.root.offsetLeft - left.root.offsetLeft - left.root.offsetWidth;
      bridge.style.left = (left.root.offsetLeft+left.root.offsetWidth)+"px";
      bridge.style.width = gap+"px";
      path.setAttribute("d","M0 "+a+" C"+gap+" "+a+" 0 "+b+" "+gap+" "+b);
      path.style.stroke = link.dataset.glyph==="issue" ? "#d79634" : "#699af5";
    });
  }
  new ResizeObserver(alignRows).observe(board);
  narrow.addEventListener("change",alignRows);
  const chooser = el("div",null,"rate-chooser");
  const info = el("span");
  const choices = el("select");
  choices.setAttribute("aria-label","查看合同候选原行");
  const matchedRow = el("button","回到匹配行");
  matchedRow.type = "button";
  chooser.append(info,choices,matchedRow);
  board.after(chooser);
  const candidate = () => context?.rates[pick];
  const label = paper => paper.target?.position.location ?? "无原行";
  const trail = byId("trace-bar");
  // At the reply form the last few lines of a sheet may still be visible.
  // Show the row identity once its headers and most of its rows have gone.
  new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    trail.hidden = !entry.boundingClientRect.width || entry.boundingClientRect.top>=0 || entry.intersectionRatio>=.45;
  },{threshold:[0,.45]}).observe(board);
  for (const p of both) {
    byId("trace-"+p.side).onclick = () => {
      if (narrow.matches) switchTo(p,true);
      focusTargets(true);
      if (!narrow.matches) p.locate.focus({preventScroll:true});
      byId("audit-proof").scrollIntoView({block:"start"});
    };
  }
  function switchTo(paper, focus) {
    board.dataset.side = paper.side;
    for (const p of both) {
      p.tab.setAttribute("aria-selected",String(p===paper));
      p.tab.tabIndex = p===paper ? 0 : -1;
    }
    if (focus) paper.tab.focus({preventScroll:true});
    if (narrow.matches) reveal(paper,0);
  }
  function updatePanelSemantics() {
    for (const p of both) {
      if (narrow.matches) {
        p.root.setAttribute("role","tabpanel");
        p.root.setAttribute("aria-labelledby",p.tab.id);
      } else {
        p.root.removeAttribute("role");
        p.root.removeAttribute("aria-labelledby");
      }
    }
  }
  updatePanelSemantics();
  narrow.addEventListener("change",updatePanelSemantics);

  function markLink() {
    const show = left.target && right.target && left.target.page===left.page && right.target.page===right.page;
    byId("calc-basis").dataset.browsing = String(both.some(p=>p.target && p.page!==p.target.page));
    link.dataset.joined = String(Boolean(show));
    const glyph = !show ? "pin" : context.result.match===candidate() ? "link" : "issue";
    link.classList.toggle("candidate-link", glyph==="issue");
    if (link.dataset.glyph !== glyph) {
      link.replaceChildren(icon(glyph));
      link.dataset.glyph = glyph;
    }
    const labelText = "报价"+label(left)+" · 合同"+label(right);
    byId("trace-part").textContent = context.row.name || "配件待核";
    byId("trace-part").title = [context.row.name,context.row.spec,context.row.unit].filter(Boolean).join(" · ");
    byId("trace-quote").textContent = "报价 "+label(left);
    byId("trace-rate").textContent = right.target
      ? (context.result.match===candidate() ? "合同 " : "候选 ")+label(right)
      : "无合同行";
    byId("trace-rate").disabled = !right.target;
    byId("trace-rate").dataset.candidate = String(!context.result.match || context.result.match!==candidate());
    const target = show ? " · "+rateStatus(context.row,candidate(),context.result) : "";
    live.textContent = context.row.name+" · "+labelText+target;
    link.title = labelText+target+"，重新定位";
    alignRows();
  }

  function reveal(paper, direction) {
    if (direction) transition(paper.rows,[
      {transform:"translateY("+(direction>0 ? 13 : -13)+"px)",opacity:.45},
      {transform:"none",opacity:1}
    ]);
    const active = paper.rows.querySelector('[aria-current="true"]');
    if (!active) return;
    const shade = paper.root.dataset.kind==="pending" ? "#ffd67d" : paper.quote ? "#9fc6ff" : "#8ae2cc";
    transition(active, [{backgroundColor:shade},{backgroundColor:"var(--wash)"}],550);
  }

  function draw(paper, page, signal = false) {
    const {target,quote,side} = paper;
    const {row, result} = context;
    const matched = result.match && result.match===candidate();
    const pending = !matched;
    const group = target?.group ?? [];
    const length = Math.ceil(group.length/pageSize);
    const direction = Math.sign(page-paper.page);
    paper.page = page;
    const here = target && page===target.page;
    paper.root.dataset.kind = !here ? "browsing" : pending ? "pending" : side;
    const tabText = paper.tab.querySelector("span");
    tabText.textContent = label(paper);
    paper.openSource.replaceChildren(icon(quote && context.photo ? "photo" : quote ? "view" : "list"),
      document.createTextNode(quote ? context.photo ? "看原图" : "看依据" : "查价目"));
    paper.openSource.title = quote ? context.photo ? "放大当前维修单原图" : "核对本行原始依据" : "在完整价目中定位当前依据";
    const item = target?.row;
    const file = target?.position.sheet;
    const fileTitle = context.demo ? quote ? "模拟维修单" : "模拟合同" : file || "来源待补";
    paper.file.textContent = !here && target ? "浏览中 · "+fileTitle : quote
      ? [fileTitle, item?.photo && (item.ocr ? "照片校订表" : "手录"), item?.asOf, item?.tax].filter(Boolean).join(" · ")
      : !item ? "未匹配" : [contractLabel(item), fileTitle, item.tax].filter(Boolean).join(" · ");
    paper.file.title = here ? item.source : file || "";
    paper.table.hidden = !target;
    paper.empty.hidden = Boolean(target);
    paper.locate.hidden = !target;
    paper.status.textContent = !target ? "未计入差额" : !here ? "浏览中" : quote
      ? item.photo ? item.ocr ? "OCR 单价原读 "+(item.ocr.values?.price || "空") : "手工录入" : "报价原行"
      : matched && aliasMatch(row,item) ? "按别名匹配" : rateStatus(row,item,result);
    paper.status.title = quote ? paper.file.title : item ? periodText(item) : "";
    paper.locate.replaceChildren(icon("pin"), document.createTextNode(
      (here?"已定位":"回到") + " " + label(paper) + (target?.position.cell ? " · "+target.position.cell : "")));
    paper.locate.title = target?.row.source || "";
    paper.pageNav.hidden = length<2;
    paper.count.textContent = "预览 "+(page+1)+" / "+length;
    paper.count.title = "当前工作表每 "+pageSize+" 行一屏，按原行号核对";
    paper.controls[0].disabled = !page;
    paper.controls[1].disabled = page+1>=length;
    const fragment = document.createDocumentFragment();
    for (const entry of group.slice(page*pageSize,(page+1)*pageSize)) {
      const {row:r,position} = entry;
      const tr = el("tr");
      const current = entry===target;
      if (current) tr.setAttribute("aria-current","true");
      const price = sourcePrice(r);
      if (price.length>=9) tr.className="wide-price";
      tr.title = [r.source,r.name,r.spec,r.unit,price,quote ? "" : contractLabel(r)].filter(Boolean).join(" · ");
      const th = el("th",position.number);
      th.scope = "row";
      tr.append(th);
      for (const [key, text] of [["name",r.name],["spec",r.spec],["unit",quote ?
        [r.qty ?? "待核", r.unit].filter(Boolean).join(" ") : r.unit],["price",price]]) {
        const td = el("td",text || "待核");
        if (current && differences.some(([k])=>k===key)) td.className = "field-diff";
        if (key==="name") {
          const part = el(quote ? "button" : "span",text || "配件待核","paper-part");
          if (quote) {
            part.type = "button";
            part.setAttribute("aria-label","选择报价"+position.location+" "+part.textContent);
          }
          td.replaceChildren(part);
        }
        tr.append(td);
      }
      if (quote) tr.onclick = () => select(entry.index);
      fragment.append(tr);
    }
    stopEffect(paper.rows);
    stopEffect(paper.rows.querySelector('[aria-current="true"]'));
    paper.rows.replaceChildren(fragment);
    paper.table.classList.toggle("wide-amounts",!!paper.rows.querySelector(".wide-price"));
    if (signal) reveal(paper,direction);
  }

  function focusTargets(signal) {
    const rate = candidate();
    differences = fieldDifferences(context.row,rate);
    left.target = quoteIndex.get(context.row);
    right.target = rateIndex.get(rate);
    for (const p of both) draw(p,p.target?.page ?? 0,signal);
    markLink();
    if (signal) transition(link,[{transform:"scale(.82)"},{transform:"scale(1.08)",offset:.6},{transform:"scale(1)"}],360);
    const reason = byId("difference-key");
    reason.hidden = !differences.length;
    reason.textContent = differences.map(([key,name]) => name+" · 报价 "+(context.row[key]||"待补")+
      " / 合同 "+(rate[key]||"待补")).join("　");
    const match = context.result.match;
    const alternate = Boolean(match && rate!==match);
    matchedRow.hidden = !alternate;
    const basis = alternate && [contractLabel(match),rateIndex.get(match).position.location,
      sourcePrice(match)].filter(Boolean).join(" ");
    info.textContent = rate ? [rateStatus(context.row,rate,context.result),periodText(rate),
      alternate ? "仅查看排除行，复算仍按 "+basis : ""
    ].filter(Boolean).join(" · ") : "";
    chooser.hidden = context.rates.length < 2;
  }

  // Re-selecting the part is a return to the basis used for calculation.
  // For unresolved rows, keep the candidate the reviewer was inspecting.
  function jump() {
    if (!context) return;
    if (context.result.match && pick) {
      pick = 0;
      choices.value = "0";
    }
    focusTargets(true);
  }
  matchedRow.onclick = () => {
    jump();
    if (narrow.matches) switchTo(right,true);
    else right.locate.focus({preventScroll:true});
    board.scrollIntoView({block:"nearest"});
  };
  choices.onchange = () => {
    pick = Number(choices.value);
    if (narrow.matches) switchTo(right,false);
    focusTargets(true);
  };
  link.onclick = () => focusTargets(true);
  for (const paper of both) {
    paper.locate.onclick = () => focusTargets(true);
    paper.controls.forEach((button,i) => button.onclick = () => {
      if (button.disabled) return;
      draw(paper,paper.page+(i===0?-1:1),true);
      markLink();
      if (button.disabled && document.activeElement!==paper.locate)
        paper.controls[1-i].focus({preventScroll:true});
    });
    paper.tab.onclick = () => switchTo(paper,true);
    paper.tab.onkeydown = event => {
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
      event.preventDefault();
      switchTo(event.key==="Home" ? left : event.key==="End" ? right : paper===left ? right : left,true);
    };
  }
  return {
    reset(repairs,catalog) {
      context = null;
      left.target = right.target = null;
      quoteIndex = indexSheets(repairs);
      rateIndex = indexSheets(catalog);
      switchTo(left,false);
    },
    show(row,result,photo,demo) {
      const same = context?.row===row;
      if (same && context.photo===photo) return;
      const rates = result.match ? [result.match,...result.candidates.filter(r=>r!==result.match)] : result.candidates;
      context = {row,result,photo,demo,rates};
      pick = 0;
      choices.replaceChildren(...(rates.length < 2 ? [] : rates.map((rate,i) => {
        const pos = rateIndex.get(rate).position;
        const status = rateStatus(row,rate,result);
        return new Option((i+1)+" / "+rates.length+"　"+status+" · "+
          [contractLabel(rate),pos.sheet,pos.location].filter(Boolean).join(" · "), String(i));
      })));
      focusTargets(!same);
    },
    jump,
  };
}

