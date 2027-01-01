import {
  BackendError,
  exportLeads,
  getCredits,
  getSearch,
  leadEnrich,
  leadSearch,
  type LeadSearchFilters,
  type SavedLead,
} from "./peakai";
import { profileKey } from "./tools";

/**
 * Keeps the people table from charging twice.
 *
 * The backend charges a personal account again when the same contact is asked
 * for again, and two calls at the same moment can both be charged. So every
 * paid press goes through this object, one per user (a Durable Object, see the
 * bottom of this file). It works on one contact at a time:
 *
 *  1. A press for a contact that is already being looked up waits for that one.
 *  2. It reads the search back from the backend, free. A contact that is there
 *     is already paid for and is returned without a charge.
 *  3. It writes down that a paid look-up starts, before it starts. If the answer
 *     is lost, the next press knows. It then asks in a way the backend never
 *     charges twice: lead-export skips a look-up already tried for that person.
 *
 * Every call reads the backend with the caller's own sign-in first, so nobody
 * gets another user's rows from here. Kept here: ids, filters, and whether a
 * look-up started, was found or not found. Never an email, a phone number, a
 * name or a sign-in.
 */

export const TABLE_TYPES = ["work_email", "phone_no"] as const;
const ALL_TYPES = ["phone_no", "email", "work_email"] as const;
type ContactType = (typeof ALL_TYPES)[number];
const WORDS: Record<ContactType, string> = { work_email: "work email", phone_no: "phone number", email: "personal email" };

/** lead_search price per person, and the most people one call returns (PRICE_RECORD.md). */
const ROW_PRICE = 0.5;
const PAGE_ROWS = 25;
const MAX_PAGE = 100;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A look-up with no answer may still be running at the backend for this long. */
const LOOKUP_MAY_RUN = 10 * MINUTE;
const PAGE_MAY_RUN = 2 * MINUTE;
/** A miss isn't looked up again from the table for a day. */
const MISS_KEPT = DAY;
const KEPT = 90 * DAY;

/** An answer the table can draw and an app without a table can read. */
export class TableError extends Error {
  structured: Record<string, unknown>;
  constructor(code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "TableError";
    this.structured = { error: { code, message }, ...extra };
  }
}

/** The part of Durable Object storage used here. */
export interface GuardStore {
  get<T>(key: string): Promise<T | undefined>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(key: string): Promise<boolean>;
}

/** s:<search_id> */
interface SearchRec {
  at: number;
  /** People in the order they were shown. */
  ids: string[];
  /** The last page asked for. */
  page: number;
  size: number;
  total: number;
  /** What the backend last said about there being more people. Left out when it isn't known. */
  more?: boolean;
  filters: LeadSearchFilters;
  /** The search's page in PeakAI. */
  url?: string;
  /** Set while a next page is being paid for. */
  paging?: number;
}
/** l:<lead_id>. `who` marks the same person in different searches. */
interface LeadRec {
  at: number;
  sid: string;
  who?: string;
}
/** r:<lead_id>:<type> */
interface LookupRec {
  at: number;
  is: "started" | "found" | "miss";
}
/** b:<who>:<type>: the row this person's contact is looked up through, in whichever search came first. */
interface BoughtRec {
  at: number;
  sid: string;
  lead: string;
}

/** v:<profile>:<type>: a contact got from a search, for the tools that take a profile address. */
type ProfileRec = BoughtRec;

export interface Caller {
  jwt: string;
  apiBase: string;
}
export interface RememberArgs {
  search_id: string;
  page: number;
  size: number;
  total: number;
  /** The backend's has_more. */
  more?: boolean;
  filters: LeadSearchFilters;
  view_url?: string;
  leads: Array<{ id: string; linkedin_url?: string | null }>;
}

const hasValue = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0;
const priceOfRows = (rows: number) => Math.ceil(rows * ROW_PRICE);
/** The backend answered and said no, so this single look-up was not charged. */
const refused = (e: unknown): e is BackendError => e instanceof BackendError && e.status !== undefined && e.status < 500;

