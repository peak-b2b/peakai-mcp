import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { handleMcp, type Profile } from "../src/mcp";
import { PEOPLE_TABLE_URI } from "../src/people-table";
import { PeopleGuardCore, describeFilters, guardFor, runGuardOp, unpackGuard, userIdOf, type Guard } from "../src/people-guard";
import { profileForUrl } from "../src/validate";
import { FakeBackend, MemoryStore, token } from "./fake-backend";

const TABLE = "https://mcp.linkedinenrich.com/mcp";
const DIRECTORY = "https://mcp.thepeakai.com/mcp";
const MINUTE = 60_000;
const realFetch = globalThis.fetch;
let backend: FakeBackend;
let store: MemoryStore;
let clock: number;
let core: PeopleGuardCore;

beforeEach(() => {
  backend = new FakeBackend();
  store = new MemoryStore();
  clock = Date.now();
  backend.now = () => clock;
  core = new PeopleGuardCore(store as any, () => clock);
  globalThis.fetch = backend.fetch as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const caller = { jwt: token("user-1"), apiBase: "https://backend.test" };
function guard(c = caller): Guard {
  return { call: async (op, args) => unpackGuard(JSON.parse(JSON.stringify(await runGuardOp(core, op, args, c)))) };
}
async function rpc(profile: Profile, method: string, params?: unknown, ctx: any = { ...caller, guard: guard() }): Promise<any> {
  return handleMcp({ jsonrpc: "2.0", id: 1, method, params }, ctx, profile);
}
async function call(name: string, args: unknown, ctx?: any): Promise<any> {
  return (await rpc("full", "tools/call", { name, arguments: args }, ctx)).result;
}
async function search(args: any = {}): Promise<any> {
  const r = await call("lead_search", { filters: { jobTitles: ["Head of Sales"] }, ...args });
  return JSON.parse(r.content[0].text);
}
const press = (s: any, i: number, type: string, price_shown: number, ctx?: any) =>
  call("people_table_contact", { search_id: s.search_id, lead_id: s.leads[i].id, type, price_shown }, ctx);
const state = (s: any, ctx?: any) => call("people_table_state", { search_id: s.search_id, lead_ids: s.leads.map((l: any) => l.id) }, ctx);
const nextPage = (s: any, last: string, price_shown = 5) => call("people_table_next", { search_id: s.search_id, last_lead_id: last, price_shown });
const lastId = (s: any) => s.leads.at(-1).id;
const only = (what: string) => backend.charges.filter((c) => c.what === what).length;

describe("people table: which host has it", () => {
  for (const [host, chat] of [[TABLE, 18], [DIRECTORY, 14]] as const) {
    it(`${new URL(host).hostname} has its ${chat} tools, plus three that only the table's buttons use`, async () => {
      const profile = profileForUrl(host);
      const { tools } = (await rpc(profile, "tools/list")).result;
      assert.equal(tools.length, chat + 3);
      const ui = tools.filter((t: any) => t._meta);
      assert.deepEqual(ui.map((t: any) => t.name).sort(), ["lead_search", "export_leads", "bulk_lookup", "people_table_state", "people_table_contact", "people_table_next"].sort());
      assert.ok(ui.every((t: any) => t._meta.ui.resourceUri === PEOPLE_TABLE_URI));
      assert.deepEqual(ui.map((t: any) => t._meta.ui.visibility), [undefined, undefined, undefined, ["app"], ["app"], ["app"]]);
      assert.deepEqual((await rpc(profile, "initialize")).result.capabilities, { tools: {}, resources: {} });
      assert.equal((await rpc(profile, "resources/list")).result.resources[0].uri, PEOPLE_TABLE_URI);
    });
  }
  it("the listed version keeps the directory's style on the table's tools", async () => {
    const tools = (await rpc("directory", "tools/list")).result.tools.filter((t: any) => t.name.startsWith("people_table_"));
    assert.deepEqual(tools.map((t: any) => t.annotations.readOnlyHint), [true, false, false]);
    for (const t of tools) {
      assert.match(t.description, /uses no credits|Uses credits/);
      // No tool text points to another tool (rejection note 1).
      assert.doesNotMatch(t.description, /instead|lead_|recent_searches|get_balance|call /);
    }
  });
  it("the listed version: search, press, next, charged once each", async () => {
    const d = async (name: string, args: unknown) => (await rpc("directory", "tools/call", { name, arguments: args })).result;
    const s = JSON.parse((await d("lead_search", { filters: { jobTitles: ["CTO"] } })).content[0].text);
    const press = () => d("people_table_contact", { search_id: s.search_id, lead_id: s.leads[0].id, type: "work_email", price_shown: 1 });
    const rs = await Promise.all([press(), press(), press()]);
    assert.ok(rs.every((r) => r.structuredContent.value === "nila@example.com"));
    assert.equal((await d("people_table_next", { search_id: s.search_id, last_lead_id: s.leads.at(-1).id, price_shown: 5 })).structuredContent.people.length, 10);
    const e = JSON.parse((await d("lead_enrich", { lead_id: s.leads[0].id })).content[0].text);
    assert.deepEqual(e.work_email, ["nila@example.com"]);
    assert.equal("email" in e, false);
    assert.equal(backend.spent, 11);
  });
  it("no host has test tools or made-up people", async () => {
    for (const host of [TABLE, DIRECTORY]) {
      const profile = profileForUrl(host);
      const all = JSON.stringify([await rpc(profile, "tools/list"), await rpc(profile, "resources/read", { uri: PEOPLE_TABLE_URI })]);
      assert.doesNotMatch(all, /_test|Sampleton|example\.com|[Tt]est data/);
      assert.equal((await rpc(profile, "tools/call", { name: "people_table_test" })).error.code, -32601);
    }
  });
});

describe("people table: the page", () => {
  const read = async () => (await rpc("full", "resources/read", { uri: PEOPLE_TABLE_URI })).result.contents[0];
  it("can be read, loads nothing from outside, and is never a blank box", async () => {
    const page = await read();
    assert.equal(page.mimeType, "text/html;profile=mcp-app");
    assert.doesNotMatch(page.text, /<(script|link|img)[^>]+(src|href)=/);
    assert.match(page.text.split("<script>")[0], /Finding people…/);
    assert.equal((await rpc("full", "resources/list")).result.resources[0].text, undefined);
  });
  it("an older address, kept by an app, still gets a page", async () => {
    const old = (await rpc("full", "resources/read", { uri: "ui://peakai/people-table-3.html" })).result.contents[0];
    assert.equal(old.uri, "ui://peakai/people-table-3.html");
    assert.equal(old.text, (await read()).text);
    assert.equal((await rpc("full", "resources/read", { uri: "ui://peakai/other.html" })).error.code, -32002);
  });
  it("shows the PeakAI logo before any script runs, in both colours", async () => {
    const html = (await read()).text.split("<script>")[0];
    assert.match(html, /<svg class="logo"[^>]+aria-label="PeakAI">/);
    assert.match(html, /--word: #111827;[\s\S]+data-theme="dark"[\s\S]+--word: #ffffff;/);
  });
  it("has a valid script", async () => {
    const { text } = await read();
    assert.doesNotThrow(() => new Function(/<script>([\s\S]*)<\/script>/.exec(text)![1]!));
  });
});

describe("people table: lead_search answers as before", () => {
  it("same answer with and without the table behind it, in text only", async () => {
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    const real = crypto.randomUUID;
    const run = async (ctx: any) => {
      backend = new FakeBackend();
      globalThis.fetch = backend.fetch as typeof fetch;
      let n = 0;
      (crypto as any).randomUUID = () => ids[0]!.slice(0, -2) + String(10 + n++);
      try {
        return await call("lead_search", { filters: { jobTitles: ["CTO"] } }, ctx);
      } finally {
        (crypto as any).randomUUID = real;
      }
    };
    const withTable = await run(undefined);
    assert.deepEqual(withTable, await run(caller));
    assert.deepEqual(Object.keys(withTable), ["content"]);
  });
  it("a search the user paid for never fails because of the table", async () => {
    const broken = { call: async () => { throw new Error("down"); } };
    const err = console.error;
    console.error = () => {};
    const r = await call("lead_search", { filters: {} }, { ...caller, guard: broken });
    console.error = err;
    assert.equal(r.isError, undefined);
    assert.equal(JSON.parse(r.content[0].text).leads.length, 10);
  });
});

describe("people table: one contact is charged once", () => {
  it("five presses at the same moment, and one later", async () => {
    const s = await search();
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => press(s, 0, "phone_no", 5)));
    rs.push(await press(s, 0, "phone_no", 5));
    assert.equal(only("phone_no"), 1);
    assert.equal(new Set(rs.map((r) => r.structuredContent.value)).size, 1);
    assert.match(rs[0].structuredContent.value, /555-01/);
    assert.equal(rs[5].structuredContent.credits, 90);
  });
  it("the stand-in backend does charge twice without the guard", async () => {
    const s = await search();
    for (const _ of [1, 2]) await call("lead_enrich", { lead_id: s.leads[0].id, types: ["phone_no"] }, caller);
    assert.equal(only("phone_no"), 2);
  });
  it("opened again: paid contacts and misses are back, free", async () => {
    const s = await search();
    await press(s, 0, "work_email", 1);
    await press(s, 1, "phone_no", 5);
    const before = backend.spent;
    const st = (await state(s)).structuredContent;
    assert.equal(st.contacts[`${s.leads[0].id}:work_email`], "nila@example.com");
    assert.equal(st.contacts[`${s.leads[1].id}:phone_no`], null);
    assert.equal(Object.keys(st.contacts).length, 2);
    assert.deepEqual(st.prices, { work_email: 1, phone_no: 5 });
    assert.equal(st.filters, "Head of Sales");
    assert.equal(backend.spent, before);
  });
  it("a press that finds nothing costs nothing, and isn't looked up twice", async () => {
    const s = await search();
    const before = backend.spent;
    for (const _ of [1, 2]) {
      const r = (await press(s, 1, "phone_no", 5)).structuredContent;
      assert.equal(r.value, null);
      assert.match(r.message, /No credits were used/);
    }
    assert.equal(backend.spent, before);
    assert.equal(backend.calls.filter((p) => p === "/mcp/search-enrich").length, 1);
  });
  it("the same person in a later search comes back free", async () => {
    const a = await search();
    await press(a, 0, "work_email", 1);
    const b = await search();
    assert.notEqual(a.leads[0].id, b.leads[0].id);
    const r = (await press(b, 0, "work_email", 1)).structuredContent;
    assert.equal(r.value, "nila@example.com");
    assert.match(r.message, /not charged again/);
    assert.equal(only("work_email"), 1);
  });
  it("the same person in two open tables, pressed in both at once", async () => {
    const [a, b] = [await search(), await search()];
    const rs = await Promise.all([press(a, 0, "phone_no", 5), press(b, 0, "phone_no", 5)]);
    assert.equal(only("phone_no"), 1);
    assert.equal(rs[0].structuredContent.value, rs[1].structuredContent.value);
  });
  it("lost in one search, asked for again in the next: never pays again", async () => {
    const a = await search();
    backend.trouble = (p) => (p === "/mcp/search-enrich" ? "drop" : undefined);
    await press(a, 0, "phone_no", 5);
    backend.trouble = () => undefined;
    backend.rows.forEach((r) => (r.linked = false));
    const b = await search();
    assert.equal((await press(b, 0, "phone_no", 5)).structuredContent.error.code, "running");
    clock += 11 * MINUTE;
    await press(b, 0, "phone_no", 5);
    assert.equal(only("phone_no"), 1);
  });
  it("the answer is lost after the charge: pressing again never pays again", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/search-enrich" ? "drop" : undefined);
    const r = await press(s, 0, "phone_no", 5);
    assert.equal(r.structuredContent.error.code, "unsure");
    backend.trouble = () => undefined;
    assert.match((await press(s, 0, "phone_no", 5)).structuredContent.value, /555-01/);
    assert.equal(only("phone_no"), 1);
  });
  it("lost, charged, and not saved on the person: still never pays again", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/search-enrich" ? "drop" : undefined);
    await press(s, 0, "phone_no", 5);
    backend.trouble = () => undefined;
    backend.rows.forEach((r) => (r.linked = false));
    assert.equal((await press(s, 0, "phone_no", 5)).structuredContent.error.code, "running");
    assert.deepEqual((await state(s)).structuredContent.running, [`${s.leads[0].id}:phone_no`]);
    clock += 11 * MINUTE;
    await press(s, 0, "phone_no", 5);
    await press(s, 0, "phone_no", 5);
    assert.equal(only("phone_no"), 1);
  });
  it("the call never reached the backend: later it works, charged once", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/search-enrich" ? "unreachable" : undefined);
    assert.equal((await press(s, 0, "phone_no", 5)).structuredContent.error.code, "unsure");
    assert.equal(only("phone_no"), 0);
    backend.trouble = () => undefined;
    assert.equal((await press(s, 0, "phone_no", 5)).structuredContent.error.code, "running");
    clock += 11 * MINUTE;
    assert.match((await press(s, 0, "phone_no", 5)).structuredContent.value, /555-01/);
    assert.equal(only("phone_no"), 1);
    assert.equal(only("export"), 0);
  });
  it("found once but no longer readable: says so, doesn't pay again", async () => {
    const s = await search();
    await press(s, 0, "phone_no", 5);
    backend.rows.forEach((r) => (r.linked = false));
    assert.equal((await press(s, 0, "phone_no", 5)).structuredContent.error.code, "already_paid");
    assert.equal(only("phone_no"), 1);
  });
  it("the server restarts in the middle: what was started is still known", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/search-enrich" ? "drop" : undefined);
    await press(s, 0, "phone_no", 5);
    backend.rows.forEach((r) => (r.linked = false));
    backend.trouble = () => undefined;
    core = new PeopleGuardCore(store as any, () => clock);
    assert.equal((await press(s, 0, "phone_no", 5)).structuredContent.error.code, "running");
    assert.equal(only("phone_no"), 1);
  });
});

