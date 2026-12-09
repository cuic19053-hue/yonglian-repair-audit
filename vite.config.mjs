import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { localServices } from "./scripts/http.mjs";

export default defineConfig({
  root: fileURLToPath(new URL("./src/", import.meta.url)),
  base: "./",
  publicDir: false,
  server: { host: "127.0.0.1", port: Number(process.env.PORT ?? 4187), strictPort: true },
  plugins: [
    viteSingleFile(),
    { name: "ss02-local-ocr", configureServer(server) { server.middlewares.use(localServices); } },
  ],
});
