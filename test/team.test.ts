import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { handleMcp } from "../src/mcp";
import { profileForUrl } from "../src/validate";

// A stand-in for peakai-backend. Shapes and refusals follow its code:
// services/org-usage.ts, services/dashboard.ts (getOrgMembers), services/org-writes.ts.
const FULL = "https://mcp.linkedinenrich.com/mcp";
const LISTED = "https://mcp.thepeakai.com/mcp";

const metric = (total: number, credits: number) => ({ total, unique: total, duplicates: 0, credits });
const member = (email: string, over: Record<string, unknown> = {}) => ({
  req_id: `req-${email}`,
  member_email: email,
  role: "member",
  invite_status: "accepted",
  user_id: `id-${email}`,
  created_at: "2026-12-01T00:00:00Z",
  monthly_credit_limit: 100,
  monthly_credit_used: 30,
  monthly_credit_remaining: 70,
  ...over,
});

const USAGE = {
  ok: true,
  org_name: "Acme",
  totals: metric(9, 46),
  by_type: { phone_no: metric(4, 36), work_email: metric(3, 3), search: metric(1, 5), export: metric(1, 2) },
  members: [
    {
      ...metric(8, 44),
      user_id: "id-a@acme.com",
      email: "a@acme.com",
      role: "admin",
      by_type: { phone_no: metric(4, 36), work_email: metric(3, 3), search: metric(1, 5) },
    },
    { ...metric(1, 2), user_id: "id-left", email: null, role: null, by_type: { export: metric(1, 2) } },
  ],
};
const ROSTER = {
  organisation: { org_name: "Acme", org_credits: 900, allocation_enabled: true },
  members: [
    member("a@acme.com", { role: "admin", monthly_credit_limit: null, monthly_credit_remaining: null }),
    member("quiet@acme.com"),
    member("waiting@acme.com", { invite_status: "pending", user_id: null }),
    member("no@acme.com", { invite_status: "rejected" }),
  ],
};

type Reply = { status: number; body: unknown };
const realFetch = globalThis.fetch;
let calls: Array<{ method: string; path: string; query: URLSearchParams; body: any; auth: string }> = [];
let replies: Record<string, Reply> = {};

