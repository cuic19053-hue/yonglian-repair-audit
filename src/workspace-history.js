// A cursor is exclusive so new saves cannot shift items between pages.
const pageSize = 40;

export function historyList({ host, select, open, message, read, readyText = "" }) {
  const search = document.createElement("input");
  search.type = "search";
  search.className = "version-search";
  search.maxLength = 180;
  search.placeholder = "搜索操作或版本号";
  search.setAttribute("aria-label", "搜索历史操作或版本号");
  const more = document.createElement("button");
  more.type = "button";
  more.textContent = "加载更早版本";
  host.prepend(search);
  host.append(more);
  search.hidden = more.hidden = true;
  let serial = 0, timer, cursor, hasMore = false;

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
    }
    more.hidden = !hasMore;
    more.disabled = true;
    open.disabled = true;
    select.disabled = true;
    message.textContent = "正在读取历史版本…";
    const query = search.value.trim();
    try {
      const rows = await read({ query, before: cursor, limit: pageSize + 1 });
      if (request !== serial) return;
      for (const { revision, at, label } of rows.slice(0, pageSize)) {
        const date = new Date(at).toLocaleString("zh-CN", { hour12: false });
        select.add(new Option(label + " · " + date + " · #" + revision, String(revision)));
        cursor = revision;
      }
      hasMore = rows.length > pageSize;
      message.textContent = select.length ? readyText : (query ? "没有匹配的版本，可更换搜索词。" : "暂无已保存版本。");
    } catch {
      if (request !== serial) return;
      message.textContent = "历史版本读取失败，请重试。";
      more.textContent = "重试读取";
      more.hidden = false;
      more.disabled = false;
      more.onclick = () => entries(append);
      open.disabled = !select.length;
      select.disabled = !select.length;
      return;
    }
    more.textContent = "加载更早版本";
    more.hidden = !hasMore;
    more.disabled = !hasMore;
    more.onclick = () => entries(true);
    select.disabled = open.disabled = !select.length;
  }

  search.oninput = () => {
    cancel();
    open.disabled = select.disabled = true;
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
    pause() { cancel(); search.disabled = more.disabled = true; },
    resume() { search.disabled = false; more.disabled = !hasMore; },
  };
}
