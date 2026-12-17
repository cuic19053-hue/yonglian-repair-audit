const MiB = 1024 * 1024;
const partSize = 256 * 1024;
const quota = 128 * MiB;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function json(value, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
async function readBody(request, limit) {
  if (Number(request.headers.get("Content-Length")) > limit) throw new RequestError(413, "本次数据超过保存上限");
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, "缺少请求数据");
  const chunks = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new RequestError(413, "本次数据超过保存上限");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), n => n.toString(16).padStart(2, "0")).join("");
}

export async function workspaceAddress(request) {
  const match = /^\/api\/workspaces\/([a-z][a-z0-9-]{0,63})\/(snapshot|history(?:\/[1-9]\d{0,14})?|files(?:\/[a-f0-9]{64})?)$/.exec(new URL(request.url).pathname);
  if (!match) throw new RequestError(404, "找不到此接口");
  const auth = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") || "");
  if (!auth) throw new RequestError(401, "缺少工作区访问凭据");
  return { key: await digest(encoder.encode(match[1] + "/" + auth[1])), route: match[2] };
}

export function initialize(sql) {
  sql("CREATE TABLE IF NOT EXISTS revisions (revision INTEGER PRIMARY KEY, operation TEXT UNIQUE NOT NULL, label TEXT NOT NULL, at TEXT NOT NULL, size INTEGER NOT NULL)");
  sql("CREATE TABLE IF NOT EXISTS view_bases (revision INTEGER PRIMARY KEY, content_revision INTEGER NOT NULL)");
  sql("CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL)");
  sql("CREATE TABLE IF NOT EXISTS parts (owner TEXT NOT NULL, seq INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(owner, seq)) WITHOUT ROWID");
  sql("CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL)");
  sql("INSERT OR IGNORE INTO usage VALUES(1,0)");
}

function saveParts(sql, owner, data) {
  if (sql("SELECT bytes FROM usage WHERE id=1")[0].bytes + data.length > quota) throw new RequestError(507, "此工作区已达到 128 MiB 保存上限");
  for (let i = 0; i < data.length; i += partSize) {
    sql("INSERT INTO parts VALUES(?,?,?)", owner, i / partSize, data.slice(i, i + partSize).buffer);
  }
  sql("UPDATE usage SET bytes = bytes + ? WHERE id=1", data.length);
}

function getParts(sql, owner, size) {
  const bytes = new Uint8Array(size);
  // Read in bounded chunks to stay within the SQLite cursor result limits.
  for (let offset = 0; offset < size; offset += partSize) {
    const [{ bytes: part }] = sql("SELECT bytes FROM parts WHERE owner=? AND seq=?", owner, offset / partSize);
    bytes.set(new Uint8Array(part), offset);
  }
  return bytes;
}