async function sha(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class PeopleGuardCore {
  private store: GuardStore;
  private now: () => number;
  /** What is running right now. One object per user, so this is the lock. */
  private busy = new Map<string, Promise<void>>();

  constructor(store: GuardStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  private async alone<T>(key: string, fn: () => Promise<T>): Promise<T> {
    while (this.busy.has(key)) await this.busy.get(key);
    let free!: () => void;
    this.busy.set(key, new Promise((r) => (free = r)));
    try {
      return await fn();
    } finally {
      this.busy.delete(key);
      free();
    }
  }

  /** One lock per person and type, also when the person is in two searches. */
  private async lockOf(leadId: string, type: ContactType): Promise<string> {
    const lead = await this.store.get<LeadRec>(`l:${leadId}`);
    return `${lead?.who ?? leadId}:${type}`;
  }

  // ---- lead_search ----

  /** Called after a people search the user paid for. */
  async remember(a: RememberArgs): Promise<void> {
    const at = this.now();
    // Worked out first: between reading and writing below, only storage is waited for.
    const who = new Map<string, string>();
    for (const l of a.leads) if (l.id && l.linkedin_url) who.set(l.id, await sha(l.linkedin_url));
    const old = await this.store.get<SearchRec>(`s:${a.search_id}`);
    const ids = old?.ids ?? [];
    const known = new Set(ids);
    const fresh = a.leads.filter((l) => l.id && !known.has(l.id));
    // An earlier page asked for again says nothing about the end of the search.
    const more = old && a.page < old.page ? old.more : a.more;
    const rec: SearchRec = {
      at,
      ids: [...ids, ...fresh.map((l) => l.id)],
      page: Math.max(old?.page ?? 0, a.page),
      size: Math.min(Math.max(1, a.size), PAGE_ROWS),
      total: a.total,
      ...(more === undefined ? {} : { more }),
      filters: a.filters,
      ...((a.view_url ?? old?.url) ? { url: a.view_url ?? old?.url } : {}),
    };
    const entries: Record<string, unknown> = { [`s:${a.search_id}`]: rec };
    for (const l of fresh) {
      entries[`l:${l.id}`] = { at, sid: a.search_id, ...(who.has(l.id) ? { who: who.get(l.id) } : {}) } satisfies LeadRec;
    }
    await this.store.put(entries);
  }

  // ---- the table, free ----

  /**
   * Everything the table needs to draw itself: people, contacts already paid
   * for, prices, balance. `lead_ids` are the people in the search answer; the
   * ones loaded after them come back too. With `only`, just those people do
   * (an export is a chosen set, not a page of the search).
   */
  async state(a: { search_id: string; lead_ids: string[]; only?: boolean }, c: Caller): Promise<Record<string, unknown>> {
    const [saved, money, rec] = await Promise.all([
      this.read(c, a.search_id),
      free(this.money(c)),
      this.store.get<SearchRec>(`s:${a.search_id}`),
    ]);
    const from = rec && !a.only ? rec.ids.indexOf(a.lead_ids[0]!) : -1;
    const ids = from < 0 ? a.lead_ids : rec!.ids.slice(from);
    return {
      search_id: a.search_id,
      ...money,
      filters: rec ? describeFilters(rec.filters) : "",
      view_url: rec?.url ?? null,
      total: a.only ? ids.length : (rec?.total ?? null),
      next: a.only ? null : nextOf(rec),
      ended: !a.only && rec !== undefined && !nextOf(rec),
      ...(await this.view(pick(saved, ids))),
    };
  }

  /** The search as the backend has it. Free, and refused unless the caller's own sign-in may see it. */
  private async read(c: Caller, searchId: string): Promise<SavedLead[]> {
    return (await free(getSearch(c.apiBase, c.jwt, searchId))).leads;
  }

  private async money(c: Caller): Promise<{ credits: number | null; prices: Record<string, number> }> {
    const b = (await getCredits(c.apiBase, c.jwt)) as { credits?: unknown; pricing?: Record<string, unknown> };
    const prices: Record<string, number> = {};
    for (const t of TABLE_TYPES) {
      const p = b.pricing?.[t];
      if (typeof p === "number") prices[t] = p;
    }
    return { credits: typeof b.credits === "number" ? b.credits : null, prices };
  }

  /** People, plus per contact: the value, null for a miss, or "running". Not listed: not asked for yet. */
  private async view(rows: SavedLead[]): Promise<{ people: unknown[]; contacts: Record<string, string | null>; running: string[] }> {
    const contacts: Record<string, string | null> = {};
    const running: string[] = [];
    const keys = rows.flatMap((r) => TABLE_TYPES.map((t) => `${r.id}:${t}`));
    const recs = new Map<string, LookupRec>();
    for (let i = 0; i < keys.length; i += 100) {
      const part = await this.store.get<LookupRec>(keys.slice(i, i + 100).map((k) => `r:${k}`));
      for (const [k, v] of part) recs.set(k.slice(2), v);
    }
    for (const r of rows) {
      for (const t of TABLE_TYPES) {
        const key = `${r.id}:${t}`;
        const rec = recs.get(key);
        if (hasValue(r[t])) contacts[key] = r[t]!.join(", ");
        else if (rec?.is === "miss" && this.now() - rec.at < MISS_KEPT) contacts[key] = null;
        else if (rec?.is === "started" && this.now() - rec.at < LOOKUP_MAY_RUN) running.push(key);
      }
    }
    return {
      people: rows.map(({ id, name, title, company, location }) => ({ id, name, title, company, location })),
      contacts,
      running,
    };
  }

  // ---- one contact, paid ----

  /** A press on the table. Charged once, and only at the price that was on the button. */
  async contact(
    a: { search_id: string; lead_id: string; type: ContactType; price_shown: number },
    c: Caller,
  ): Promise<Record<string, unknown>> {
    return this.alone(await this.lockOf(a.lead_id, a.type), async () => {
      const row = (await this.read(c, a.search_id)).find((l) => l.id === a.lead_id);
      if (!row) throw new TableError("bad_input", "This person isn't in that search. No credits were used.");
      const r = await this.lookup(row, a.search_id, a.type, c, a.price_shown);
      // The balance is free to read. Without it the table keeps the old number.
      const money = await this.money(c).catch(() => null);
      const value = r.values ? r.values.join(", ") : null;
      const who = row.name ?? "this person";
      return {
        message: !value
          ? `No ${WORDS[a.type]} found for ${who}. No credits were used.`
          : `${who}, ${WORDS[a.type]}: ${value}. ` +
            (r.paid
              ? `Costs ${a.price_shown} ${a.price_shown === 1 ? "credit" : "credits"}, or 0 if your organisation paid for it in the last 28 days.`
              : "Already paid for, so not charged again."),
        lead_id: a.lead_id,
        type: a.type,
        value,
        ...(money ?? {}),
      };
    });
  }

  /**
   * One press for the people the user ticked. Each contact goes through
   * `contact` on its own, so each is charged once, whatever happens to the
   * others: one may be out of credits, lost, or already being looked up by a
   * single press.
   */
  async contacts(
    a: { search_id: string; lead_ids: string[]; type: ContactType; price_shown: number },
    c: Caller,
  ): Promise<Record<string, unknown>> {
    const ids = [...new Set(a.lead_ids)];
    const results = await Promise.all(
      ids.map(async (lead_id) => {
        try {
          const r = await this.contact({ search_id: a.search_id, lead_id, type: a.type, price_shown: a.price_shown }, c);
          return { lead_id, type: a.type, value: r.value as string | null };
        } catch (e) {
          if (e instanceof TableError) return { lead_id, type: a.type, ...(e.structured as { error: { code: string; message: string } }) };
          console.error("people guard: one of several failed", e);
          return { lead_id, type: a.type, error: { code: "unsure", message: "No clear answer came for this look-up. It is never charged twice." } };
        }
      }),
    );
    const found = results.filter((r) => "value" in r && r.value).length;
    const missed = results.filter((r) => "value" in r && !r.value).length;
    const failed = results.length - found - missed;
    return {
      message:
        `${found} of ${results.length} found (${WORDS[a.type]}). Not found costs nothing.` +
        (failed ? ` ${failed} ${failed === 1 ? "has" : "have"} no answer yet, see results.` : ""),
      type: a.type,
      results,
      // Read once more at the end: the look-ups above ran side by side.
      ...((await this.money(c).catch(() => null)) ?? {}),
    };
  }

  /**
   * The one place that pays for a contact. Runs inside `alone`. `price` is the
   * price the user saw; without it (lead_enrich) the backend's own checks apply.
   */
  private async lookup(
    row: SavedLead,
    sid: string,
    type: ContactType,
    c: Caller,
    price?: number,
  ): Promise<{ values: string[] | null; paid: boolean; vanity?: string | null }> {
    if (hasValue(row[type])) {
      await this.linkProfile(row.linkedin_url, type, sid, row.id);
      return { values: row[type], paid: false };
    }

    const key = `r:${row.id}:${type}`;
    const [rec, lead] = await Promise.all([this.store.get<LookupRec>(key), this.store.get<LeadRec>(`l:${row.id}`)]);
    const age = rec ? this.now() - rec.at : 0;
    if (rec?.is === "miss" && price !== undefined && age < MISS_KEPT) return { values: null, paid: false };
    if (rec?.is === "found") throw alreadyPaid(row, type);
    if (rec?.is === "started" && age < LOOKUP_MAY_RUN) {
      throw new TableError("running", `The ${WORDS[type]} of ${row.name ?? "this person"} is still being looked up. Try again in a few minutes. It is charged once.`);
    }

    // The same person, first asked for in another search: go on from that one.
    const boughtKey = lead?.who ? `b:${lead.who}:${type}` : null;
    const bought = boughtKey ? await this.store.get<BoughtRec>(boughtKey) : undefined;
    if (bought && bought.lead !== row.id) {
      const there = (await this.read(c, bought.sid)).find((l) => l.id === bought.lead);
      if (!there) throw alreadyPaid(row, type);
      return this.lookup(there, bought.sid, type, c, price);
    }

    if (price !== undefined) {
      const { credits, prices } = await free(this.money(c));
      if (prices[type] !== price) {
        throw new TableError("price_changed", "The price has changed, so nothing was looked up and no credits were used.", { credits, prices });
      }
      if (credits !== null && credits < price) {
        throw new TableError("out_of_credits", `Not enough credits. This costs ${price} and you have ${credits}.`, { credits, prices });
      }
    }

    // A look-up whose answer was lost: lead-export never runs a tried look-up again.
    const lost = rec?.is === "started";
    // Its row fee is 0 only for people the search already charged for.
    if (lost && row.status !== "exported") throw alreadyPaid(row, type);

    await this.store.put({
      [key]: { at: this.now(), is: "started" } satisfies LookupRec,
      ...(boughtKey ? { [boughtKey]: { at: this.now(), sid, lead: row.id } satisfies BoughtRec } : {}),
    });
    let values: unknown;
    let vanity: string | null | undefined;
    try {
      if (lost) {
        values = (await exportLeads(c.apiBase, c.jwt, sid, [row.id], [type])).leads[0]?.[type];
      } else {
        const r = await leadEnrich(c.apiBase, c.jwt, row.id, [type]);
        values = r[type];
        vanity = r.vanity_url ?? null;
      }
    } catch (e) {
      if (refused(e)) {
        await this.forget(key, rec);
        throw new TableError(/not enough credit|allocation/i.test(e.message) ? "out_of_credits" : "failed", withNoCharge(e.message));
      }
      // No clear answer: it may be charged. "started" stays, so it can't be charged again.
      throw new TableError("unsure", "No answer came for this look-up, so it may have been charged. Check again in a few minutes. It is never charged twice.");
    }

    if (hasValue(values)) {
      await this.store.put({ [key]: { at: this.now(), is: "found" } satisfies LookupRec });
      await this.linkProfile(vanity, type, sid, row.id);
      return { values, paid: true, vanity };
    }
    if (!lost && !vanity) {
      // The backend couldn't open the profile, so nothing was looked up.
      await this.forget(key, rec);
      throw new TableError("failed", "PeakAI couldn't open this profile right now. No credits were used. Please try again in a minute.");
    }
    await this.store.put({ [key]: { at: this.now(), is: "miss" } satisfies LookupRec });
    return { values: null, paid: false, vanity };
  }

  /** Puts a record back as it was before this try. */
  private async forget(key: string, before: LookupRec | undefined): Promise<void> {
    if (before) await this.store.put({ [key]: before });
    else await this.store.delete(key);
  }

  // ---- the same person by profile address (find_phone and the like) ----

  private async linkProfile(url: string | null | undefined, type: ContactType, sid: string, lead: string): Promise<void> {
    if (!url) return;
    await this.store.put({ [`v:${await sha(profileKey(url))}:${type}`]: { at: this.now(), sid, lead } satisfies ProfileRec });
  }

  /** The contact, when this profile's was already paid for through a search. Free. Null: not known here. */
  async profile(a: { url: string; type: ContactType }, c: Caller): Promise<{ linkedin_url: string; values: string[] } | null> {
    const rec = await this.store.get<ProfileRec>(`v:${await sha(profileKey(a.url))}:${a.type}`);
    if (!rec) return null;
    const row = (await this.read(c, rec.sid)).find((l) => l.id === rec.lead);
    return row && hasValue(row[a.type]) ? { linkedin_url: row.linkedin_url ?? a.url, values: row[a.type]! } : null;
  }

  // ---- lead_enrich, asked in the chat ----

  /**
   * The same look-up for the chat's own lead_enrich, so a contact the user got
   * on the table isn't paid for again when they ask for it in words. Same
   * answer as the backend's, plus `already_paid` and `errors` when there are any.
   */
  async enrich(a: { lead_id: string; types: ContactType[] }, c: Caller): Promise<Record<string, unknown>> {
    const lead = await this.store.get<LeadRec>(`l:${a.lead_id}`);
    // Not from a search this object saw: exactly as before.
    if (!lead) return { ...(await leadEnrich(c.apiBase, c.jwt, a.lead_id, a.types)) };
    const row = (await this.read(c, lead.sid)).find((l) => l.id === a.lead_id);
    if (!row) return { ...(await leadEnrich(c.apiBase, c.jwt, a.lead_id, a.types)) };

    const out: Record<string, unknown> = {
      lead_id: row.id,
      name: row.name,
      title: row.title,
      company: row.company,
      location: row.location,
      vanity_url: row.linkedin_url,
      phone_no: null,
      email: null,
      work_email: null,
    };
    const already: string[] = [];
    const errors: Record<string, string> = {};
    let first: unknown;
    for (const type of a.types) {
      try {
        const r = await this.alone(await this.lockOf(row.id, type), async () => {
          // Read again inside the lock: a press on the table may just have paid for it.
          const now = (await this.read(c, lead.sid)).find((l) => l.id === row.id) ?? row;
          return this.lookup(now, lead.sid, type, c);
        });
        out[type] = r.values;
        if (r.vanity) out.vanity_url = r.vanity;
        if (r.values && !r.paid) already.push(type);
      } catch (e) {
        first ??= e;
        errors[type] = e instanceof Error ? e.message : String(e);
      }
    }
    if (Object.keys(errors).length === a.types.length) throw first;
    return {
      ...out,
      ...(already.length ? { already_paid: already } : {}),
      ...(first ? { errors } : {}),
    };
  }

  // ---- the next people, paid ----

  /**
   * The Next button. `last_lead_id` is the last person the table has: when this
   * search already holds people after that one, they come back free.
   */
  async next(
    a: { search_id: string; last_lead_id: string; price_shown: number },
    c: Caller,
  ): Promise<Record<string, unknown>> {
    return this.alone(`page:${a.search_id}`, async () => {
      const saved = await this.read(c, a.search_id);
      let rec = await this.store.get<SearchRec>(`s:${a.search_id}`);
      if (!rec) throw new TableError("bad_input", "This search is too old to continue here. Ask for a new search. No credits were used.");

      // The answer to an earlier press was lost, but the people are there and paid for.
      if (rec.paging) {
        const since = rec.paging - MINUTE;
        const known = new Set(rec.ids);
        const lost = saved.filter((l) => l.status === "exported" && !known.has(l.id) && Date.parse(l.created_at) >= since).slice(0, PAGE_ROWS);
        if (lost.length) {
          // Whether anyone is left was in the lost answer, so that isn't known any more.
          const { paging: _paging, more: _more, ...rest } = rec;
          rec = { ...rest, ids: [...rec.ids, ...lost.map((l) => l.id)], page: rec.page + 1 };
          const entries: Record<string, unknown> = { [`s:${a.search_id}`]: rec };
          for (const l of lost) entries[`l:${l.id}`] = { at: this.now(), sid: a.search_id } satisfies LeadRec;
          await this.store.put(entries);
        }
      }

      const at = rec.ids.indexOf(a.last_lead_id);
      if (at < 0) throw new TableError("bad_input", "This table is out of date. Ask for a new search. No credits were used.");
      const answer = async (charged: number | null, rows: SavedLead[], r: SearchRec) => ({
        message: rows.length
          ? `${rows.length} more people. ${charged === 0 ? "Already paid for, so not charged again." : charged === null ? "" : `Charged ${charged} credits.`}`.trim()
          : "No one new on that page. No credits were used.",
        search_id: a.search_id,
        credits_charged: charged,
        next: nextOf(r),
        ended: !nextOf(r),
        total: r.total,
        ...((await this.money(c).catch(() => null)) ?? {}),
        ...(await this.view(rows)),
      });
      const ready = rec.ids.slice(at + 1, at + 1 + rec.size);
      if (ready.length) return answer(0, pick(saved, ready), rec);

      if (rec.paging && this.now() - rec.paging < PAGE_MAY_RUN) {
        throw new TableError("running", "The next people are still being looked up. Try again in a minute. It is charged once.");
      }
      const next = nextOf(rec);
      if (!next) throw new TableError("bad_input", "There are no more pages. No credits were used.");
      const { credits, prices } = await free(this.money(c));
      if (next.cost !== a.price_shown) {
        throw new TableError("price_changed", "The price has changed, so nothing was looked up and no credits were used.", { credits, prices, next });
      }
      if (credits !== null && credits < next.cost) {
        throw new TableError("out_of_credits", `Not enough credits. This costs ${next.cost} and you have ${credits}.`, { credits, prices });
      }

      await this.store.put({ [`s:${a.search_id}`]: { ...rec, paging: this.now() } });
      let r;
      try {
        // The row limit is the number on the button, so the charge can't be higher than it says.
        r = await leadSearch(c.apiBase, c.jwt, rec.filters, rec.page + 1, a.search_id, next.rows);
      } catch (e) {
        if (refused(e)) {
          await this.store.put({ [`s:${a.search_id}`]: rec });
          throw new TableError(/not enough credit|allocation/i.test(e.message) ? "out_of_credits" : "failed", withNoCharge(e.message));
        }
        throw new TableError("unsure", "The next people didn't arrive, and they may have been charged. Try again in a few minutes. They are never charged twice.");
      }
      const leads = (r.leads ?? []) as Array<{ id: string; linkedin_url?: string | null }>;
      await this.remember({ search_id: a.search_id, page: rec.page + 1, size: rec.size, total: r.total ?? rec.total, more: r.has_more, filters: rec.filters, leads });
      const after = (await this.store.get<SearchRec>(`s:${a.search_id}`))!;
      const rows = (r.leads ?? []).map((l) => ({ ...l, phone_no: null, email: null, work_email: null }) as unknown as SavedLead);
      return answer(r.credits_charged ?? priceOfRows(rows.length), rows, after);
    });
  }
}

/** A free read that failed: say that nothing was charged. */
async function free<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw new TableError("failed", withNoCharge(e instanceof BackendError ? e.message : "PeakAI didn't answer. Please try again in a minute."));
  }
}

