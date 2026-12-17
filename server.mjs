import http from "node:http";
import { execFile } from "node:child_process";
import { localServices, serveFile } from "./scripts/http.mjs";

const server = http.createServer((req, res) => {
  localServices(req, res, (error) => {
    if (error) return res.writeHead(500).end();
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/" || path === "/index.html") {
      serveFile(req, res, "index.html").catch(() => res.writeHead(500).end());
    } else {
      res.writeHead(404).end();
    }
  });
});
const desktop = process.argv.includes("--desktop");
const requested = Number(process.env.PORT || 4187);
const host = "127.0.0.1";
let port = requested;
server.on("error", error => {
  if (!desktop || error.code !== "EADDRINUSE" || port === 0) throw error;
  console.warn("端口 " + port + " 已占用，原服务不受影响。将使用独立端口，浏览器工作区按端口区分。");
  port = port === 4187 ? 14187 : 0;
  server.listen(port, host);
});
server.once("listening", () => {
  const url = "http://" + host + ":" + server.address().port + "/";
  console.log("一单查价 " + url);
  if (!desktop || process.env.YL_NO_BROWSER || process.platform !== "win32") return;
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:SS02_LOCAL_URL"],
    {windowsHide:true, env:{...process.env,SS02_LOCAL_URL:url}}, error => {
      if (error) console.warn("请在浏览器中打开上面的本机地址。");
    });
});
server.listen(port,host);