export async function serveWorkspace(request, route, sql, transaction) {
  const latest = () => sql("SELECT coalesce(max(revision),0) AS n FROM revisions")[0].n;
  // A view always points directly to a complete immutable snapshot in this
  // workspace. Never accept an arbitrary content revision from the client.
  const baseOf = revision => sql("SELECT content_revision FROM view_bases WHERE revision=?", revision)[0]?.content_revision;
  function readState(revision) {
    const [row] = sql("SELECT size FROM revisions WHERE revision=?", revision);
    if (!row) throw new RequestError(404, "找不到该处理记录");
    return JSON.parse(decoder.decode(getParts(sql, "r:" + revision, row.size)));
  }
  if (request.method === "GET" && route === "history") {
    const params = new URL(request.url).searchParams;
    const query = (params.get("q") ?? "").trim();
    const before = Number(params.get("before") ?? Number.MAX_SAFE_INTEGER);
    const limit = Number(params.get("limit") ?? 100);
    if (query.length > 180 || !Number.isSafeInteger(before) || before < 1 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100)
      return json({ error: "历史查询参数无效" }, 400);
    if (!query) return json(sql("SELECT revision,at,label FROM revisions WHERE revision < ? ORDER BY revision DESC LIMIT ?", before, limit));
    const exact = /^#?([1-9]\d{0,14})$/.exec(query);
    if (exact && query.startsWith("#")) return json(sql("SELECT revision,at,label FROM revisions WHERE revision=? AND revision < ?", Number(exact[1]), before));
    return json(sql(`SELECT revision,at,label FROM revisions
      WHERE revision < ? AND (instr(lower(label), lower(?)) > 0 OR revision = ?)
      ORDER BY revision DESC LIMIT ?`, before, query, exact ? Number(exact[1]) : 0, limit));
  }
  if (request.method === "GET" && (route === "snapshot" || route.startsWith("history/"))) {
    const revision = route === "snapshot" ? latest() : Number(route.slice(8));
    const base = revision && baseOf(revision);
    const state = revision ? readState(revision) : null;
    const result = json({ revision, state:base ? {...readState(base), ...state} : state });
    result.headers.set("X-Workspace-View", "1");
    return result;
  }
  if (request.method === "POST" && route === "snapshot") {
    let body;
    try { body = JSON.parse(decoder.decode(await readBody(request, 4 * MiB))); }
    catch (e) { if (e instanceof RequestError) throw e; throw new RequestError(400, "工作记录格式不正确"); }
    const view = body?.view;
    if (view !== undefined && (!view || typeof view !== "object" || Array.isArray(view) ||
        body.state !== undefined || !body.base || Object.keys(view).some(key => !["selected","filter","query"].includes(key)) ||
        !Number.isSafeInteger(view.selected) || view.selected < -1 ||
        !["all","over","pending","ok"].includes(view.filter) || typeof view.query !== "string"))
      throw new RequestError(400, "定位记录字段不完整");
    if (!body || !Number.isSafeInteger(body.base) || body.base < 0 || !uuid.test(body.operation) ||
        (!view && (!body.state || typeof body.state !== "object" || Array.isArray(body.state))) ||
        typeof body.label !== "string" || body.label.length > 180) throw new RequestError(400, "工作记录字段不完整");
    const data = encoder.encode(JSON.stringify(view ?? body.state));
    const revision = transaction(() => {
      const [previous] = sql("SELECT revision FROM revisions WHERE operation=?", body.operation);
      if (previous) return previous.revision;
      const current = latest();
      if (body.base !== current) throw new RequestError(409, "另一页面已更新，请刷新后继续，数据库已保留先前记录");
      const revision = current + 1;
      sql("INSERT INTO revisions VALUES(?,?,?,?,?)", revision, body.operation, body.label, new Date().toISOString(), data.length);
      if (view) sql("INSERT INTO view_bases VALUES(?,?)", revision, baseOf(current) ?? current);
      saveParts(sql, "r:" + revision, data);
      return revision;
    });
    return json({ revision });
  }
  if (request.method === "POST" && route === "files") {
    let name, type;
    try {
      name = decodeURIComponent(request.headers.get("X-File-Name") || "");
      type = decodeURIComponent(request.headers.get("X-File-Type") || "");
    } catch { throw new RequestError(400, "文件信息格式不正确"); }
    const modified = Number(request.headers.get("X-File-Modified") || 0);
    if (!name || name.length > 255 || type.length > 255 || !Number.isSafeInteger(modified) || modified < 0)
      throw new RequestError(400, "文件信息格式不正确");
    const data = await readBody(request, 24 * MiB);
    const id = await digest(encoder.encode(JSON.stringify([name, type, modified, await digest(data)])));
    transaction(() => {
      if (sql("SELECT 1 FROM files WHERE id=?", id).length) return;
      sql("INSERT INTO files VALUES(?,?,?,?,?)", id, name, type, data.length, modified);
      saveParts(sql, "f:" + id, data);
    });
    return json({ id, name, type, size: data.length, lastModified: modified });
  }
  if (request.method === "GET" && route.startsWith("files/")) {
    const id = route.slice(6);
    const [file] = sql("SELECT name,type,size,modified FROM files WHERE id=?", id);
    if (!file) return json({ error: "工作区中没有这份原件" }, 404);
    return new Response(getParts(sql, "f:" + id, file.size), { headers: {
      "Content-Type": "application/octet-stream", "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "X-File-Name": encodeURIComponent(file.name),
      "X-File-Type": encodeURIComponent(file.type), "X-File-Modified": String(file.modified),
    } });
  }
  return json({ error: "请求方式不正确" }, 405);
}

export function failure(error) {
  if (error instanceof RequestError) return json({ error: error.message }, error.status);
  console.error("workspace storage failure", error.name);
  return json({ error: "数据库暂时不可用，请稍后重试" }, 503);
}
