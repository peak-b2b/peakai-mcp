// A stand-in for peakai-backend that charges the way the real one does (read
// from its code, 45d5dcc): a personal account pays again for a repeated
// look-up, and calls at the same moment are all charged. The next page of a
// search goes on from the first person not shown. Everybody is invented.

const PEOPLE: Array<[string, string, string, string]> = [
  ["Nila Sampleton", "Head of Sales", "Example Foods", "Bengaluru, India"],
  ["Arjun Demowala", "VP Sales", "Sample Robotics", "Mumbai, India"],
  ["Tess Mockford", "Sales Director, South Asia", "Placeholder Bank", "Singapore"],
  ["Omar Dummett", "Regional Sales Manager", "Trial Motors", "Dubai, UAE"],
  ["Priti Fakenham", "Chief Revenue Officer", "Testcase Health", "Pune, India"],
  ["Leo Testerman", "Head of Sales", "Mockup Media", "London, UK"],
  ["Kavya Pretendal", "Director of Sales", "Dummy Logistics", "Hyderabad, India"],
  ["Sam Notreal", "VP Sales, Enterprise", "Specimen Software", "Austin, USA"],
  ["Ines Makebelieve", "Sales Lead", "Example Energy", "Madrid, Spain"],
  ["Dev Trialwar", "Head of Inside Sales", "Sample Insurance", "Delhi, India"],
  ["Zoe Examplar", "Commercial Director", "Pretend Pharma", "Toronto, Canada"],
  ["Hugo Standin", "Head of Sales", "Fictional Freight", "Berlin, Germany"],
];

interface Row {
  id: string; sid: string; who: number; status: string; created_at: string; vanity: string | null; linked: boolean;
}
type Contact = "phone_no" | "email" | "work_email";

export class FakeBackend {
  credits: number;
  total: number;
  prices: Record<string, number> = { phone_no: 5, email: 1, work_email: 1, enrich: 1, reverse_lookup: 1 };
  unlimited = false;
  now: () => number = Date.now;
  /** How long a look-up or search takes. */
  delay = 20;
  rows: Row[] = [];
  /** What each search call showed. */
  pages: Array<{ sid: string; filters: string; page: number; limit: number; rows: Row[]; next: number; more: boolean }> = [];
  /** People the backend's own filters leave out. They still count in the total. */
  hidden: (who: number) => boolean = () => false;
  /** Every charge, in order. */
  charges: Array<{ what: string; amount: number }> = [];
  /** Settled look-ups: `${row}:${type}`. */
  tried = new Set<string>();
  /** `${who}:${type}` this user paid for. */
  paid = new Set<string>();
  calls: string[] = [];
  /** Return a status to answer with, or "drop" to do the work and lose the answer. */
  trouble: (path: string, body: any) => number | "drop" | "unreachable" | undefined = () => undefined;
  private n = 0;

  constructor(credits = 100, total = 240) {
    this.credits = credits;
    this.total = total;
  }

  get spent(): number {
    return this.charges.reduce((s, c) => s + c.amount, 0);
  }
  person(who: number) {
    const [name, title, company, location] = PEOPLE[who % PEOPLE.length]!;
    const k = Math.floor(who / PEOPLE.length);
    return { name: k ? `${name} ${k + 1}` : name, title, company, location };
  }
  /** Arjun has no phone number and Omar no work email. */
  private contact(who: number, type: Contact): string[] | null {
    if ((who % 12 === 1 && type === "phone_no") || (who % 12 === 3 && type === "work_email")) return null;
    if (type === "phone_no") return [`+1 202-555-01${String((who % 90) + 10)}`];
    const first = this.person(who).name.split(" ")[0]!.toLowerCase();
    return [type === "work_email" ? `${first}@example.com` : `${first}@example.org`];
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const path = new URL(String(input)).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    this.calls.push(path);
    const auth = new Headers(init.headers).get("authorization") ?? "";
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (this.unlimited) return json({ code: "MCP_NOT_IN_PLAN", error: "MCP isn't part of the unlimited plan. No credits were used." }, 403);
    if (!auth.includes(".") || auth.endsWith(".forged")) return json({ error: "Invalid or expired access token" }, 401);
    const t = this.trouble(path, body);
    if (t === "unreachable") throw new TypeError("fetch failed");
    if (typeof t === "number") return json({ error: "x" }, t);
    const res = await this.answer(path, body, json);
    if (t === "drop") throw new TypeError("connection lost");
    return res;
  };