describe("people table: what stops a charge", () => {
  it("a price that isn't the one on the button", async () => {
    const s = await search();
    const before = backend.spent;
    backend.prices.phone_no = 9;
    const r = (await press(s, 0, "phone_no", 5)).structuredContent;
    assert.equal(r.error.code, "price_changed");
    assert.equal(r.prices.phone_no, 9);
    assert.equal(backend.spent, before);
  });
  it("not enough credits, and different presses can't overspend", async () => {
    backend.credits = 7; // 2 left after the search
    const s = await search();
    assert.equal((await press(s, 0, "phone_no", 5)).structuredContent.error.code, "out_of_credits");
    const rs = await Promise.all([0, 1, 2, 4].map((i) => press(s, i, "work_email", 1)));
    assert.ok(rs.filter((r) => r.isError).length >= 1);
    assert.ok(backend.credits >= 0 && backend.credits === 7 - backend.spent);
  });
  it("a refusal doesn't leave the button stuck", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/search-enrich" ? 429 : undefined);
    const r = await press(s, 0, "work_email", 1);
    assert.match(r.structuredContent.error.message, /Too many requests.*No credits were used/);
    backend.trouble = () => undefined;
    assert.equal((await press(s, 0, "work_email", 1)).structuredContent.value, "nila@example.com");
  });
  it("unlimited accounts stay refused, with the backend's own words", async () => {
    const s = await search();
    const before = backend.spent;
    backend.unlimited = true;
    for (const r of [await press(s, 0, "phone_no", 5), await state(s), await nextPage(s, lastId(s)), await call("lead_search", { filters: {} })]) {
      assert.ok(r.isError);
      assert.match(r.content[0].text, /isn't part of the unlimited plan/);
    }
    assert.equal(backend.spent, before);
  });
  it("a made-up sign-in for someone else's account gets nothing", async () => {
    const s = await search();
    await press(s, 0, "work_email", 1);
    const before = backend.spent;
    const bad = { ...caller, jwt: token("user-1", true) };
    const ctx = { ...bad, guard: guard(bad) };
    for (const r of [await press(s, 0, "work_email", 1, ctx), await press(s, 2, "phone_no", 5, ctx), await state(s, ctx)]) {
      assert.ok(r.isError);
      assert.doesNotMatch(JSON.stringify(r), /nila@|Sampleton/);
    }
    assert.equal(backend.spent, before);
  });
  it("personal email can't be asked for from the table, and nothing is looked up without a press", async () => {
    const s = await search();
    assert.ok((await press(s, 0, "email", 1)).isError);
    await state(s);
    assert.ok(!backend.calls.some((p) => /enrich|export/.test(p)));
  });
  it("without its guard the buttons don't pay, they say so", async () => {
    const s = await search();
    const r = await press(s, 0, "phone_no", 5, caller);
    assert.equal(r.structuredContent.error.code, "unavailable");
    assert.equal(only("phone_no"), 0);
  });
});

