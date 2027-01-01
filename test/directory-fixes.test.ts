import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { handleMcp } from "../src/mcp";
import { profileKey } from "../src/tools";
import { profileForUrl } from "../src/validate";

// A stand-in for peakai-backend. Response shapes follow its code:
// providers/harvest.ts (fetchProfile), services/lead-export.ts.
const FULL = "https://mcp.linkedinenrich.com/mcp";
const LISTED = "https://mcp.thepeakai.com/mcp";
const HOSTS = [LISTED, FULL];
const ID = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";

const realFetch = globalThis.fetch;
let calls: Array<{ path: string; body: any }> = [];
let respond: (path: string, body: any) => unknown;

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    return new Response(JSON.stringify(respond(path, body)), { status: 200 });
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
async function call(host: string, name: string, args: unknown) {
  const out = await rpc(host, "tools/call", { name, arguments: args });
  const text = out.content[0].text as string;
  return { isError: Boolean(out.isError), text, data: out.isError ? undefined : JSON.parse(text) };
}
const toolOf = async (host: string, name: string) =>
  (await rpc(host, "tools/list")).tools.find((t: any) => t.name === name);

describe("lookalike_search uses the starting person's location", () => {
  const profile = (location: unknown) => (path: string) =>
    path === "/mcp"
      ? {
          enrichment_data: {
            basic_info: { fullname: "A B", location },
            experience: [{ title: "Head of Sales", company: "Acme" }],
          },
        }
      : { search_id: ID, total: 0, count: 0, view_url: "v", leads: [] };
  const cases: Array<[string, unknown, string[] | undefined]> = [
    ["object with full", { full: "Munich, Bavaria, Germany", country: "DE", city: null }, ["Munich, Bavaria, Germany"]],
    ["object with city only", { full: null, country: "DE", city: "Munich" }, ["Munich"]],
    ["plain string", "Munich", ["Munich"]],
    ["country code only is not a place to search", { full: null, country: "DE", city: null }, undefined],
    ["missing", undefined, undefined],
  ];
  for (const host of HOSTS) {
    for (const [name, location, want] of cases) {
      it(`${new URL(host).hostname}: ${name}`, async () => {
        respond = profile(location);
        const { data } = await call(host, "lookalike_search", { profile_url: "https://www.linkedin.com/in/a" });
        const search = calls.find((c) => c.path === "/mcp/lead-search")!;
        assert.deepEqual(search.body.filters.locations, want);
        assert.deepEqual(data.derived_filters.locations, want);
        assert.deepEqual(search.body.filters.jobTitles, ["Head of Sales"]);
        if (host === LISTED) assert.deepEqual(data.anchor, { name: "A B", title: "Head of Sales", company: "Acme" });
      });
    }
  }
});

describe("bulk_lookup charges one profile once", () => {
  const same = [
    "https://www.linkedin.com/in/johndemko",
    "https://www.linkedin.com/in/johndemko/",
    "http://linkedin.com/in/JohnDemko",
    "https://in.linkedin.com/in/johndemko?trk=x#top",
    "https://www.linkedin.com/in/johndemko/en",
    "https://www.linkedin.com/in/johndemko/details/experience/",
    " https://www.linkedin.com/in/john%64emko ",
  ];
  for (const host of HOSTS) {
    it(`${new URL(host).hostname}: ${same.length} spellings, one lookup, first spelling sent`, async () => {
      respond = () => ({ work_email: "a@co.com", credits_charged: 1, credits_remaining: 9 });
      const { data } = await call(host, "bulk_lookup", { type: "work_email", profile_urls: same });
      assert.deepEqual(calls.map((c) => c.body.profile_url), [same[0]]);
      assert.equal(data.processed, 1);
      assert.equal(data.duplicates_removed, same.length - 1);
      assert.equal(data.credits_charged_total, 1);
    });
  }

  it("keeps different profiles apart, broken encoding included", () => {
    const keys = ["in/a", "in/b", "in/a-1", "in/%E0%A4%A", "company/a", "pub/a/1/2", "pub/a/1/3"].map((p) =>
      profileKey(`https://www.linkedin.com/${p}`),
    );
    assert.equal(new Set(keys).size, keys.length);
  });

  it("a URL without https doesn't hide the valid one", async () => {
    respond = () => ({ work_email: "a@co.com", credits_charged: 1 });
    const { data } = await call(FULL, "bulk_lookup", {
      type: "work_email",
      profile_urls: ["linkedin.com/in/a", "https://linkedin.com/in/a"],
    });
    assert.equal(data.found, 1);
    assert.equal(data.errors, 1);
  });
});

