import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { handleMcp } from "../src/mcp";
import { profileForUrl } from "../src/validate";

// The refusal exactly as peakai-backend sends it (src/services/mcp-access-core.ts).
const REFUSAL = {
  code: "MCP_NOT_IN_PLAN",
  error:
    "MCP isn't part of the unlimited plan. Please use the PeakAI extension or dashboard instead. No credits were used.",
};
const BALANCE = {
  credits: 20,
  account_type: "user",
  pricing: { phone_no: 5, email: 1, work_email: 1, enrich: 1, reverse_lookup: 1 },
  plan: "starter",
  is_unlimited: false,
};
const HOSTS = ["https://mcp.thepeakai.com/mcp", "https://mcp.linkedinenrich.com/mcp"];
const URL_1 = "https://www.linkedin.com/in/a";
const URL_2 = "https://www.linkedin.com/in/b";
const ID = "11111111-1111-4111-8111-111111111111";

// Valid input for every tool, so each call reaches the backend.
const ARGS: Record<string, Record<string, unknown>> = {
  find_phone: { profile_url: URL_1 },
  find_personal_email: { profile_url: URL_1 },
  find_work_email: { profile_url: URL_1 },
  enrich_profile: { profile_url: URL_1 },
  find_director_phone: { din: "01234567" },
  find_director_email: { din: "01234567" },
  reverse_lookup: { value: "a@example.com" },
  bulk_lookup: { type: "work_email", profile_urls: [URL_1, URL_2] },
  search_filters: {},
  recent_searches: {},
  lookalike_search: { profile_url: URL_1 },
  lead_search: { filters: { jobTitles: ["CTO"] } },
  company_search: { filters: { search: "saas" } },
  lead_enrich: { lead_id: ID, types: ["work_email"] },
  export_leads: { search_id: ID, lead_ids: [ID], types: ["work_email"] },
  get_balance: {},
  team_usage: {},
  invite_teammate: { email: "new@example.com", confirm: true },
};

const realFetch = globalThis.fetch;
let paths: string[] = [];
let respond: (path: string, n: number) => { status: number; body: unknown };

beforeEach(() => {
  paths = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    paths.push(path);
    const { status, body } = respond(path, paths.length);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function rpc(host: string, method: string, params?: unknown): Promise<any> {
  const res = (await handleMcp(
    { jsonrpc: "2.0", id: 1, method, params },
    { jwt: "t", apiBase: "https://backend.test" },
    profileForUrl(host),
  )) as any;
  return res.result;
}
const callTool = (host: string, name: string, args = ARGS[name]) =>
  rpc(host, "tools/call", { name, arguments: args });

/** The backend's gate: refuses everything under /mcp except the public filter lists. */
const unlimitedAccount = (path: string) =>
  /^\/mcp(\/|$)/.test(path) && path !== "/mcp/filter-options"
    ? { status: 403, body: REFUSAL }
    : { status: 200, body: path === "/mcp/filter-options" ? { industries: [] } : BALANCE };

describe("unlimited plan", () => {
  for (const host of HOSTS) {
    it(`${new URL(host).hostname}: every account tool shows the backend's message, after one call`, async () => {
      respond = unlimitedAccount;
      const { tools } = await rpc(host, "tools/list");
      // The people table's three button tools are checked in people-table.test.ts.
      const chat = tools.filter((t: any) => !t.name.startsWith("people_table_"));
      assert.equal(chat.length, host.includes("thepeakai") ? 14 : 18);
      for (const { name } of chat) {
        assert.ok(ARGS[name], `no test input for ${name}`);
        paths = [];
        const out = await callTool(host, name);
        assert.equal(paths.length, 1, name);
        assert.match(paths[0]!, /^\/mcp(\/|$)/, name);
        if (name === "search_filters") {
          // Public lists, no account involved: the backend leaves them open.
          assert.ok(!out.isError, name);
          continue;
        }
        assert.equal(out.isError, true, name);
        assert.equal(out.content[0].text, `Error: ${REFUSAL.error}`, name);
      }
    });
  }

  it("follows the backend when it changes the wording", async () => {
    respond = () => ({ status: 403, body: { code: "MCP_NOT_IN_PLAN", error: "New wording." } });
    assert.equal((await callTool(HOSTS[0]!, "lead_search")).content[0].text, "Error: New wording.");
  });

  it("still says something clear if the refusal has no text", async () => {
    respond = () => ({ status: 403, body: { code: "MCP_NOT_IN_PLAN" } });
    assert.match((await callTool(HOSTS[0]!, "get_balance")).content[0].text, /isn't part of your PeakAI plan/);
  });

  it("bulk_lookup keeps results already paid for if the plan changes midway", async () => {
    respond = (_p, n) =>
      n === 1 ? { status: 200, body: { work_email: "a@co.com", credits_charged: 1 } } : { status: 403, body: REFUSAL };
    const out = await callTool(HOSTS[1]!, "bulk_lookup", {
      type: "work_email",
      profile_urls: [URL_1, URL_2, "https://www.linkedin.com/in/c"],
    });
    const data = JSON.parse(out.content[0].text);
    assert.equal(paths.length, 2);
    assert.equal(data.aborted, "not_in_plan");
    assert.equal(data.found, 1);
    assert.equal(data.credits_charged_total, 1);
    assert.equal(data.results[1].message, REFUSAL.error);
  });
});

describe("credit accounts see no change", () => {
  it("get_balance reads /mcp/balance and returns its fields", async () => {
    respond = () => ({ status: 200, body: BALANCE });
    for (const host of HOSTS) {
      paths = [];
      const out = await callTool(host, "get_balance");
      assert.deepEqual(paths, ["/mcp/balance"]);
      // The listed version has no reverse_lookup tool, so it doesn't list its price.
      const { reverse_lookup: _r, ...pricing } = BALANCE.pricing;
      const want = host.includes("thepeakai") ? { ...BALANCE, pricing } : BALANCE;
      assert.deepEqual(JSON.parse(out.content[0].text), want);
    }
  });

  const cases: Array<[string, number, unknown, string]> = [
    ["find_phone", 402, { error: "Not enough credits" }, "Not enough credits. Please recharge."],
    ["find_phone", 401, { error: "Token expired" }, "Invalid or expired access token"],
    ["find_phone", 403, { error: "API access is not enabled" }, "API access is not enabled for your account. Email studio@thepeakai.com to enable it."],
    ["lead_search", 403, { error: "Search is not available on the unlimited plan" }, "Search is not available on the unlimited plan."],
    ["get_balance", 502, "<html>vendor detail</html>", "PeakAI could not finish this request right now (error 502). Please try again in a minute."],
    // Another code: still mapped, its raw text never shown.
    ["get_balance", 500, { code: "OTHER", error: "vendor detail" }, "PeakAI could not finish this request right now (error 500). Please try again in a minute."],
    ["get_balance", 500, "null", "PeakAI could not finish this request right now (error 500). Please try again in a minute."],
  ];
  for (const [tool, status, body, want] of cases) {
    it(`${tool} ${status} keeps its message: ${want.slice(0, 40)}`, async () => {
      respond = () => ({ status, body });
      assert.equal((await callTool(HOSTS[1]!, tool)).content[0].text, `Error: ${want}`);
    });
  }

  it("bulk_lookup still stops when credits run out", async () => {
    respond = () => ({ status: 402, body: { error: "Not enough credits" } });
    const data = JSON.parse((await callTool(HOSTS[1]!, "bulk_lookup")).content[0].text);
    assert.equal(data.aborted, "out_of_credits");
    assert.equal(paths.length, 1);
  });
});