describe("people table: the next people are charged once", () => {
  it("three presses at once: one page, one charge, the same people", async () => {
    const s = await search();
    const rs = await Promise.all([1, 2, 3].map(() => nextPage(s, lastId(s))));
    assert.equal(only("search"), 2);
    assert.equal(backend.spent, 10);
    for (const r of rs) assert.deepEqual(r.structuredContent.people.map((p: any) => p.id), rs[0].structuredContent.people.map((p: any) => p.id));
    assert.deepEqual(rs.map((r) => r.structuredContent.credits_charged), [5, 0, 0]);
  });
  it("opened again: the added people are there, in order, and Next goes on from there", async () => {
    const s = await search();
    const p2 = (await nextPage(s, lastId(s))).structuredContent.people;
    backend.rows.reverse();
    const st = (await state(s)).structuredContent;
    assert.deepEqual(st.people.map((p: any) => p.id), [...s.leads, ...p2].map((p: any) => p.id));
    assert.equal(backend.spent, 10);
    const p3 = (await nextPage(s, p2.at(-1).id)).structuredContent;
    assert.equal(p3.people.length, 10);
    assert.equal(backend.rows.length, 30);
  });
  it("the page is lost after the charge: it comes back free", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/lead-search" ? "drop" : undefined);
    assert.equal((await nextPage(s, lastId(s))).structuredContent.error.code, "unsure");
    backend.trouble = () => undefined;
    const r = (await nextPage(s, lastId(s))).structuredContent;
    assert.equal(r.people.length, 10);
    assert.equal(r.credits_charged, 0);
    assert.equal(backend.spent, 10);
  });
  it("the page never reached the backend: wait, then charged once", async () => {
    const s = await search();
    backend.trouble = (p) => (p === "/mcp/lead-search" ? "unreachable" : undefined);
    await nextPage(s, lastId(s));
    backend.trouble = () => undefined;
    assert.equal((await nextPage(s, lastId(s))).structuredContent.error.code, "running");
    clock += 3 * MINUTE;
    assert.equal((await nextPage(s, lastId(s))).structuredContent.people.length, 10);
    assert.equal(backend.spent, 10);
  });
  it("the button's number and price are the most it can cost", async () => {
    backend.total = 13;
    const s = await search();
    const st = (await state(s)).structuredContent;
    assert.deepEqual([st.next, st.ended], [{ rows: 3, cost: 2 }, false]);
    assert.equal((await nextPage(s, lastId(s), 5)).structuredContent.error.code, "price_changed");
    const r = (await nextPage(s, lastId(s), 2)).structuredContent;
    assert.equal(r.people.length, 3);
    assert.equal(r.credits_charged, 2);
    assert.deepEqual([r.next, r.ended], [null, true]);
  });
  /** Presses Next until it is gone. Returns everyone's place in the search, and the prices on the button. */
  async function toTheEnd(s: any) {
    const prices: number[] = [];
    let last = lastId(s);
    let next = (await state(s)).structuredContent.next;
    while (next) {
      assert.ok(prices.length < 30, "Next never ends");
      prices.push(next.cost);
      const r = (await nextPage(s, last, next.cost)).structuredContent;
      assert.equal(r.error, undefined);
      assert.ok(r.people.length <= next.rows && r.credits_charged <= next.cost);
      last = r.people.at(-1)?.id ?? last;
      next = r.next;
    }
    const st = (await state(s)).structuredContent;
    assert.equal(st.ended, true);
    return { who: st.people.map((p: any) => backend.rows.find((r) => r.id === p.id)!.who), prices };
  }
  for (const total of [18, 30, 60, 240]) {
    it(`${total} found, 10 at a time: Next shows everyone once, in order, and stops`, async () => {
      backend.total = total;
      backend.credits = 500;
      const { who, prices } = await toTheEnd(await search());
      assert.deepEqual(who, Array.from({ length: total }, (_, i) => i));
      assert.equal(prices.length, Math.ceil(total / 10) - 1);
      assert.equal(backend.spent, total / 2);
    });
  }
  it("people the filters leave out: short pages, and Next ends when the backend says so", async () => {
    backend.total = 60;
    backend.hidden = (w) => w >= 12 && w < 57;
    const s = await search();
    const { who } = await toTheEnd(s);
    assert.deepEqual(who, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 57, 58, 59]);
    // 10 people, then 2, then 3, each rounded up.
    assert.equal(backend.spent, 5 + 1 + 2);
  });
  it("a page with no one new is free, and Next goes on after it", async () => {
    backend.total = 100;
    backend.hidden = (w) => w >= 10 && w < 80;
    const s = await search();
    const r = (await nextPage(s, lastId(s))).structuredContent;
    assert.deepEqual([r.people.length, r.credits_charged, r.ended], [0, 0, false]);
    const r2 = (await nextPage(s, lastId(s))).structuredContent;
    assert.equal(backend.rows.find((x) => x.id === r2.people[0].id)!.who, 80);
  });
  it("a search from before this version has no end written down: Next goes by the total", async () => {
    backend.total = 60;
    const s = await search();
    delete (store.map.get(`s:${s.search_id}`) as any).more;
    assert.deepEqual((await state(s)).structuredContent.next, { rows: 10, cost: 5 });
  });
  it("the first page asked for again in the chat: free, says so, and Next stays ended", async () => {
    backend.total = 18;
    const s = await search();
    await toTheEnd(s);
    const spent = backend.spent;
    const again = await search({ search_id: s.search_id, page: 1 });
    assert.deepEqual(again.lead_ids, s.lead_ids);
    assert.match(again.message, /Charged 0 credits/);
    assert.equal(backend.spent, spent);
    assert.deepEqual([(await state(s)).structuredContent.next, (await state(s)).structuredContent.ended], [null, true]);
  });
  it("not enough credits for the next people: nobody is skipped after topping up", async () => {
    const s = await search();
    backend.credits = 5;
    backend.trouble = (p) => { if (p === "/mcp/lead-search") backend.credits = 1; return undefined; };
    assert.equal((await nextPage(s, lastId(s))).structuredContent.error.code, "out_of_credits");
    backend.trouble = () => undefined;
    backend.credits = 50;
    const r = (await nextPage(s, lastId(s))).structuredContent;
    assert.deepEqual(r.people.map((p: any) => backend.rows.find((x) => x.id === p.id)!.who), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });
  it("the chat's note offers more rows only while there are some", async () => {
    backend.total = 18;
    const s = await search();
    assert.match(s.note, /same search_id|reuse search_id/);
    const p2 = await search({ search_id: s.search_id, page: 2 });
    assert.equal(p2.count, 8);
    assert.doesNotMatch(p2.note, /More rows/);
  });
  it("the chat asking for the next page in words counts too", async () => {
    const s = await search();
    const p2 = await search({ search_id: s.search_id, page: 2 });
    const r = (await nextPage(s, lastId(s))).structuredContent;
    assert.deepEqual(r.people.map((p: any) => p.id), p2.leads.map((l: any) => l.id));
    assert.equal(backend.spent, 10);
  });
});

