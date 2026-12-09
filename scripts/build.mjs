import { rename, rm, writeFile } from "node:fs/promises";
import { build } from "vite";

// Stage only the verified, self-contained homepage. Other root files include the
// source checkout and the pinned OCR assets and are outside the build output.
const bundle = await build({ build: { write: false } });
const [home] = bundle.output;
if (bundle.output.length !== 1 || home.type !== "asset" || home.fileName !== "index.html") {
  throw new Error("构建必须生成单个 index.html。");
}
const staged = new URL("../.index-" + process.pid + ".tmp", import.meta.url);
try {
  await writeFile(staged, home.source);
  await rename(staged, new URL("../index.html", import.meta.url));
} finally {
  await rm(staged, { force: true });
}
