import { handleWorkspace } from "../backend/local.mjs";
import { readFile } from "node:fs/promises";
import { handleRepairOcr } from "../repair-ocr.mjs";

const project = new URL("../", import.meta.url);
const types = {
  js: "text/javascript; charset=utf-8",
  gz: "application/octet-stream",
  txt: "text/plain; charset=utf-8",
  html: "text/html; charset=utf-8",
};

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  }).end(JSON.stringify(data));
}

export async function serveFile(req, res, relativePath) {
  if (!["GET", "HEAD"].includes(req.method)) {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  try {
    const file = await readFile(new URL(relativePath, project));
    res.writeHead(200, {
      "Content-Type": types[relativePath.split(".").pop()] ?? "application/octet-stream",
      "Content-Length": file.length,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    }).end(req.method === "HEAD" ? undefined : file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    res.writeHead(404).end();
  }
}

// Only the public OCR files and the SS02 service are shared with the dev server.
export function localServices(req, res, next) {
  const path = (req.url ?? "/").split("?")[0];
  if (path.startsWith("/api/workspaces/")) {
    handleWorkspace(req, res).catch(next);
  } else if (path === "/api/repair-ocr") {
    handleRepairOcr(req, res, json).catch(next);
  } else if (path === "/api/status") {
    if (req.method !== "GET") return res.writeHead(405, { Allow: "GET" }).end();
    json(res, 200, { service: "yonglian-repair-audit", platform: process.platform });
  } else if (/^\/vision-ocr\/(?:licenses\/)?[a-zA-Z0-9][\w.-]*$/.test(path)) {
    serveFile(req, res, path.slice(1)).catch(next);
  } else {
    next();
  }
}