describe("people table: lead_enrich in the chat", () => {
  it("doesn't pay again for what the table already got", async () => {
    const s = await search();
    await press(s, 0, "work_email", 1);
    const r = JSON.parse((await call("lead_enrich", { lead_id: s.leads[0].id, types: ["work_email", "phone_no"] })).content[0].text);
    assert.deepEqual(r.work_email, ["nila@example.com"]);
    assert.match(r.phone_no[0], /555-01/);
    assert.deepEqual(r.already_paid, ["work_email"]);
    assert.equal(only("work_email"), 1);
    assert.equal(only("phone_no"), 1);
  });
  it("first time: the same answer as before", async () => {
    const s = await search();
    const a = JSON.parse((await call("lead_enrich", { lead_id: s.leads[2].id, types: ["work_email"] })).content[0].text);
    const b = JSON.parse((await call("lead_enrich", { lead_id: s.leads[2].id, types: ["work_email"] }, caller)).content[0].text);
    assert.deepEqual(a, b);
  });
  it("a lead the table never saw goes to the backend as before", async () => {
    const s = await search();
    store.map.clear();
    const r = JSON.parse((await call("lead_enrich", { lead_id: s.leads[0].id, types: ["work_email"] })).content[0].text);
    assert.deepEqual(r.work_email, ["nila@example.com"]);
  });
  it("one type refused: the paid one is still returned", async () => {
    const s = await search();
    backend.credits = 3;
    const r = JSON.parse((await call("lead_enrich", { lead_id: s.leads[0].id, types: ["work_email", "phone_no"] })).content[0].text);
    assert.deepEqual(r.work_email, ["nila@example.com"]);
    assert.match(r.errors.phone_no, /Not enough credits/);
  });
});

