import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleMcp, type Profile } from "../src/mcp";
import { PEOPLE_TABLE_URI } from "../src/people-table";
import worker from "../src/table-test";
import { profileForUrl } from "../src/validate";

// The people table test: invented people, pretend credits, no backend.
async function rpc(profile: Profile, method: string, params?: unknown): Promise<any> {
  return handleMcp({ jsonrpc: "2.0", id: 1, method, params }, { jwt: "", apiBase: "" }, profile);
}
async function call(name: string, args: unknown = {}): Promise<any> {
  return (await rpc("table-test", "tools/call", { name, arguments: args })).result;
}
const reveal = (s: any, lead: number, type: string, price_shown: number) =>
  call("people_table_test_reveal", { search_id: s.search_id, lead_id: s.leads[lead].id, type, price_shown });

describe("people table: live hosts don't change", () => {
  for (const host of ["https://mcp.linkedinenrich.com/mcp", "https://mcp.thepeakai.com/mcp"]) {
    it(`${host} lists no table, no screens`, async () => {
      const profile = profileForUrl(host);
      const { tools } = (await rpc(profile, "tools/list")).result;
      assert.equal(tools.length, profile === "directory" ? 14 : 18);
      assert.ok(tools.every((t: any) => !t.name.startsWith("people_table") && t._meta === undefined));
      assert.deepEqual((await rpc(profile, "initialize")).result.capabilities, { tools: {} });
      assert.equal((await rpc(profile, "resources/list")).error.code, -32601);
      assert.equal((await rpc(profile, "resources/read", { uri: PEOPLE_TABLE_URI })).error.code, -32601);
      assert.equal((await rpc(profile, "tools/call", { name: "people_table_test" })).error.code, -32601);
    });
  }
});

describe("people table: what the chat app gets", () => {
  it("the tool points at a page that can be read, and nothing outside may load", async () => {
    const { tools } = (await rpc("table-test", "tools/list")).result;
    assert.equal(tools[0]._meta.ui.resourceUri, PEOPLE_TABLE_URI);
    assert.deepEqual(tools.slice(1).map((t: any) => t._meta.ui.visibility), [["app"], ["app"]]);
    const { resources } = (await rpc("table-test", "resources/list")).result;
    assert.equal(resources[0].text, undefined);
    const page = (await rpc("table-test", "resources/read", { uri: PEOPLE_TABLE_URI })).result.contents[0];
    assert.equal(page.mimeType, "text/html;profile=mcp-app");
    assert.doesNotMatch(page.text, /<(script|link|img)[^>]+(src|href)=/);
    // Words are on the page before any script runs, so it is never a blank box.
    assert.match(page.text.split("<script>")[0], /Finding people…/);
  });
  it("the page's script is valid", async () => {
    const page = (await rpc("table-test", "resources/read", { uri: PEOPLE_TABLE_URI })).result.contents[0].text;
    assert.doesNotThrow(() => new Function(/<script>([\s\S]*)<\/script>/.exec(page)![1]!));
  });
  it("the text answer holds everything the table holds", async () => {
    const r = await call("people_table_test");
    assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
    assert.equal(r.structuredContent.leads.length, 5);
    assert.deepEqual(r.structuredContent.credits, { used: 3, remaining: 37 });
  });
});

describe("people table: a press is charged once", () => {
  it("three presses at once and one later cost one price", async () => {
    const s = (await call("people_table_test")).structuredContent;
    const all = await Promise.all([1, 2, 3].map(() => reveal(s, 0, "phone_no", 5)));
    all.push(await reveal(s, 0, "phone_no", 5));
    assert.deepEqual(all.map((r) => r.structuredContent.credits_charged), [5, 0, 0, 0]);
    assert.equal(new Set(all.map((r) => r.structuredContent.value)).size, 1);
    assert.equal(all[3].structuredContent.credits.remaining, 32);
  });
  it("nothing found costs nothing", async () => {
    const s = (await call("people_table_test")).structuredContent;
    const r = (await reveal(s, 1, "phone_no", 5)).structuredContent;
    assert.equal(r.value, null);
    assert.equal(r.credits.remaining, 37);
  });
  it("a price that isn't the one on the button charges nothing", async () => {
    const s = (await call("people_table_test")).structuredContent;
    const r = await reveal(s, 0, "phone_no", 1);
    assert.ok(r.isError);
    assert.equal(r.structuredContent.error.code, "price_changed");
    assert.equal(r.structuredContent.credits.remaining, 37);
  });
  it("different presses at once can't spend more than is left", async () => {
    const s = (await call("people_table_test", { scenario: "low_credits" })).structuredContent; // 3 left
    const rs = await Promise.all([0, 1, 2, 4].map((i) => reveal(s, i, "work_email", 1)));
    assert.equal(rs.filter((r) => r.isError).length, 1);
    assert.equal((await call("people_table_test_state", { search_id: s.search_id })).structuredContent.credits.remaining, 0);
  });
  it("opened again, the table gets back what was paid for", async () => {
    const s = (await call("people_table_test")).structuredContent;
    await reveal(s, 0, "work_email", 1);
    const st = (await call("people_table_test_state", { search_id: s.search_id })).structuredContent;
    assert.equal(st.contacts[s.leads[0].id].work_email.value, "nila@example.com");
    assert.deepEqual(st.running, []);
  });
});

describe("people table: other states", () => {
  for (const [scenario, code] of [["error", "failed"], ["no_credits", "out_of_credits"]] as const) {
    it(`${scenario} is an error the table can draw and text can say`, async () => {
      const r = await call("people_table_test", { scenario });
      assert.ok(r.isError);
      assert.equal(r.structuredContent.error.code, code);
      assert.match(r.content[0].text, /No credits were used|Nothing was charged/);
    });
  }
  it("empty", async () => {
    const s = (await call("people_table_test", { scenario: "empty" })).structuredContent;
    assert.equal(s.total, 0);
    assert.equal(s.credits_charged, 0);
  });
});

describe("people table: its own worker", () => {
  const post = (body: string) => worker.fetch(new Request("https://t.test/mcp", { method: "POST", body }));
  it("serves only the three test tools", async () => {
    const res = (await (await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))).json()) as any;
    assert.equal(res.result.tools.length, 3);
    assert.ok(res.result.tools.every((t: any) => t.name.startsWith("people_table_test")));
  });
  it("answers bad input with a message", async () => {
    assert.equal((await post("{")).status, 400);
    assert.equal((await worker.fetch(new Request("https://t.test/x"))).status, 404);
  });
});