  private async answer(path: string, body: any, json: (b: unknown, s?: number) => Response): Promise<Response> {
    const wait = () => new Promise((r) => setTimeout(r, this.delay));
    if (path === "/mcp/balance") return json({ credits: this.credits, account_type: "user", pricing: this.prices, plan: "starter", is_unlimited: false });
    if (path === "/mcp") {
      await wait();
      this.charge("/mcp", this.prices[body.type]!);
      return json({ linkedin_url: body.profile_url, from_cache: false, credits_charged: this.prices[body.type], credits_remaining: this.credits, [body.type]: ["someone@example.com"] });
    }
    if (path === "/mcp/lead-search") {
      const sid = body.search_id ?? crypto.randomUUID();
      const filters = JSON.stringify(body.filters);
      const limit = Math.min(25, body.limit ?? 10);
      // Read before the wait, so two calls at the same moment get, and pay for, the same people.
      const before = this.rows.filter((r) => r.sid === sid);
      const seen = new Set(before.map((r) => r.who));
      const notes = this.pages.filter((p) => p.sid === sid && p.filters === filters);
      await wait();
      const reply = (rows: Row[], cost: number, more: boolean) =>
        json({
          search_id: sid, total: this.total, count: rows.length, has_more: more, credits_charged: cost, view_url: `https://build.thepeakai.com/search-view/${sid}`,
          leads: rows.map((r) => ({ id: r.id, linkedin_url: `https://www.linkedin.com/in/ACwAA${r.who}`, ...this.person(r.who), status: "listed" })),
        });
      const same = notes.find((p) => p.page === body.page && p.rows.length && p.limit >= limit);
      if (same) return reply(same.rows.slice(0, limit), 0, same.more);

      // Vendor pages of 25. Goes on from the first person not shown, over two of them at most.
      const plain = limit === 25 && notes.every((p) => p.limit === 25);
      let at = plain || !before.length ? body.page : notes.length ? notes.at(-1)!.next : Math.floor(before.length / 25) + 1;
      const who: number[] = [];
      let more = false;
      for (let reads = 1; ; reads++) {
        const page = Array.from({ length: Math.max(0, Math.min(25, this.total - (at - 1) * 25)) }, (_, i) => (at - 1) * 25 + i);
        const unseen = page.filter((w) => !this.hidden(w) && !seen.has(w));
        const take = unseen.slice(0, limit - who.length);
        who.push(...take);
        if (unseen.length > take.length) { more = true; break; }
        more = this.total > at * 25;
        at++;
        if (!more || plain || !before.length || reads === 2 || who.length === limit) break;
      }
      const fresh = who.map((w): Row => ({ id: crypto.randomUUID(), sid, who: w, status: "listed", created_at: new Date(this.now() + this.n++).toISOString(), vanity: null, linked: false }));
      const cost = Math.ceil(fresh.length * 0.5);
      // Refused for lack of credits: these people were never shown, so the next try finds them again.
      if (cost > this.credits) return json({ error: "Not enough credits. Please recharge." }, 402);
      this.rows.push(...fresh);
      this.pages.push({ sid, filters, page: body.page, limit, rows: fresh, next: at, more });
      if (cost) this.charge("search", cost);
      fresh.forEach((r) => (r.status = "exported"));
      return reply(fresh, cost, more);
    }
    if (path.startsWith("/mcp/searches/")) {
      const rows = this.rows.filter((r) => r.sid === path.split("/").pop());
      if (!rows.length) return json({ error: "Search not found" }, 404);
      return json({
        leads: rows.map((r) => ({
          id: r.id, ...this.person(r.who), linkedin_url: r.vanity ?? `https://www.linkedin.com/in/ACwAA${r.who}`, status: r.status, created_at: r.created_at,
          ...Object.fromEntries((["phone_no", "email", "work_email"] as const).map((t) => [t, r.linked && this.paid.has(`${r.who}:${t}`) ? this.contact(r.who, t) : null])),
        })),
      });
    }
    if (path === "/mcp/search-enrich") {
      const row = this.rows.find((r) => r.id === body.lead_id);
      if (!row) return json({ error: "Lead not found" }, 404);
      const out = await this.lookup(row, body.types, wait);
      return out ? json(out) : json({ error: "Not enough credits. Please recharge." }, 402);
    }
    if (path === "/mcp/lead-export") {
      const rows = this.rows.filter((r) => r.sid === body.search_id && body.lead_ids.includes(r.id));
      for (const r of rows) {
        const missing = (body.enrich_types ?? []).filter((t: Contact) => !this.tried.has(`${r.id}:${t}`) && !(r.linked && this.paid.has(`${r.who}:${t}`)));
        if (missing.length) await this.lookup(r, missing, wait);
      }
      const fee = rows.filter((r) => r.status !== "exported").length;
      if (fee) this.charge("export", Math.max(2, Math.floor(fee / 2)));
      return json({
        enriched_count: 1, credits_charged: 0, credits_remaining: null, charged_rows: fee,
        leads: rows.map((r) => ({ id: r.id, ...Object.fromEntries((["phone_no", "email", "work_email"] as const).map((t) => [t, r.linked && this.paid.has(`${r.who}:${t}`) ? this.contact(r.who, t) : null])) })),
      });
    }
    return json({ error: "no such path" }, 404);
  }

