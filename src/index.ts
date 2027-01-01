import { Hono } from "hono";
import { handleMcp } from "./mcp";
import { oauth, resolveJwtFromBearer } from "./oauth";
import { COMMIT, VERSION } from "./version";
import { hostAllowed, profileForUrl } from "./validate";
import { guardFor } from "./people-guard";

// The worker has to export it under the name in wrangler.toml.
export { PeopleGuard } from "./people-guard";

type Env = {
  Bindings: {
    PEAKAI_API_BASE: string;
    /**
     * Optional. Backend base URL for requests that arrive on
     * mcp.thepeakai.com. Not needed while global_fetch_strictly_public is on
     * (see wrangler.toml). Unset = PEAKAI_API_BASE for every host.
     */
    PEAKAI_API_BASE_THEPEAKAI?: string;
    STUDIO_BASE: string;
    NHOST_AUTH_BASE: string;
    OAUTH_SIGNING_KEY: string;
    SESSIONS: KVNamespace;
    /** One object per user: keeps the people table from charging twice. */
    PEOPLE_GUARD?: DurableObjectNamespace;
    DEV_JWT?: string;
  };
};

const app = new Hono<Env>();

// Answer only on our own hostnames. Every URL the server builds (OAuth
// metadata, 401 headers, callbacks) comes from the request host, so an
// unchecked Host header must never get that far.
app.use("*", async (c, next) => {
  if (!hostAllowed(c.req.url)) {
    return c.json({ error: "not_found", message: "Unknown host." }, 404);
  }
  await next();
});

// No bare "Internal Server Error" or "Not Found" pages: always a short JSON
// message.
app.onError((e, c) => {
  console.error("unhandled error", e);
  return c.json(
    { error: "server_error", message: "PeakAI MCP hit an unexpected error. Please try again in a minute." },
    500,
  );
});
app.notFound((c) => c.json({ error: "not_found", message: "No such endpoint. The MCP endpoint is /mcp." }, 404));

/** Backend base for this request's host. Old host: unchanged. */
function apiBaseFor(env: Env["Bindings"], url: string): string {
  if (env.PEAKAI_API_BASE_THEPEAKAI && new URL(url).hostname === "mcp.thepeakai.com") {
    return env.PEAKAI_API_BASE_THEPEAKAI;
  }
  return env.PEAKAI_API_BASE;
}

app.get("/", (c) => c.text("peakai-mcp ok"));
app.get("/healthz", (c) => c.json({ ok: true, version: VERSION, commit: COMMIT }));

app.route("/", oauth);

const ALLOWED_ORIGINS = new Set([
  "https://claude.ai",
  "https://claude.com",
  "https://studio.thepeakai.com",
]);

function pickOrigin(req: Request): string | null {
  const o = req.headers.get("origin");
  if (!o) return null;
  if (ALLOWED_ORIGINS.has(o)) return o;
  try {
    const u = new URL(o);
    if (u.hostname.endsWith(".anthropic.com") || u.hostname.endsWith(".claude.ai")) return o;
  } catch {
    // ignore
  }
  return null;
}

app.get("/mcp", (c) => {
  return c.json(
    {
      name: "peakai-mcp",
      version: VERSION,
      commit: COMMIT,
      transport: "Streamable HTTP",
      protocol: "MCP / JSON-RPC 2.0",
      hint: "This endpoint expects POST requests with a JSON-RPC body. Add this URL as a custom connector in Claude (claude.ai → Settings → Connectors → Add custom connector).",
      install_url: `${new URL(c.req.url).origin}/mcp`,
      docs: "https://github.com/pg-peakai/peakai-mcp",
    },
    200,
  );
});

app.options("/mcp", (c) => {
  const origin = pickOrigin(c.req.raw);
  return new Response(null, {
    status: 204,
    headers: origin
      ? {
          "Access-Control-Allow-Origin": origin,
          "Vary": "Origin",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "authorization, content-type, mcp-session-id, mcp-protocol-version",
          "Access-Control-Max-Age": "86400",
        }
      : {},
  });
});

app.post("/mcp", async (c) => {
  const auth = c.req.header("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : "";

  // Resolve bearer to underlying Nhost JWT.
  // 1) If it's an MCP access token issued by us, look it up in KV.
  // 2) Otherwise (dev / direct paste), treat the bearer itself as the JWT.
  // 3) Otherwise fall back to DEV_JWT (local dev only).
  let jwt = "";
  if (bearer) {
    jwt = (await resolveJwtFromBearer(c.env, bearer)) ?? bearer;
  } else if (c.env.DEV_JWT) {
    jwt = c.env.DEV_JWT;
  }

  if (!jwt) {
    return new Response(JSON.stringify({ error: "missing bearer token" }), {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer realm="peakai-mcp", resource_metadata="${new URL(c.req.url).origin}/.well-known/oauth-protected-resource"`,
        "content-type": "application/json",
        "Access-Control-Allow-Origin": pickOrigin(c.req.raw) ?? "",
      },
    });
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: the request body must be valid JSON-RPC 2.0." },
      }),
      {
        status: 400,
        headers: { "content-type": "application/json", "Access-Control-Allow-Origin": pickOrigin(c.req.raw) ?? "" },
      },
    );
  }
  const profile = profileForUrl(c.req.url);
  const caller = { jwt, apiBase: apiBaseFor(c.env, c.req.url) };
  const guard = profile === "full" ? guardFor(c.env.PEOPLE_GUARD, caller) : undefined;
  const result = await handleMcp(body as any, { ...caller, ...(guard ? { guard } : {}) }, profile);

  const corsOrigin = pickOrigin(c.req.raw);
  if (result === null) {
    return new Response(null, {
      status: 202,
      headers: corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin, Vary: "Origin" } : {},
    });
  }
  return new Response(JSON.stringify(result), {
    headers: {
      "content-type": "application/json",
      "Access-Control-Allow-Origin": pickOrigin(c.req.raw) ?? "",
    },
  });
});

export default app;
