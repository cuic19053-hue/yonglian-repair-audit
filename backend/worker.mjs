import { DurableObject } from "cloudflare:workers";
import { initialize, workspaceAddress, serveWorkspace, failure, json } from "./service.mjs";

export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = (statement, ...args) => ctx.storage.sql.exec(statement, ...args).toArray();
    initialize(this.sql);
  }
  async fetch(request) {
    try {
      const { route } = await workspaceAddress(request);
      return await serveWorkspace(request, route, this.sql, fn => this.ctx.storage.transactionSync(fn));
    } catch (error) { return failure(error); }
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (origin && origin !== "https://cuic19053-hue.github.io" && origin !== new URL(request.url).origin)
      return json({ error: "此站点不能访问工作区" }, 403);
    const headers = {
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, X-File-Name, X-File-Type, X-File-Modified",
      "Access-Control-Expose-Headers": "X-File-Name, X-File-Type, X-File-Modified",
      "Access-Control-Max-Age": "86400",
    };
    if (origin) headers["Access-Control-Allow-Origin"] = origin;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    let result;
    try {
      const { key } = await workspaceAddress(request);
      result = await env.WORKSPACES.get(env.WORKSPACES.idFromName(key)).fetch(request);
    } catch (error) { result = failure(error); }
    const response = new Response(result.body, result);
    for (const [k,v] of Object.entries(headers)) response.headers.set(k,v);
    return response;
  }
};
