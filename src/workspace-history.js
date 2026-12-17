// A cursor is exclusive so new saves cannot shift items between pages.
const pageSize = 40;

export function historyList({ host, select, open, preview, message, read, readyText = "" }) {
  const search = document.createElement("input");
  search.type = "search";
  search.className = "version-search";
  search.maxLength = 180;
  search.placeholder = "输入复核号、操作或版本号";
  search.setAttribute("aria-label", "搜索历史操作或版本号");
  const more = document.createElement("button");
  more.type = "button";
  more.textContent = "加载更早版本";
  host.prepend(search);
  host.append(more);
  search.hidden = more.hidden = true;
  const choice = host.querySelector("#history-selection");
  function showChoice() {
    const option = select.selectedOptions[0];
    choice.hidden = !option;
    choice.textContent = option?.dataset.full ?? "";
  }
  select.addEventListener("change",showChoice);
  let serial = 0, timer, cursor, hasMore = false;
  function setDisabled(value) {
    open.disabled = select.disabled = value;
    if (preview) preview.disabled = value;
  }

  function cancel() {
    clearTimeout(timer);
    serial++;
  }
  async function entries(append = false) {
    cancel();
    const request = serial;
    if (!append) {
      cursor = undefined;
      hasMore = false;
      select.replaceChildren();
      showChoice();
    }
    more.hidden = !hasMore;
    more.disabled = true;
    setDisabled(true);
    message.textContent = "正在读取历史版本…";
    const query = search.value.trim().replace(/^复核号\s*(?=FH-[0-9a-f]{16}$)/i, "");
    try {
      const rows = await read({ query, before: cursor, limit: pageSize + 1 });
      if (request !== serial) return;
      for (const { revision, at, label } of rows.slice(0, pageSize)) {
        const date = new Date(at).toLocaleString("zh-CN", { hour12: false });
        // A narrow native select only shows the first few characters. Lead
        // with the operation and repeat the full selection above the actions.
        const [, car, code, action] = /^(?:(车档〔[^〕]+〕 \d{4}-\d{2}-\d{2}) · )?(?:(FH-[A-F0-9]{16}) · )?([\s\S]*)$/.exec(label);
        const context = [car, code && "复核号 " + code].filter(Boolean).join(" · ");
        const title = "#" + revision + " · " + action;
        const option = new Option([title,date,context].filter(Boolean).join(" · "),String(revision));
        option.dataset.full = [title, car, code && "复核号 " + code, "保存于 " + date].filter(Boolean).join("\n");
        select.add(option);
        cursor = revision;
      }
      showChoice();
      hasMore = rows.length > pageSize;
      message.textContent = select.length ? readyText : (query ? "没有匹配的版本，可更换搜索词。" : "暂无已保存版本。");
    } catch {
      if (request !== serial) return;
      message.textContent = "历史版本读取失败，请重试。";
      more.textContent = "重试读取";
      more.hidden = false;
      more.disabled = false;
      more.onclick = () => entries(append);
      setDisabled(!select.length);
      return;
    }
    more.textContent = "加载更早版本";
    more.hidden = !hasMore;
    more.disabled = !hasMore;
    more.onclick = () => entries(true);
    setDisabled(!select.length);
  }

  search.oninput = () => {
    cancel();
    choice.hidden = true;
    setDisabled(true);
    more.hidden = true;
    message.textContent = "正在搜索…";
    timer = setTimeout(() => entries(), 200);
  };
  return {
    show() {
      search.hidden = false;
      search.disabled = false;
      search.value = "";
      return entries();
    },
    pause() { cancel(); search.disabled = more.disabled = true; setDisabled(true); },
    resume() { search.disabled = false; more.disabled = !hasMore; setDisabled(!select.length); },
  };
}
