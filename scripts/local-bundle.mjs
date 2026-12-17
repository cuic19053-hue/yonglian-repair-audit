// Assemble only the local runtime and synthetic samples. No recursive scan of
// user folders, database files, prior test artifacts, credentials or .env files.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { zipSync } from "fflate";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const base = fileURLToPath(new URL("../", import.meta.url));
const files = [
  "启动项目.cmd","启动说明.md","index.html","server.mjs","repair-ocr.mjs","THIRD_PARTY_NOTICES.txt",
  "backend/local.mjs","backend/service.mjs","scripts/http.mjs","scripts/repair-ocr.swift",
  "vision-ocr/worker.min.js","vision-ocr/worker.min.js.LICENSE.txt","vision-ocr/tesseract-core-lstm.wasm.js",
  "vision-ocr/chi_sim.traineddata.gz","vision-ocr/eng.traineddata.gz","vision-ocr/NOTICE.txt",
  "vision-ocr/licenses/tessdata.txt","vision-ocr/licenses/Tesseract.js-core.txt",
  "vision-ocr/licenses/Tesseract.js.txt","vision-ocr/licenses/third-party.txt",
  "samples/模拟A-报价.csv","samples/模拟A-价目.csv","samples/模拟B-报价.csv","samples/模拟B-价目.csv",
  "samples/模拟维修报价.csv","samples/模拟倒序价目.csv",
];
const entries = {};
for (const path of files) {
  let content = await readFile(join(base,path));
  if (path === "启动说明.md") {
    // Keep only the operational instructions. The source checkout has a
    // separate development section with links that don't exist in this ZIP.
    content = Buffer.from(content.toString("utf8").split("## 移动与开发")[0].trimEnd() +
      "\n\n独立扩展 SS02，原表无直接对应行。演练仅用合成数据。合同适用与处置由人工裁定。\n");
  }
  entries["一单查价/"+path] = content;
}
await mkdir(join(base,"output"),{recursive:true});
const output = join(base,"output","一单查价-本机版.zip");
await writeFile(output,zipSync(entries,{level:4}));
console.log("Local runtime ZIP:",files.length,"files,", output);
