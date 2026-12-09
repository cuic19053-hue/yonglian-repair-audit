import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scripts/repair-ocr.swift", import.meta.url));
const maxBytes = 8 * 1024 * 1024;
const uploadTimeout = 15_000;
const recognitionTimeout = 45_000;
const signatures = new Map([
  ["image/png", Buffer.from("89504e470d0a1a0a", "hex")],
  ["image/jpeg", Buffer.from("ffd8ff", "hex")],
]);

class OcrError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const unavailable = () => new OcrError(503, "本机中文和英文 OCR 暂不可用");
const tooLarge = () => new OcrError(413, "图片超过 8 MiB");

function sameOrigin(req) {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true; // Local clients such as curl omit Origin.
  if (!req.headers.host) return false;
  try {
    return origin === new URL("http://" + req.headers.host).origin;
  } catch {
    return false;
  }
}

function readImage(req, signal) {
  const capacity = Number(req.headers["content-length"] ?? maxBytes);
  // A single bounded buffer also bounds memory for tiny chunked writes.
  const bytes = Buffer.alloc(capacity);
  let length = 0;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new OcrError(408, "图片上传超时")), uploadTimeout);
    function cleanup() {
      clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", fail);
      signal.removeEventListener("abort", onAbort);
    }
    function fail(error) {
      cleanup();
      req.pause();
      reject(error);
    }
    function onAbort() {
      fail(signal.reason);
    }
    function onData(chunk) {
      if (chunk.length > capacity - length) return fail(tooLarge());
      chunk.copy(bytes, length);
      length += chunk.length;
    }
    function onEnd() {
      cleanup();
      if (length === 0) return reject(new OcrError(400, "图片内容为空"));
      resolve(bytes.subarray(0, length));
    }
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", fail);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function recognize(image, mime, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = execFile("/usr/bin/swift", [script, mime], {
      timeout: recognitionTimeout,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    }, (error, output) => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) return reject(signal.reason);
      if (error) {
        // Swift exit codes carry status only. Its diagnostics stay private.
        if (error.code === 65) return reject(new OcrError(422, "无法解码图片"));
        if (error.code === 66) return reject(new OcrError(413, "图片尺寸超过上限"));
        if (error.code === 67 || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          return reject(new OcrError(413, "识别结果超过上限"));
        if (error.killed) return reject(new OcrError(504, "本机 OCR 超时"));
        return reject(unavailable());
      }
      try {
        resolve(JSON.parse(output));
      } catch {
        reject(unavailable());
      }
    });
    const cancel = () => worker.kill("SIGKILL");
    signal.addEventListener("abort", cancel, { once: true });
    // A failed tool can exit before consuming stdin. Its exit determines status.
    worker.stdin.on("error", () => {});
    worker.stdin.end(image);
  });
}

let admitted = 0;
let recognitionDone = Promise.resolve();

export async function handleRepairOcr(req, res, json) {
  let slot = false;
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once("close", disconnect);
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      throw new OcrError(405, "请使用 POST 上传图片");
    }
    if (!sameOrigin(req)) throw new OcrError(403, "仅接受同源请求");
    const mime = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    const signature = signatures.get(mime);
    if (!signature || (req.headers["content-encoding"] ?? "identity") !== "identity")
      throw new OcrError(415, "请直接上传 PNG 或 JPEG 图片");
    if (Number(req.headers["content-length"]) > maxBytes) throw tooLarge();
    if (process.platform !== "darwin") throw unavailable();
    if (admitted >= 2) {
      res.setHeader("Retry-After", "1");
      throw new OcrError(429, "本机 OCR 正忙，请稍后重试");
    }
    admitted++;
    slot = true;
    const image = await readImage(req, controller.signal);
    if (!image.subarray(0, signature.length).equals(signature))
      throw new OcrError(415, "图片内容与声明的格式不符");

    // Uploads may overlap. Start each Vision process only after its predecessor exits.
    const job = recognitionDone.then(() => recognize(image, mime, controller.signal));
    recognitionDone = job.then(() => {}, () => {});
    const result = await job;
    if (!res.destroyed) json(res, 200, result);
  } catch (error) {
    if (res.destroyed) return;
    if (!req.complete) res.setHeader("Connection", "close");
    const failure = error instanceof OcrError ? error : unavailable();
    json(res, failure.status, { error: failure.message });
  } finally {
    res.off("close", disconnect);
    if (slot) admitted--;
  }
}
