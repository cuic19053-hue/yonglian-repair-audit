import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Readable } from "node:stream";
import { initialize, workspaceAddress, serveWorkspace, failure } from "./service.mjs";

export async function handleWorkspace(req, res) {
  const url = new URL(req.url, "http://localhost");
  const origin = req.headers.origin;
  if (origin && !["http://" + req.headers.host, "https://" + req.headers.host].includes(origin)) {
    res.writeHead(403).end(); return;
  }
  let db, response;
  try {
    const hasBody = !["GET", "HEAD"].includes(req.method);
    const request = new Request(url, { method: req.method, headers: req.headers,
      ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}) });
    const { key, route } = await workspaceAddress(request);
    const directory = process.env.WORKSPACE_DATA_DIR || fileURLToPath(new URL("../.workspace-data/", import.meta.url));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    db = new DatabaseSync(join(directory, key + ".sqlite"));
    db.exec("PRAGMA busy_timeout=3000");
    const sql = (query, ...bindings) => db.prepare(query).all(...bindings.map(v => v instanceof ArrayBuffer ? new Uint8Array(v) : v));
    initialize(sql);
    const transaction = fn => {
      db.exec("BEGIN IMMEDIATE");
      try { const result = fn(); db.exec("COMMIT"); return result; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    };
    response = await serveWorkspace(request, route, sql, transaction);
  } catch (error) { response = failure(error); }
  finally { db?.close(); }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}
