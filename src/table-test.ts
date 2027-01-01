import { handleMcp } from "./mcp";
import { VERSION } from "./version";

/**
 * A separate worker that serves only the people table test, so it can be tried
 * in Claude without touching the two live hosts. No sign-in, because there is
 * nothing to protect: no backend address, no secrets, invented people only.
 * Put online by hand with wrangler.table-test.toml. Merging never deploys it.
 */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, mcp-session-id, mcp-protocol-version",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });

export default {
  async fetch(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (pathname === "/healthz") return json({ ok: true, version: VERSION, test: "people table" });
    if (pathname !== "/mcp") return json({ error: "not_found", message: "The MCP endpoint is /mcp." }, 404);
    if (req.method !== "POST") return json({ error: "method_not_allowed", message: "Send a POST." }, 405);
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: send valid JSON." } }, 400);
    }
    const result = await handleMcp(body as any, { jwt: "", apiBase: "" }, "table-test");
    return result === null ? new Response(null, { status: 202, headers: CORS }) : json(result);
  },
};