beforeEach(() => {
  calls = [];
  replies = {
    "GET /mcp/balance": { status: 200, body: { credits: 900, account_type: "organisation" } },
    "GET /ext/org/usage": { status: 200, body: USAGE },
    "GET /ext/org/members": { status: 200, body: ROSTER },
    "POST /ext/org/invite": { status: 200, body: { ok: true, invite_status: "pending", email_sent: true } },
  };
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    calls.push({
      method,
      path: url.pathname,
      query: url.searchParams,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string>).Authorization!,
    });
    const r = replies[`${method} ${url.pathname}`];
    assert.ok(r, `unexpected call: ${method} ${url.pathname}`);
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function rpc(method: string, params?: unknown, host = FULL): Promise<any> {
  return (await handleMcp({ jsonrpc: "2.0", id: 1, method, params }, { jwt: "caller", apiBase: "https://backend.test" }, profileForUrl(host))) as any;
}
async function call(name: string, args: unknown = {}, host = FULL) {
  const { result } = await rpc("tools/call", { name, arguments: args }, host);
  const text = result.content[0].text as string;
  return { isError: !!result.isError, text, data: result.isError ? null : JSON.parse(text) };
}
const invites = () => calls.filter((c) => c.path.endsWith("/invite"));

describe("where the team tools show", () => {
  it("both servers have both tools, with the same labels", async () => {
    for (const host of [FULL, LISTED]) {
      const { tools } = (await rpc("tools/list", {}, host)).result;
      const byName = Object.fromEntries(tools.map((t: any) => [t.name, t]));
      assert.equal(byName.team_usage.annotations.readOnlyHint, true);
      assert.equal(byName.invite_teammate.annotations.readOnlyHint, false);
      assert.equal(byName.invite_teammate.annotations.idempotentHint, false);
      for (const name of ["team_usage", "invite_teammate"]) assert.match(byName[name].description, /uses no credits/i);
    }
  });

  it("on the listed server the team tools name no other tool", async () => {
    const { tools } = (await rpc("tools/list", {}, LISTED)).result;
    const names = tools.map((t: any) => t.name);
    for (const t of tools.filter((t: any) => /team/.test(t.name))) {
      for (const other of names) {
        if (other !== t.name) assert.ok(!JSON.stringify(t).includes(other), `${t.name} mentions ${other}`);
      }
    }
  });

  it("the listed server previews, sends and refuses like the full one", async () => {
    const preview = await call("invite_teammate", { email: "new@acme.com" }, LISTED);
    assert.equal(preview.data.status, "not_sent");
    assert.ok(!("next" in preview.data));
    assert.equal(invites().length, 0);
    assert.equal((await call("invite_teammate", { email: "new@acme.com", confirm: true }, LISTED)).data.status, "invited");
    assert.equal(invites().length, 1);
    assert.equal((await call("team_usage", {}, LISTED)).data.teammates.length, 3);
    replies["GET /ext/org/usage"] = { status: 403, body: { error: "x", code: "NOT_ADMIN" } };
    assert.match((await call("team_usage", {}, LISTED)).text, /Only an admin/);
  });

  it("on the full server only invite_teammate is marked as changing something", async () => {
    const { tools } = (await rpc("tools/list")).result;
    const notes = Object.fromEntries(tools.map((t: any) => [t.name, t.annotations]));
    assert.equal(notes.invite_teammate.readOnlyHint, false);
    assert.equal(notes.invite_teammate.idempotentHint, false);
    assert.equal(notes.team_usage.readOnlyHint, true);
    const changing = tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    assert.deepEqual(changing, ["invite_teammate"]);
  });
});

describe("team_usage", () => {
  it("shows every teammate, also those who used nothing or have left", async () => {
    const { data } = await call("team_usage");
    assert.deepEqual(data.teammates.map((t: any) => [t.email, t.credits_used, t.lookups]), [
      ["a@acme.com", 44, 7],
      [null, 2, 0],
      ["quiet@acme.com", 0, 0],
    ]);
    assert.equal(data.teammates[0].monthly_credit_limit, "no limit");
    assert.equal(data.teammates[1].status, "no longer in the organisation");
    assert.equal(data.teammates[2].monthly_credits_left, 70);
    // Searches and exports are not lookups, but their credits count.
    assert.equal(data.totals.credits_used, 46);
    assert.equal(data.totals.lookups, 7);
    assert.equal(data.organisation_credits_left, 900);
    assert.deepEqual(data.pending_invites.map((p: any) => p.email), ["waiting@acme.com"]);
    assert.ok(calls.every((c) => c.auth === "Bearer caller"));
  });

  it("includes both days, in India time", async () => {
    const { data } = await call("team_usage", { from: "2026-12-01", to: "2026-12-21" });
    const q = calls.find((c) => c.path === "/ext/org/usage")!.query;
    assert.equal(q.get("from"), "2026-11-30T18:30:00.000Z");
    assert.equal(q.get("to"), "2026-12-21T18:30:00.000Z");
    assert.deepEqual(data.period, { from: "2026-12-01 00:00 IST", to: "2026-12-21 23:59 IST" });
  });

  it("defaults to the last 30 days", async () => {
    await call("team_usage");
    const q = calls.find((c) => c.path === "/ext/org/usage")!.query;
    assert.equal(Date.parse(q.get("to")!) - Date.parse(q.get("from")!), 30 * 86_400_000);
  });

  it("refuses bad dates before any call", async () => {
    for (const args of [{ from: "last week" }, { from: "2026-02-30" }, { from: "2026-12-05", to: "2026-12-01" }, { from: "2099-01-01" }]) {
      assert.ok((await call("team_usage", args)).isError, JSON.stringify(args));
    }
    assert.equal(calls.length, 0);
  });

  it("still answers when the member list fails, and says what is missing", async () => {
    replies["GET /ext/org/members"] = { status: 500, body: { error: "Internal server error" } };
    const { data } = await call("team_usage");
    assert.equal(data.teammates[0].credits_used, 44);
    assert.match(data.warning, /could not be loaded/);
    assert.ok(!("status" in data.teammates[1]));
  });
});

describe("invite_teammate", () => {
  it("sends nothing until confirm is exactly true", async () => {
    for (const confirm of [undefined, false, "true", 1]) {
      const { data } = await call("invite_teammate", { email: "New@Acme.com ", confirm });
      assert.equal(data.status, "not_sent");
      assert.equal(data.email, "new@acme.com");
      assert.match(data.message, /can't use credits until an admin sets one/);
    }
    assert.equal(invites().length, 0);
  });

  it("sends one invite, as a member, when confirmed", async () => {
    const { data } = await call("invite_teammate", { email: "new@acme.com", confirm: true, role: "admin" });
    assert.equal(data.status, "invited");
    assert.deepEqual(invites().map((c) => c.body), [{ email: "new@acme.com", role: "member" }]);
  });

  it("says so when no email went out, and when credits are shared", async () => {
    replies["POST /ext/org/invite"]!.body = { ok: true, email_sent: false };
    replies["GET /ext/org/members"]!.body = { ...ROSTER, organisation: { ...ROSTER.organisation, allocation_enabled: false } };
    const { data } = await call("invite_teammate", { email: "new@acme.com", confirm: true });
    assert.match(data.message, /No email was sent/);
    assert.match(data.message, /shared credits/);
  });

  it("doesn't invite someone who is in or already invited, but can re-invite after a no", async () => {
    assert.match((await call("invite_teammate", { email: "quiet@acme.com", confirm: true })).text, /already in your organisation/);
    assert.match((await call("invite_teammate", { email: "waiting@acme.com", confirm: true })).text, /pending invite/);
    assert.equal(invites().length, 0);
    assert.equal((await call("invite_teammate", { email: "no@acme.com", confirm: true })).data.status, "invited");
  });

  it("takes one plain address only", async () => {
    for (const email of ["", "nope", "a@b", "a@x.com,b@x.com", "A <a@x.com>", "a@x.com b@x.com"]) {
      assert.ok((await call("invite_teammate", { email, confirm: true })).isError, email);
    }
    assert.equal(calls.length, 0);
  });

  it("passes on the backend's refusals", async () => {
    for (const [status, code, want] of [
      [400, "SELF_INVITE", /your own email/],
      [409, "INVITE_PENDING", /pending invite/],
      [429, "INVITE_LIMIT", /invite limit/],
      [403, "NOT_ADMIN", /Only an admin/],
    ] as const) {
      replies["POST /ext/org/invite"] = { status, body: { error: "raw", code } };
      assert.match((await call("invite_teammate", { email: "new@acme.com", confirm: true })).text, want);
    }
  });

  it("says it isn't sure after a server error, but not after a plain refusal", async () => {
    replies["POST /ext/org/invite"] = { status: 502, body: "<html>bad gateway</html>" };
    assert.match((await call("invite_teammate", { email: "new@acme.com", confirm: true })).text, /may or may not/);
    replies["POST /ext/org/invite"] = { status: 429, body: { error: "Too many requests" } };
    assert.match((await call("invite_teammate", { email: "new@acme.com", confirm: true })).text, /Too many requests/);
  });
});

describe("who may use them", () => {
  const people: Array<[string, Reply, Reply, RegExp]> = [
    [
      "a member who isn't an admin",
      { status: 403, body: { error: "Only org admins can perform this action", code: "NOT_ADMIN" } },
      { status: 403, body: { error: "Admin role required" } },
      /Only an admin of your PeakAI organisation/,
    ],
    [
      "someone with no organisation",
      { status: 403, body: { error: "You don't belong to an organisation", code: "NO_ORG" } },
      { status: 403, body: { error: "You are not part of an organisation" } },
      /isn't part of an organisation/,
    ],
  ];
  for (const [who, usage, members, want] of people) {
    it(`${who} sees no one's usage and can't invite`, async () => {
      replies["GET /ext/org/usage"] = usage;
      replies["GET /ext/org/members"] = members;
      for (const [name, args] of [["team_usage", {}], ["invite_teammate", { email: "new@acme.com", confirm: true }]] as const) {
        const r = await call(name, args);
        assert.ok(r.isError);
        assert.match(r.text, want);
        assert.doesNotMatch(r.text, /acme/i);
      }
      assert.equal(invites().length, 0);
    });
  }

  it("an expired sign-in is said plainly", async () => {
    replies["GET /mcp/balance"] = { status: 401, body: { error: "Invalid or expired access token" } };
    assert.match((await call("team_usage")).text, /expired access token/);
    assert.equal(calls.length, 1);
  });
});