describe("people table: the tools that take a profile address", () => {
  const url = "https://in.linkedin.com/in/P0/?x=1"; // Nila, written another way
  for (const profile of ["full", "directory"] as const) {
    it(`${profile}: a contact the table got isn't paid for again`, async () => {
      const ask = async (name: string, args: unknown) =>
        JSON.parse((await rpc(profile, "tools/call", { name, arguments: args })).result.content[0].text);
      const s = await search();
      await press(s, 0, "work_email", 1);
      await press(s, 0, "phone_no", 5);
      const before = backend.spent;
      const mail = await ask("find_work_email", { profile_url: url });
      assert.deepEqual(mail.work_email, ["nila@example.com"]);
      assert.equal(mail.credits_charged, 0);
      assert.match((await ask("find_phone", { profile_url: url })).phone_no[0], /555-01/);
      const bulk = await ask("bulk_lookup", { type: "work_email", profile_urls: [url] });
      assert.equal(bulk.found, 1);
      assert.equal(bulk.credits_charged_total, 0);
      assert.equal(backend.spent, before);
    });
  }
  it("a contact the table didn't get is looked up as always", async () => {
    const s = await search();
    await press(s, 0, "work_email", 1);
    await call("find_phone", { profile_url: url });
    await call("find_work_email", { profile_url: "https://www.linkedin.com/in/someone" });
    assert.equal(only("/mcp"), 2);
  });
  it("when the check fails, the look-up goes on as always", async () => {
    const broken = { call: async () => { throw new Error("down"); } };
    const err = console.error;
    console.error = () => {};
    const r = await call("find_work_email", { profile_url: url }, { ...caller, guard: broken });
    console.error = err;
    assert.deepEqual(JSON.parse(r.content[0].text).work_email, ["someone@example.com"]);
  });
});