  private async lookup(row: Row, types: Contact[], wait: () => Promise<unknown>): Promise<Record<string, unknown> | null> {
    const out: Record<string, unknown> = { lead_id: row.id, ...this.person(row.who), vanity_url: `https://www.linkedin.com/in/p${row.who}`, phone_no: null, email: null, work_email: null };
    for (const t of types) {
      if (this.credits < this.prices[t]!) return null;
      await wait();
      const v = this.contact(row.who, t);
      this.tried.add(`${row.id}:${t}`);
      if (!v) continue;
      // The charge itself is refused when a look-up at the same moment took the credits.
      if (this.credits < this.prices[t]!) return null;
      this.charge(t, this.prices[t]!);
      this.paid.add(`${row.who}:${t}`);
      out[t] = v;
    }
    row.vanity = `https://www.linkedin.com/in/p${row.who}`;
    row.linked = true;
    return out;
  }
  private charge(what: string, amount: number) {
    this.credits -= amount;
    this.charges.push({ what, amount });
  }
}

/** A sign-in that looks like a real one. `bad` is refused by the backend. */
export function token(user: string, bad = false): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "");
  return `${b64({ alg: "RS256" })}.${b64({ "https://hasura.io/jwt/claims": { "x-hasura-user-id": user } })}.${bad ? "forged" : "signed"}`;
}

/** Durable Object storage in memory. Copies values, as the real one does. */
export class MemoryStore {
  map = new Map<string, unknown>();
  async get(key: string | string[]): Promise<any> {
    if (!Array.isArray(key)) return structuredClone(this.map.get(key));
    return new Map(key.filter((k) => this.map.has(k)).map((k) => [k, structuredClone(this.map.get(k))]));
  }
  async put(entries: Record<string, unknown>) {
    if (Object.keys(entries).length > 128) throw new Error("too many keys");
    for (const [k, v] of Object.entries(entries)) this.map.set(k, structuredClone(v));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
}
