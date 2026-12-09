const langs = "chi_sim+eng";
const unavailable = "浏览器 OCR 资源加载失败。请确认联网，并检查页面旁的 vision-ocr 目录是否完整。";
const clamp = (value) => Math.min(1, Math.max(0, value));

async function checkImage(blob) {
  if (!(blob instanceof Blob) || !["image/png", "image/jpeg"].includes(blob.type))
    throw new Error("请使用 PNG 或 JPEG 图片。");
  if (!blob.size || blob.size > 8 * 1024 * 1024)
    throw new Error("请使用 8 MiB 以内的非空图片。");

  // Inspect dimensions before passing the bytes to the WASM decoder.
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("图片解码失败，请重新选择照片。"));
    });
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width > 8192 || height > 8192 || width * height > 16_777_216)
      throw new Error("图片尺寸过大，请缩小后重试。");
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Tesseract TSV uses level 1 for the oriented page and level 5 for words.
// Its coordinates are already measured from the top left.
function normalizedWords(tsv) {
  if (typeof tsv !== "string") throw new Error("浏览器 OCR 返回的结果格式有误。");
  const words = [];
  let width, height;
  for (const row of tsv.split("\n")) {
    const fields = row.split("\t");
    if (fields[0] === "1") {
      width = Number(fields[8]);
      height = Number(fields[9]);
    }
    if (fields[0] !== "5") continue;
    const text = fields.slice(11).join("\t").trim();
    if (!text) continue;
    const [left, top, w, h, score] = fields.slice(6, 11).map(Number);
    if (!(width > 0 && height > 0) || ![left, top, w, h, score].every(Number.isFinite))
      throw new Error("浏览器 OCR 返回的文字位置有误。");
    const x = clamp(left / width), y = clamp(top / height);
    const right = clamp((left + w) / width), bottom = clamp((top + h) / height);
    if (right > x && bottom > y)
      words.push({ text, x, y, w: right - x, h: bottom - y, confidence: clamp(score / 100) });
    if (words.length > 4096) throw new Error("文字过多，请分区拍摄后重试。");
  }
  return { words };
}

export async function recognizeRepairImage(blob, { onProgress, signal } = {}) {
  if (!["http:", "https:"].includes(location.protocol))
    throw new Error("浏览器 OCR 需要通过 HTTP 或 HTTPS 打开页面。双击文件时请手工录入。");
  if (navigator.onLine === false) throw new Error("当前离线。请联网加载本站 OCR 资源，或手工录入。");
  if (typeof Worker !== "function" || typeof WebAssembly !== "object")
    throw new Error("当前浏览器不支持 OCR 所需的 Web Worker 和 WebAssembly。");
  signal?.throwIfAborted();
  await checkImage(blob);
  const image = new Uint8Array(await blob.arrayBuffer());
  signal?.throwIfAborted();

  // Relative to index.html, including when this module is inlined into the Pages build.
  const assets = new URL("./vision-ocr/", location.href);
  const worker = new Worker(new URL("worker.min.js", assets));
  let lastProgress = 0;

  // Use the pinned Tesseract.js 6 worker protocol directly. Owning the Worker lets
  // us terminate it even if initialization, a language download, or recognition stalls.
  async function run(action, payload, start, end, transfer = []) {
    signal?.throwIfAborted();
    let abort, timer;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => reject(new Error("浏览器 OCR 超时，请重试或缩小照片。")), 90_000);
        worker.onerror = (event) => {
          event.preventDefault();
          reject(new Error(unavailable));
        };
        worker.onmessageerror = () => reject(new Error("浏览器 OCR 数据传输失败。"));
        worker.onmessage = ({ data: reply }) => {
          if (reply.jobId !== action) return;
          if (reply.status === "resolve") return resolve(reply.data);
          if (reply.status === "reject")
            return reject(new Error(action === "recognize" ? "照片识别失败，请重新选择照片。" : unavailable));
          if (reply.status === "progress" && Number.isFinite(reply.data?.progress)) {
            lastProgress = Math.max(lastProgress, start + (end - start) * clamp(reply.data.progress));
            onProgress?.(lastProgress);
          }
        };
        worker.postMessage({ workerId: "repair", jobId: action, action, payload }, transfer);
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }
  }

  try {
    onProgress?.(0);
    await run("load", { options: {
      lstmOnly: true, corePath: new URL("tesseract-core-lstm.wasm.js", assets).href,
    } }, 0, 0.10);
    await run("loadLanguage", { langs, options: {
      langPath: assets.href, lstmOnly: true, gzip: true, cacheMethod: "none",
    } }, 0.10, 0.35);
    await run("initialize", { langs, oem: 1 }, 0.35, 0.40);
    const result = await run("recognize", {
      image, options: { tessedit_pageseg_mode: "6" }, output: { text: false, tsv: true },
    }, 0.40, 0.99, [image.buffer]);
    const recognized = normalizedWords(result.tsv);
    onProgress?.(1);
    return recognized;
  } finally {
    worker.terminate();
  }
}
