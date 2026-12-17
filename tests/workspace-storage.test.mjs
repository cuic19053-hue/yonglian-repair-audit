import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const alice = "a".repeat(64);
const bob = "b".repeat(64);
const partSize = 256 * 1024;
const file = { name: "记录 100% #1.bin", type: "application/x-record", lastModified: 1734000000123 };
const serverProgram = `
  import { createServer } from "node:http";
  import { handleWorkspace } from "./backend/local.mjs";
  const server = createServer(handleWorkspace);
  server.listen(0, "127.0.0.1", () => process.send(server.address().port));
`;

async function workspace(t) {
  const directory = await mkdtemp(join(tmpdir(), "workspace-storage-"));
  let child, closed, origin;

  async function start() {
    child = spawn(process.execPath, ["--input-type=module", "--eval", serverProgram], {
      cwd: new URL("../", import.meta.url),
      env: { ...process.env, WORKSPACE_DATA_DIR: directory },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    closed = once(child, "close");
    const [port] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(10_000) }),
      closed.then(([code, signal]) => { throw Error("Server exited before listening: " + (signal || code)); }),
    ]);
    origin = "http://127.0.0.1:" + port;
  }
  async function stop() {
    child.kill();
    await closed;
  }
  t.after(async () => {
    try { if (child) await stop(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  await start();
  function request(path, { token = alice, area = "records", headers, ...init } = {}) {
    return fetch(origin + "/api/workspaces/" + area + "/" + path, {
      ...init, signal: AbortSignal.timeout(10_000),
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...headers },
    });
  }
  return { directory, request, async restart() { await stop(); await start(); } };
}

async function json(result, status = 200) {
  const response = await result;
  const body = await response.text();
  assert.equal(response.status, status, response.url + " returned " + response.status + ": " + body.slice(0, 200));
  return JSON.parse(body);
}

function edit(base, label, state) {
  return { base, label, state, operation: randomUUID() };
}

function post(request, change, scope) {
  return request("snapshot", {
    ...scope, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
  });
}

async function upload(request, bytes) {
  const ref = await json(request("files", {
    method: "POST", body: bytes, headers: {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
      "X-File-Type": encodeURIComponent(file.type),
      "X-File-Modified": String(file.lastModified),
    },
  }));
  assert.match(ref.id, /^[a-f0-9]{64}$/);
  assert.deepEqual(ref, { id: ref.id, ...file, size: bytes.length });
  return ref;
}

async function checkDownload(request, ref, original) {
  const response = await request("files/" + ref.id);
  assert.equal(response.status, 200);
  assert.equal(decodeURIComponent(response.headers.get("X-File-Name")), ref.name);
  assert.equal(decodeURIComponent(response.headers.get("X-File-Type")), ref.type);
  assert.equal(response.headers.get("X-File-Modified"), String(ref.lastModified));
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, ref.size);
  assert.ok(bytes.equals(original), "Downloaded bytes differ from the original");
}

test("anonymous credentials and workspace names isolate snapshots, history and files", async t => {
  const { request } = await workspace(t);
  const first = edit(0, "导入", { owner: "Alice" });
  for (const token of [null, "invalid"]) {
    await json(request("snapshot", { token }), 401);
    await json(post(request, first, { token }), 401);
  }
  assert.deepEqual(await json(post(request, first)), { revision: 1 });
  const ref = await upload(request, Buffer.from("Alice's file"));
  for (const scope of [{ token: bob }, { area: "other" }]) {
    assert.deepEqual(await json(request("snapshot", scope)), { revision: 0, state: null });
    assert.deepEqual(await json(request("history", scope)), []);
    await json(request("history/1", scope), 404);
    await json(request("files/" + ref.id, scope), 404);
    const own = { ...first, state: scope.token ? { owner: "Bob" } : { area: "other" } };
    assert.deepEqual(await json(post(request, own, scope)), { revision: 1 });
    assert.deepEqual(await json(request("snapshot", scope)), { revision: 1, state: own.state });
  }
  assert.deepEqual(await json(request("snapshot")), { revision: 1, state: first.state });
});

test("a binary file spanning three storage parts round-trips with its original metadata", async t => {
  const { request } = await workspace(t);
  const bytes = randomBytes(2 * partSize + 37);
  const ref = await upload(request, bytes);
  await checkDownload(request, ref, bytes);
});

test("history lists newest first and retains the state of each snapshot", async t => {
  const { request } = await workspace(t);
  const first = edit(0, "初稿", { notes: ["🍚原稿".repeat(30_000)] });
  const second = edit(1, "更新", { notes: ["完成"], total: 12 });
  assert.deepEqual(await json(post(request, first)), { revision: 1 });
  assert.deepEqual(await json(post(request, second)), { revision: 2 });
  const history = await json(request("history"));
  assert.deepEqual(history.map(({ revision, label }) => [revision, label]), [[2, second.label], [1, first.label]]);
  for (const entry of history) assert.ok(Number.isFinite(Date.parse(entry.at)));
  assert.deepEqual(await json(request("history/1")), { revision: 1, state: first.state });
  assert.deepEqual(await json(request("history/2")), { revision: 2, state: second.state });
  assert.deepEqual(await json(request("snapshot")), { revision: 2, state: second.state });
  await json(request("history/3"), 404);
});

test("concurrent edits from the same revision commit one winner and return one conflict", async t => {
  const { request } = await workspace(t);
  const seed = edit(0, "初稿", { draft: true });
  await json(post(request, seed));
  const edits = [edit(1, "左", { choice: "left" }), edit(1, "右", { choice: "right" })];
  const replies = await Promise.all(edits.map(change => post(request, change)));
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
  const winner = replies.findIndex(reply => reply.ok);
  assert.deepEqual(await json(replies[winner]), { revision: 2 });
  await json(replies[1 - winner], 409);
  assert.deepEqual(await json(request("snapshot")), { revision: 2, state: edits[winner].state });
  assert.deepEqual((await json(request("history"))).map(row => row.label), [edits[winner].label, seed.label]);
  assert.deepEqual(await json(request("history/1")), { revision: 1, state: seed.state });
});

test("replaying an operation returns its original revision even after a newer edit", async t => {
  const { request } = await workspace(t);
  const first = edit(0, "导入", { total: 1 });
  const second = edit(1, "修改", { total: 2 });
  const duplicates = await Promise.all([json(post(request, first)), json(post(request, first))]);
  assert.deepEqual(duplicates, [{ revision: 1 }, { revision: 1 }]);
  assert.deepEqual(await json(post(request, second)), { revision: 2 });
  const history = await json(request("history"));
  assert.deepEqual(await json(post(request, first)), { revision: 1 });
  assert.deepEqual(await json(request("snapshot")), { revision: 2, state: second.state });
  assert.deepEqual(await json(request("history")), history);
  assert.equal(history.length, 2);
});

test("a fresh server process recovers snapshots, history, files and operation receipts", async t => {
  const { request, restart } = await workspace(t);
  const bytes = randomBytes(partSize + 1);
  const ref = await upload(request, bytes);
  const first = edit(0, "附件", { file: ref });
  const second = edit(1, "审核", { file: ref, reviewed: true });
  await json(post(request, first));
  await json(post(request, second));
  const history = await json(request("history"));

  await restart();
  assert.deepEqual(await json(request("snapshot")), { revision: 2, state: second.state });
  assert.deepEqual(await json(request("history")), history);
  assert.deepEqual(await json(request("history/1")), { revision: 1, state: first.state });
  await checkDownload(request, ref, bytes);
  assert.deepEqual(await json(post(request, first)), { revision: 1 });
  assert.deepEqual(await json(post(request, edit(2, "继续", { done: true }))), { revision: 3 });
});

test("a failed multichunk snapshot leaves the previous revision intact and can be retried", async t => {
  const { directory, request } = await workspace(t);
  const first = edit(0, "已保存", { items: [1, 2] });
  const next = edit(1, "等待保存", { note: "x".repeat(partSize + 1) });
  await json(post(request, first));
  const history = await json(request("history"));
  const files = (await readdir(directory)).filter(name => name.endsWith(".sqlite"));
  assert.equal(files.length, 1);
  const db = new DatabaseSync(join(directory, files[0]));
  try {
    // Fail after the new revision and its first part have both been inserted.
    db.exec(`CREATE TRIGGER fail_second_part BEFORE INSERT ON parts WHEN NEW.seq = 1
      BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END`);
    await json(post(request, next), 503);
    assert.deepEqual(await json(request("snapshot")), { revision: 1, state: first.state });
    assert.deepEqual(await json(request("history/1")), { revision: 1, state: first.state });
    assert.deepEqual(await json(request("history")), history);
    await json(request("history/2"), 404);
    db.exec("DROP TRIGGER fail_second_part");
  } finally {
    db.close();
  }
  assert.deepEqual(await json(post(request, next)), { revision: 2 });
  assert.deepEqual(await json(request("snapshot")), { revision: 2, state: next.state });
});

test("history searches all revisions and pages by a stable exclusive cursor", async t => {
  const { request } = await workspace(t);
  for (let base = 0; base < 104; base++) {
    await json(post(request, edit(base, base % 2 ? "登记核对" : "CSV 原件_100%", { sequence: base })));
  }
  assert.equal((await json(request("history"))).length, 100);
  const first = await json(request("history?q=csv&limit=2"));
  assert.deepEqual(first.map(row => row.revision), [103, 101]);
  await json(post(request, edit(104, "CSV 新文件", { sequence: 104 })));
  const next = await json(request("history?q=csv&before=101&limit=2"));
  assert.deepEqual(next.map(row => row.revision), [99, 97]);
  assert.deepEqual((await json(request("history?q=%231"))).map(row => row.revision), [1]);
  assert.equal((await json(request("history?q=_100%25"))).length, 52);
  assert.deepEqual(await json(request("history?q=%25", { token: bob })), []);
  await json(request("history?limit=-1"), 400);
  await json(request("history?before=x"), 400);
});

test("small view records recover full immutable evidence across restarts with strict isolation and no revision chains",async t=>{
  const {request,restart}=await workspace(t);
  const view=(base,selected)=>({base,label:"选择明细",operation:randomUUID(),view:{selected,filter:"over",query:"V-02"}});
  const initial=edit(0,"原件与复报",{contractRows:[{source:"合同 第2行"}],followUps:[{revisedPrice:490}],selected:0,query:""});
  await json(post(request,view(0,1)),400);
  await json(post(request,initial));
  const first=view(1,1);
  await json(post(request,{...first,view:{...first.view,contractRows:[]}}),400);
  await json(post(request,{...first,state:initial.state}),400);
  await json(post(request,first));
  await json(post(request,view(1,2)),409);
  const second=view(2,2);
  await json(post(request,second));
  await json(post(request,first));
  await restart();
  const response=await request("snapshot");
  assert.equal(response.headers.get("x-workspace-view"),"1");
  assert.deepEqual(await json(response),{revision:3,state:{...initial.state,...second.view}});
  assert.deepEqual(await json(request("history/2")),{revision:2,state:{...initial.state,...first.view}});
  assert.deepEqual(await json(request("history/1")),{revision:1,state:initial.state});
  const next=edit(3,"换单",{contractRows:[{source:"第二份合同"}],followUps:[]});
  await json(post(request,next));
  await json(post(request,view(4,0)));
  assert.deepEqual((await json(request("snapshot"))).state.contractRows,next.state.contractRows);
  assert.deepEqual((await json(request("history/3"))).state.followUps,initial.state.followUps);
  await json(request("history/3",{token:bob}),404);
});