const pick = (rows: SavedLead[], ids: string[]): SavedLead[] => {
  const byId = new Map(rows.map((l) => [l.id, l]));
  return ids.map((id) => byId.get(id)).filter((l): l is SavedLead => Boolean(l));
};

const alreadyPaid = (row: SavedLead, type: ContactType) =>
  new TableError("already_paid", `The ${WORDS[type]} of ${row.name ?? "this person"} may already be paid for, so it wasn't looked up again. Open your history in PeakAI to see it.`);

const withNoCharge = (m: string) => (/no credits were/i.test(m) ? m : `${m.replace(/\.?$/, ".")} No credits were used.`);

/**
 * The Next button: how many people at most, and what they cost at most. The
 * backend goes on from the first person this search hasn't shown, so what is
 * left is counted from the people shown, not from the page number.
 */
function nextOf(rec: SearchRec | undefined): { rows: number; cost: number } | null {
  if (!rec || rec.more === false || rec.page >= MAX_PAGE) return null;
  const left = rec.total - rec.ids.length;
  // The total can move between pages. When the backend says there are more, there are.
  const rows = left > 0 || !rec.more ? Math.min(rec.size, left) : rec.size;
  return rows > 0 ? { rows, cost: priceOfRows(rows) } : null;
}

/** The search in a few words, for the line under the table's title. */
export function describeFilters(f: LeadSearchFilters): string {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const short = (v: string[]) => (v.length > 2 ? `${v.slice(0, 2).join(", ")} +${v.length - 2}` : v.join(", "));
  // Seniority, function and industry can be bare ids, so only ones with letters are shown.
  const words = (v: unknown) => short(list(v).filter((x) => /[a-z]/i.test(x)));
  return [
    typeof f.search === "string" ? f.search : "",
    short(list(f.jobTitles)),
    words(f.seniorityLevelIds),
    words(f.functionIds),
    short(list(f.companies)),
    words(f.industries),
    short(list(f.locations)),
    list(f.companyHeadcount).length ? `${short(list(f.companyHeadcount))} staff` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// ---- the Durable Object, and how the rest of the server talks to it ----

export type GuardOp = "remember" | "state" | "contact" | "contacts" | "profile" | "enrich" | "next";

/** One user's guard, as tools use it. */
export interface Guard {
  call(op: GuardOp, args: unknown): Promise<any>;
}

/** Runs one operation and packs the answer, or the error, as plain data. */
export async function runGuardOp(
  core: PeopleGuardCore,
  op: GuardOp,
  args: any,
  caller: Caller,
): Promise<{ data: unknown } | { error: { message: string; structured?: unknown } }> {
  try {
    const data = op === "remember" ? await core.remember(args) : await core[op](args, caller);
    return { data: data ?? null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { error: { message, ...(e instanceof TableError ? { structured: e.structured } : {}) } };
  }
}

export function unpackGuard(out: { data?: unknown; error?: { message: string; structured?: any } }): unknown {
  if (!out.error) return out.data;
  if (!out.error.structured) throw new Error(out.error.message);
  const { error, ...extra } = out.error.structured;
  throw new TableError(error.code, error.message, extra);
}

/** One per user. Cloudflare runs a single copy of it, which is what makes the lock hold. */
export class PeopleGuard {
  private core: PeopleGuardCore;
  private state: DurableObjectState;

  constructor(state: DurableObjectState) {
    this.state = state;
    this.core = new PeopleGuardCore(state.storage as unknown as GuardStore);
  }

  async fetch(req: Request): Promise<Response> {
    const { op, args, caller } = (await req.json()) as { op: GuardOp; args: unknown; caller: Caller };
    if (op === "remember" && (await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(Date.now() + 30 * DAY);
    }
    return Response.json(await runGuardOp(this.core, op, args, caller));
  }

  /** Once a month: drops everything older than 90 days. */
  async alarm(): Promise<void> {
    const all = await this.state.storage.list<{ at?: number }>();
    const old = [...all].filter(([, v]) => !(typeof v?.at === "number" && Date.now() - v.at < KEPT)).map(([k]) => k);
    for (let i = 0; i < old.length; i += 100) await this.state.storage.delete(old.slice(i, i + 100));
    if (old.length < all.size) await this.state.storage.setAlarm(Date.now() + 30 * DAY);
  }
}

/** The signed-in user's id from the access token. The backend checks the token itself on every call. */
export function userIdOf(jwt: string): string | null {
  try {
    const part = jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")));
    const id = claims["https://hasura.io/jwt/claims"]?.["x-hasura-user-id"];
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

export function guardFor(ns: DurableObjectNamespace | undefined, caller: Caller): Guard | undefined {
  const user = ns && userIdOf(caller.jwt);
  if (!ns || !user) return undefined;
  const stub = ns.get(ns.idFromName(user));
  return {
    async call(op, args) {
      let out;
      try {
        const res = await stub.fetch("https://guard/", { method: "POST", body: JSON.stringify({ op, args, caller }) });
        out = (await res.json()) as any;
      } catch (e) {
        // For example a new version going live at this moment. What was started is written down.
        console.error("people guard: no answer", e);
        throw new TableError("unsure", "PeakAI didn't answer in time. If this used credits, asking again in a few minutes won't use them twice.");
      }
      return unpackGuard(out);
    },
  };
}
