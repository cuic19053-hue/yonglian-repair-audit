// A private loopback server, one serial browser process, no desktop profile.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdir, mkdtemp} from "node:fs/promises";
import {resolve} from "node:path";
import assert from "node:assert/strict";
const root = resolve("test-results/yl-r2");
await mkdir(root,{recursive:true});
const dir = await mkdtemp(resolve(root,"local-"));
const env = {...process.env, PORT:"0", WORKSPACE_DATA_DIR:dir, TEMP:root, TMP:root};
const server = spawn(process.execPath,["server.mjs"],{env,windowsHide:true,stdio:["ignore","pipe","inherit"]});
const exited = once(server,"exit");
try {
  const start = await Promise.race([once(server.stdout,"data"),exited]);
  env.TEST_URL = String(start[0]).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(env.TEST_URL);
  console.log(env.TEST_URL);
  const [mode,...args] = process.argv.slice(2);
  const suite = mode === "regression";
  const command = suite ? (process.platform === "win32" ? "cmd.exe":"npm") : process.execPath;
  const options = suite ? [...(process.platform==="win32"?["/d","/c","npm"]:[]),"run","test:browser"] :
    mode==="retry" ? ["--test","--test-concurrency=1","--test-name-pattern=refresh during local OCR|vehicle history pairs","tests/browser.mjs"] :
    ["tests/settlement-browser.mjs",mode || "after",...args];
  const task = spawn(command,options,{env,windowsHide:true,stdio:"inherit"});
  const [code] = await once(task,"exit");
  process.exitCode = code ?? 1;
} finally {
  server.kill();
  await exited;
}
