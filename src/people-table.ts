import type { ToolDef } from "./tools";
import { PEOPLE_TABLE_HTML } from "./people-table-view";

/**
 * TEST ONLY: people search that also draws a clickable table in the chat
 * (an MCP App). Everybody in it is invented, no backend is called and no
 * credits exist. Only the separate test worker (src/table-test.ts) serves it.
 * Neither live host lists these tools.
 *
 * How it works: the tool points at a ui:// page through `_meta.ui.resourceUri`,
 * the chat app reads that page with resources/read, draws it in a sandbox and
 * hands it the tool result. Buttons on the page call tools on this server
 * through the chat app. They never need to send a message into the chat.
 */

/** Chat apps may keep the page by its address, so change the address when the page changes. */
export const PEOPLE_TABLE_URI = "ui://peakai/people-table-2.html";
export const MCP_APP_MIME = "text/html;profile=mcp-app";

export const UI_RESOURCES = [
  {
    uri: PEOPLE_TABLE_URI,
    name: "People table",
    description: "Draws people search results as a table.",
    mimeType: MCP_APP_MIME,
    text: PEOPLE_TABLE_HTML,
    // Nothing is loaded from outside, so no outside address is allowed.
    _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } },
  },
];

export const CONTACT_TYPES = ["work_email", "phone_no"] as const;
export type ContactType = (typeof CONTACT_TYPES)[number];
const WORDS: Record<ContactType, string> = { work_email: "work email", phone_no: "phone number" };

const ROW_PRICE = 0.5;
const PRICES: Record<ContactType, number> = { work_email: 1, phone_no: 5 };
const PAGE_SIZE = 5;
const START_CREDITS = 40;
const STUDIO = "https://studio.thepeakai.com";

/** An error the table can draw. Apps without a table read the message. */
export class TableError extends Error {
  structured: Record<string, unknown>;
  constructor(code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "TableError";
    this.structured = { view: "people_table", test: true, error: { code, message }, ...extra };
  }
}

// Invented people. example.com and 555-01xx numbers belong to nobody.
type Person = { id: string; name: string; title: string; company: string; location: string } & Record<
  ContactType,
  string | null
>;
const PEOPLE: Person[] = (
  [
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
  ] as const
).map(([name, title, company, location], i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  name,
  title,
  company,
  location,
  work_email: i === 3 ? null : `${name.split(" ")[0]!.toLowerCase()}@example.com`,
  phone_no: i === 1 ? null : `+1 202-555-01${String(i + 10)}`,
}));

/** What one look-up gave: the value, or null when nothing was found (and nothing charged). */
type Reveal = { value: string | null; charged: number };

interface Search {
  credits: number;
  used: number;
  /** One entry per person and contact type, set before the look-up starts. A second press gets the same entry. */
  reveals: Map<string, Promise<Reveal>>;
  done: Record<string, Partial<Record<ContactType, Reveal>>>;
}

/** Kept in the worker's memory only: it holds made-up credits, and may reset at any time. */
const searches = new Map<string, Search>();
const MAX_SEARCHES = 200;

function searchFor(id: string, credits = START_CREDITS): Search {
  let s = searches.get(id);
  if (!s) {
    if (searches.size >= MAX_SEARCHES) searches.delete(searches.keys().next().value!);
    s = { credits, used: 0, reveals: new Map(), done: {} };
    searches.set(id, s);
  }
  return s;
}