describe("export_leads message", () => {
  const leads = [
    { id: ID, name: "A", company: "X", phone_no: null, email: null, work_email: ["a@x.com"] },
    { id: ID_2, name: "B", company: "Y", phone_no: null, email: null, work_email: null },
  ];
  const run = (host: string, types?: string[]) =>
    call(host, "export_leads", { search_id: ID, lead_ids: [ID, ID_2], ...(types ? { types } : {}) });

  for (const host of HOSTS) {
    it(`${new URL(host).hostname}: a reveal with no row fee doesn't read as free`, async () => {
      respond = () => ({ enriched_count: 2, credits_charged: 0, credits_remaining: null, charged_rows: 0, leads });
      const { data } = await run(host, ["work_email"]);
      assert.match(data.message, /Row fee: 0 credits \(0 billed rows\)/);
      assert.match(data.message, /Contacts found: 1 work email\./);
      assert.match(data.message, /also charged at your account's price/);
      assert.match(data.message, /credit balance shows the new total/);
      assert.doesNotMatch(data.message, /Charged 0 credits/);
    });
  }

  it("shows the balance when the backend returns it", async () => {
    respond = () => ({ enriched_count: 2, credits_charged: 2, credits_remaining: 40, charged_rows: 2, leads });
    const { data } = await run(FULL, ["work_email"]);
    assert.match(data.message, /Row fee: 2 credits \(2 billed rows\)\..* 40 credits remaining\.$/);
  });

  it("export without types says nothing about reveal charges", async () => {
    respond = () => ({ enriched_count: 0, credits_charged: 0, credits_remaining: null, charged_rows: 0, leads });
    const { data } = await run(FULL);
    assert.doesNotMatch(data.message, /also charged/);
    assert.match(data.message, /Contacts found: 1 work email\.$/);
  });
});

describe("company_search in the listed version", () => {
  beforeEach(() => {
    respond = () => ({ search_id: ID, total: 0, count: 0, view_url: "v", companies: [] });
  });

  it("has no location filter and is not read-only", async () => {
    const t = await toolOf(LISTED, "company_search");
    assert.deepEqual(Object.keys(t.inputSchema.properties.filters.properties).sort(), ["headcount", "industries", "search"]);
    assert.equal(t.annotations.readOnlyHint, false);
  });

  it("refuses a location clearly, before any backend call", async () => {
    for (const locations of [["Germany"], "Germany"]) {
      const out = await call(LISTED, "company_search", { filters: { locations } });
      assert.equal(out.isError, true);
      assert.match(out.text, /can't filter by location in this version/);
    }
    assert.equal(calls.length, 0);
  });

  it("works without one, an empty list included", async () => {
    const out = await call(LISTED, "company_search", { filters: { headcount: ["51-200"], locations: [] } });
    assert.equal(out.isError, false);
    assert.deepEqual(calls[0]!.body.filters, { headcount: ["51-200"] });
  });

  it("is unchanged on the full server", async () => {
    const t = await toolOf(FULL, "company_search");
    assert.ok(t.inputSchema.properties.filters.properties.locations);
    assert.equal(t.annotations.readOnlyHint, true);
    await call(FULL, "company_search", { filters: { locations: ["Germany"] } });
    assert.deepEqual(calls[0]!.body.filters.locations, ["Germany"]);
  });
});

describe("listed tool labels", () => {
  it("only the free read tools are read-only, and every tool has a title", async () => {
    const { tools } = await rpc(LISTED, "tools/list");
    assert.ok(tools.every((t: any) => t.title));
    assert.deepEqual(
      tools.filter((t: any) => t.annotations.readOnlyHint).map((t: any) => t.name).sort(),
      ["get_balance", "people_table_state", "recent_searches", "search_filters", "team_usage"],
    );
  });

  it("find_phone says mobile number only", async () => {
    assert.doesNotMatch((await toolOf(LISTED, "find_phone")).description, /direct-dial/);
  });
});