describe("people table: what is kept", () => {
  it("ids and filters only: no name, email, number, profile address or sign-in", async () => {
    const s = await search();
    await press(s, 0, "work_email", 1);
    await press(s, 0, "phone_no", 5);
    await nextPage(s, lastId(s));
    assert.doesNotMatch(JSON.stringify([...store.map]), /nila|sampleton|@|202-555|linkedin|signed/i);
  });
  it("one user, one object", async () => {
    assert.equal(userIdOf(token("user-1")), "user-1");
    assert.equal(userIdOf("not-a-token"), null);
    assert.equal(guardFor(undefined, caller), undefined);
    const names: string[] = [];
    const ns = { idFromName: (n: string) => (names.push(n), n), get: () => ({}) } as any;
    assert.equal(guardFor(ns, { ...caller, jwt: "x" }), undefined);
    guardFor(ns, caller);
    assert.deepEqual(names, ["user-1"]);
  });
  it("the line under the title", () => {
    assert.equal(describeFilters({ jobTitles: ["CTO", "CIO", "VP Eng"], locations: ["Pune"], seniorityLevelIds: ["310"] }), "CTO, CIO +1 · Pune");
  });
});

describe("people table: several ticked people, one press", () => {
  const many = (s: any, at: number[], type: string, price_shown: number, ctx?: any) =>
    call("people_table_contact", { search_id: s.search_id, lead_ids: at.map((i) => s.leads[i].id), type, price_shown }, ctx);
  const values = (r: any) => r.structuredContent.results.map((x: any) => x.value ?? x.error?.code ?? null);

  it("each found contact is charged once, a miss is free", async () => {
    const s = await search();
    const r = await many(s, [0, 2, 3, 4], "work_email", 1);
    assert.deepEqual(values(r), ["nila@example.com", "tess@example.com", null, "priti@example.com"]);
    assert.equal(only("work_email"), 3);
    assert.equal(r.structuredContent.credits, 92);
    assert.match(r.structuredContent.message, /3 of 4 found/);
  });
  it("the same press three times at once, and ids given twice", async () => {
    const s = await search();
    await Promise.all([1, 2, 3].map(() => many(s, [0, 2, 4, 0], "phone_no", 5)));
    assert.equal(only("phone_no"), 3);
    assert.equal((await many(s, [0, 2, 4, 0], "phone_no", 5)).structuredContent.results.length, 3);
  });
  it("a single press in the middle of a bulk press", async () => {
    const s = await search();
    const bulk = many(s, [0, 2, 4], "phone_no", 5);
    const [one, r] = await Promise.all([press(s, 2, "phone_no", 5), bulk]);
    assert.equal(only("phone_no"), 3);
    assert.equal(one.structuredContent.value, r.structuredContent.results[1].value);
  });
  it("people already paid for come back free", async () => {
    const s = await search();
    await press(s, 0, "work_email", 1);
    await many(s, [0, 2], "work_email", 1);
    assert.equal(only("work_email"), 2);
  });
  it("credits run out partway: what was found is kept, nothing goes below zero, the rest is free", async () => {
    backend.credits = 7; // 2 left after the search
    const s = await search();
    const r = await many(s, [0, 2, 4, 5, 6], "work_email", 1);
    assert.equal(backend.credits, 0);
    assert.equal(only("work_email"), 2);
    assert.equal(values(r).filter((v: string) => v.includes("@")).length, 2);
    assert.equal(values(r).filter((v: string) => v === "out_of_credits").length, 3);
    backend.credits = 10;
    await many(s, [0, 2, 4, 5, 6], "work_email", 1);
    assert.equal(only("work_email"), 5);
  });
  it("emails then phones for the same people, and credits run out in the phones: everything found stays, charged once", async () => {
    backend.credits = 5 + 2 + 7; // the search, two emails, one phone and a bit
    const s = await search();
    await many(s, [0, 2], "work_email", 1);
    const r = await many(s, [0, 2], "phone_no", 5);
    assert.deepEqual([only("work_email"), only("phone_no"), backend.credits], [2, 1, 2]);
    assert.equal(values(r).filter((v: string) => v === "out_of_credits").length, 1);
    assert.equal(Object.keys((await state(s)).structuredContent.contacts).length, 3);
    backend.credits = 50;
    await Promise.all([many(s, [0, 2], "work_email", 1), many(s, [0, 2], "phone_no", 5), many(s, [0, 2], "phone_no", 5)]);
    assert.deepEqual([only("work_email"), only("phone_no")], [2, 2]);
  });
  it("one answer lost partway: the others arrive, and pressing again never pays again", async () => {
    const s = await search();
    backend.trouble = (p, b) => (p === "/mcp/search-enrich" && b.lead_id === s.leads[2].id ? "drop" : undefined);
    const r = await many(s, [0, 2, 4], "phone_no", 5);
    assert.equal(values(r)[1], "unsure");
    assert.equal(only("phone_no"), 3);
    backend.trouble = () => undefined;
    assert.ok(values(await many(s, [0, 2, 4], "phone_no", 5)).every((v: string) => /555-01/.test(v)));
    assert.equal(only("phone_no"), 3);
  });
  it("the whole answer is lost after the charge: the table gets everything back free", async () => {
    const s = await search();
    await many(s, [0, 2, 4], "phone_no", 5); // the app never saw this answer
    const before = backend.spent;
    assert.equal(Object.keys((await state(s)).structuredContent.contacts).length, 3);
    await many(s, [0, 2, 4], "phone_no", 5);
    assert.equal(backend.spent, before);
  });
  it("one person can't be opened: free, and the others still arrive", async () => {
    const s = await search();
    backend.trouble = (p, b) => (p === "/mcp/search-enrich" && b.lead_id === s.leads[2].id ? 422 : undefined);
    const r = await many(s, [0, 2, 4], "work_email", 1);
    assert.match(r.structuredContent.results[1].error.message, /No credits were/);
    assert.equal(only("work_email"), 2);
  });
  it("a changed price stops all of them, free", async () => {
    const s = await search();
    const before = backend.spent;
    backend.prices.phone_no = 9;
    assert.ok(values(await many(s, [0, 2], "phone_no", 5)).every((v: string) => v === "price_changed"));
    assert.equal(backend.spent, before);
  });
  it("bad lists are refused before any look-up, and unlimited accounts stay refused", async () => {
    const s = await search();
    const before = backend.calls.length;
    for (const lead_ids of [[], "x", ["nope"], Array.from({ length: 11 }, () => s.leads[0].id)]) {
      assert.ok((await call("people_table_contact", { search_id: s.search_id, lead_ids, type: "work_email", price_shown: 1 })).isError);
    }
    assert.ok((await call("people_table_contact", { search_id: s.search_id, type: "work_email", price_shown: 1 })).isError);
    assert.equal(backend.calls.length, before);
    backend.unlimited = true;
    assert.match((await many(s, [0], "work_email", 1)).structuredContent.results[0].error.message, /unlimited plan/);
  });
  it("another user's people can't be had in bulk either", async () => {
    const s = await search();
    await many(s, [0, 2], "work_email", 1);
    const bad = { ...caller, jwt: token("user-1", true) };
    assert.doesNotMatch(JSON.stringify(await many(s, [0, 2], "work_email", 1, { ...bad, guard: guard(bad) })), /@example/);
  });
});

