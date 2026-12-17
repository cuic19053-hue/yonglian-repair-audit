// Each project owns its API and its browser credential. No identifier travels in a shared link.
const project = "yl-repair-records";
const publicApi = "https://" + project + ".cuic19053.workers.dev";
const accessKey = project + ":workspace-access-v1";
let credential;

function browserCredential() {
  if (!credential) {
    const lookup = () => {
      let token = localStorage.getItem(accessKey);
      if (!/^[a-f0-9]{64}$/.test(token || "")) {
        token = Array.from(crypto.getRandomValues(new Uint8Array(32)), v => v.toString(16).padStart(2, "0")).join("");
        localStorage.setItem(accessKey, token);
      }
      return token;
    };
    credential = Promise.resolve().then(() => navigator.locks ? navigator.locks.request(accessKey, lookup) : lookup())
      .catch(() => { credential = null; throw Error("浏览器无法保存工作区凭据，请允许站点存储"); });
  }
  return credential;
}

export function openWorkspace(area, onStatus = () => {}) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(area)) throw Error("工作区名称无效");
  const root = (location.origin === "https://cuic19053-hue.github.io" ? publicApi : "") + "/api/workspaces/" + area + "/";
  const journalKey = project + ":pending:" + area;
  let revision = null;
  let queue = [];
  let running = null;
  let blocked = false;
  let retryTimer;
  let initialized = false;
  let viewSupported = false;

  const status = text => onStatus(text);
  async function call(path, init = {}) {
    if (!/^https?:$/.test(location.protocol)) throw Error("请通过演示网址或本机服务打开，才能保存记录");
    const token = await browserCredential();
    let response;
    try {
      response = await fetch(root + path, { ...init, cache: "no-store", credentials: "omit",
        headers: { Authorization: "Bearer " + token, ...init.headers }, signal: AbortSignal.timeout(45000) });
    } catch { throw Error("无法连接数据库，请检查网络"); }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const error = Error(body.error || "工作区请求失败（" + response.status + "）");
      error.status = response.status;
      throw error;
    }
    return response;
  }
  async function details(path) { return (await call(path)).json(); }
  function writeJournal() {
    try {
      if (queue.length) sessionStorage.setItem(journalKey, JSON.stringify({ revision, queue }));
      else sessionStorage.removeItem(journalKey);
    } catch { /* Large drafts still use the in-flight database write. */ }
  }
  function flush() {
    if (running) return running;
    running = (async () => {
      while (queue.length) {
        const op = queue[0];
        const result = await (await call("snapshot", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ base: revision, ...op }) })).json();
        revision = result.revision;
        queue.shift();
        writeJournal();
      }
      status("已保存到数据库");
    })().catch(error => {
      if (error.status === 409) blocked = true;
      if ([400, 413, 507].includes(error.status)) {
        // A rejected payload will never succeed on retry. A later, smaller edit may still fit.
        queue.shift();
        writeJournal();
      }
      status("未保存 · " + error.message);
      if (!error.status || error.status === 503) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { if (!blocked && queue.length) flush().catch(() => {}); }, 7000);
      }
      throw error;
    }).finally(() => { running = null; });
    return running;
  }

  return {
    async load() {
      status("正在读取工作区…");
      try {
        const response = await call("snapshot");
        viewSupported = response.headers.get("X-Workspace-View") === "1";
        const latest = await response.json();
        revision = latest.revision;
        if (!initialized) {
          let pending;
          try { pending = JSON.parse(sessionStorage.getItem(journalKey)); } catch {}
          if (Array.isArray(pending?.queue) && pending.queue.length && Number.isSafeInteger(pending.revision)) {
            queue = pending.queue;
            revision = pending.revision;
            try { await flush(); }
            catch (error) {
              if (error.status !== 409) throw error;
              // Another tab committed first. Reload its saved version without replaying the stale draft.
              queue = []; writeJournal(); blocked = false;
              const current = await details("snapshot"); revision = current.revision;
              initialized = true; status("已恢复其他页面保存的最新记录"); return current.state;
            }
            const current = await details("snapshot"); revision = current.revision;
            initialized = true; status("已恢复数据库记录"); return current.state;
          }
        }
        initialized = true;
        status(revision ? "已恢复数据库记录" : "数据库已连接");
        return latest.state;
      } catch (error) { status("无法恢复 · " + error.message); throw error; }
    },
    canSaveView() {
      return viewSupported && initialized && !blocked && revision > 0 && queue.every(op => op.view);
    },
    async save(state, label = "更新工作记录", view) {
      if (!initialized || blocked) {
        const error = Error(blocked ? "另一页面已更新，请刷新后继续" : "尚未读到工作区，请刷新后重试");
        status("未保存 · " + error.message); throw error;
      }
      const payload = view ? {view:{...view}} : {state:JSON.parse(JSON.stringify(state))};
      queue.push({ ...payload, label: String(label).slice(0,180), operation: crypto.randomUUID() });
      writeJournal();
      status("正在保存…");
      return flush();
    },
    async putFile(file) {
      try {
        status("正在保存原件…");
        const response = await call("files", { method: "POST", headers: { "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name), "X-File-Type": encodeURIComponent(file.type),
          "X-File-Modified": String(file.lastModified || 0) }, body: file });
        const ref = await response.json();
        status("原件已保存"); return ref;
      } catch (error) { status("原件未保存 · " + error.message); throw error; }
    },
    async getFile(ref) {
      if (!/^[a-f0-9]{64}$/.test(ref?.id)) throw Error("原件编号无效");
      const response = await call("files/" + ref.id);
      return new File([await response.blob()], decodeURIComponent(response.headers.get("X-File-Name")), {
        type: decodeURIComponent(response.headers.get("X-File-Type")),
        lastModified: Number(response.headers.get("X-File-Modified")) });
    },
    history({ query, before, limit } = {}) {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (before != null) params.set("before", before);
      if (limit != null) params.set("limit", limit);
      return details(params.size ? "history?" + params : "history");
    },
    async readRevision(number) {
      if (!Number.isSafeInteger(number) || number < 1) throw Error("记录编号无效");
      return (await details("history/" + number)).state;
    },
  };
}
