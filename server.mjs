import http from "node:http";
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
server.listen(Number(process.env.PORT ?? 4187), "127.0.0.1", () => {
  console.log("一单查价 http://127.0.0.1:" + server.address().port);
});