describe("people table: a pasted list and an export", () => {
  const urls = ["https://www.linkedin.com/in/jane-sample", "https://in.linkedin.com/in/jane-sample/", "https://www.linkedin.com/in/joe-sample"];
  it("bulk_lookup: same text and same charge as without the table", async () => {
    const a = await call("bulk_lookup", { type: "work_email", profile_urls: urls }, caller);
    const charged = backend.spent;
    backend = new FakeBackend();
    globalThis.fetch = backend.fetch as typeof fetch;
    assert.deepEqual(await call("bulk_lookup", { type: "work_email", profile_urls: urls }), a);
    assert.deepEqual(Object.keys(a), ["content"]);
    assert.equal(backend.spent, charged);
    assert.equal(charged, 2);
  });
  it("export_leads: the table gets exactly the exported people, with their contacts, free", async () => {
    const s = await search();
    const ids = [s.leads[4].id, s.leads[0].id];
    const r = await call("export_leads", { search_id: s.search_id, lead_ids: ids, types: ["work_email"] });
    assert.deepEqual(Object.keys(r), ["content"]);
    const before = backend.spent;
    const st = (await call("people_table_state", { search_id: s.search_id, lead_ids: ids, only: true })).structuredContent;
    assert.deepEqual(st.people.map((p: any) => p.name), ["Priti Fakenham", "Nila Sampleton"]);
    assert.equal(st.contacts[`${ids[1]}:work_email`], "nila@example.com");
    assert.deepEqual([st.total, st.next], [2, null]);
    assert.match(st.view_url, /search-view/);
    // A press afterwards doesn't pay for what the export found.
    await call("people_table_contact", { search_id: s.search_id, lead_ids: ids, type: "work_email", price_shown: 1 });
    assert.equal(backend.spent, before);
  });
});