function searchId(raw: unknown): string {
  const id = String(raw ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new TableError("bad_input", "Search not found. Run a new search.");
  return id;
}

const creditsOf = (s: Search) => ({ used: s.used, remaining: s.credits });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SCENARIOS = ["normal", "empty", "low_credits", "no_credits", "error", "slow"];

const searchTool: ToolDef & UiFields = {
  name: "people_table_test",
  title: "People table (test data)",
  description:
    "Test version of people search that shows its result as a table. Everybody in it is invented and the credits are pretend. " +
    "Use when the user asks for the people table test. `scenario` shows one state of the table: " +
    SCENARIOS.join(", ") + ".",
  free: true,
  readOnlyHint: true,
  idempotentHint: false,
  inputSchema: {
    type: "object",
    properties: {
      scenario: { type: "string", enum: SCENARIOS, description: "Which state to show. Default normal." },
      search_id: { type: "string", description: "The search_id of an earlier result, to get another page of it." },
      page: { type: "number", description: "1-based page number. Default 1." },
    },
    required: [],
  },
  ui: { resourceUri: PEOPLE_TABLE_URI },
  async run(args) {
    const scenario = SCENARIOS.includes(String(args.scenario)) ? String(args.scenario) : "normal";
    const page = typeof args.page === "number" && args.page >= 1 ? Math.floor(args.page) : 1;
    if (scenario === "error") {
      throw new TableError("failed", "PeakAI could not finish this search right now. No credits were used. Please try again in a minute.");
    }
    if (scenario === "slow") await wait(8000);
    const id = args.search_id === undefined ? crypto.randomUUID() : searchId(args.search_id);
    const s = searchFor(id, scenario === "no_credits" ? 1 : scenario === "low_credits" ? 6 : START_CREDITS);

    const all = scenario === "empty" ? [] : PEOPLE;
    const rows = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const cost = Math.ceil(rows.length * ROW_PRICE);
    if (cost > s.credits) {
      throw new TableError(
        "out_of_credits",
        `Not enough credits. This page costs ${cost} and you have ${s.credits}. Nothing was charged.`,
        { search_id: id, credits: creditsOf(s), view_url: STUDIO },
      );
    }
    s.credits -= cost;
    s.used += cost;
    const left = Math.max(0, all.length - page * PAGE_SIZE);
    return {
      view: "people_table",
      test: true,
      message:
        `TEST DATA, invented people. Found ${rows.length} of ${all.length} (no contacts yet). Charged ${cost} pretend credits, ${s.credits} left. ` +
        `A work email costs ${PRICES.work_email} and a phone number ${PRICES.phone_no}, only when found.`,
      search_id: id,
      filters: "Head of Sales and similar",
      page,
      count: rows.length,
      total: all.length,
      credits_charged: cost,
      credits: creditsOf(s),
      prices: PRICES,
      next_page: left ? { page: page + 1, rows: Math.min(left, PAGE_SIZE), cost: Math.ceil(Math.min(left, PAGE_SIZE) * ROW_PRICE) } : null,
      view_url: STUDIO,
      leads: rows.map(({ id, name, title, company, location }) => ({ id, name, title, company, location })),
    };
  },
};

const revealTool: ToolDef & UiFields = {
  name: "people_table_test_reveal",
  title: "Get one contact (test data)",
  description:
    "Button on the test people table: gets one invented contact for pretend credits. The same contact is charged once per search, however often it is asked for.",
  free: false,
  readOnlyHint: true,
  destructiveHint: false,
  inputSchema: {
    type: "object",
    properties: {
      search_id: { type: "string", description: "The search_id of the table." },
      lead_id: { type: "string", description: "The id of the person." },
      type: { type: "string", enum: [...CONTACT_TYPES], description: "work_email or phone_no." },
      price_shown: { type: "number", description: "The price on the button. If the real price is different, nothing is charged." },
    },
    required: ["search_id", "lead_id", "type", "price_shown"],
  },
  ui: { resourceUri: PEOPLE_TABLE_URI, visibility: ["app"] },
  async run(args) {
    const id = searchId(args.search_id);
    const s = searchFor(id);
    const person = PEOPLE.find((p) => p.id === args.lead_id);
    const type = args.type as ContactType;
    if (!person || !CONTACT_TYPES.includes(type)) throw new TableError("bad_input", "Person not found. No credits were used.");
    const key = `${person.id}:${type}`;
    const before = s.reveals.get(key);
    if (!before) {
      const price = PRICES[type];
      if (args.price_shown !== price) {
        throw new TableError("price_changed", `The price is now ${price}. No credits were used.`, { credits: creditsOf(s), prices: PRICES });
      }
      if (price > s.credits) {
        throw new TableError("out_of_credits", `Not enough credits. This costs ${price} and you have ${s.credits}.`, { credits: creditsOf(s) });
      }
      // Hold the price first, so two different presses can't both spend the last credits.
      s.credits -= price;
      s.reveals.set(
        key,
        (async () => {
          await wait(700);
          const value = person[type];
          if (value === null) s.credits += price;
          else s.used += price;
          const r = { value, charged: value === null ? 0 : price };
          (s.done[person.id] ??= {})[type] = r;
          return r;
        })(),
      );
    }
    const r = await s.reveals.get(key)!;
    const charged = before ? 0 : r.charged;
    return {
      message: r.value
        ? `TEST DATA. ${person.name}, ${WORDS[type]}: ${r.value}. ${before ? "Already paid for, so not charged again." : `Charged ${charged} pretend credits.`}`
        : `TEST DATA. No ${WORDS[type]} found for ${person.name}. Nothing was charged.`,
      lead_id: person.id,
      type,
      value: r.value,
      credits_charged: charged,
      credits: creditsOf(s),
    };
  },
};

const stateTool: ToolDef & UiFields = {
  name: "people_table_test_state",
  title: "What this table already has (test data)",
  description: "Used by the test people table when it is opened again: the contacts already paid for and the pretend credits left.",
  free: true,
  readOnlyHint: true,
  inputSchema: {
    type: "object",
    properties: { search_id: { type: "string", description: "The search_id of the table." } },
    required: ["search_id"],
  },
  ui: { resourceUri: PEOPLE_TABLE_URI, visibility: ["app"] },
  async run(args) {
    const s = searches.get(searchId(args.search_id));
    // A look-up still running counts as unfinished, so the table keeps its button closed.
    return s
      ? { known: true, contacts: s.done, running: [...s.reveals.keys()].filter((k) => !isDone(s, k)), credits: creditsOf(s) }
      : { known: false };
  },
};

function isDone(s: Search, key: string): boolean {
  const [lead, type] = key.split(":") as [string, ContactType];
  return Boolean(s.done[lead]?.[type]);
}

/** Extra fields on a tool that draws a screen. */
export interface UiFields {
  /** resourceUri: the page to draw. visibility ["app"]: only the page's buttons call it, the AI doesn't see it. */
  ui: { resourceUri: string; visibility?: Array<"model" | "app"> };
}

export const TABLE_TEST_TOOLS: Array<ToolDef & UiFields> = [searchTool, revealTool, stateTool];
export const TABLE_TEST_TOOLS_BY_NAME = new Map<string, ToolDef & Partial<UiFields>>(TABLE_TEST_TOOLS.map((t) => [t.name, t]));

export const TABLE_TEST_INSTRUCTIONS =
  "PeakAI people table, test version. Every person is invented and the credits are pretend. " +
  "people_table_test shows a table the user can press. Contacts the user gets on the table show up there.";
