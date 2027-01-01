import { TOOLS_BY_NAME, type ToolDef } from "./tools";

/**
 * Directory version of the tool list: the one we submit to Claude's connector
 * directory. Same server, same billing, same backend calls; 14 tools and
 * stricter outputs. The full 18-tool list keeps running for custom-connector
 * users.
 *
 * Built from the directory's 16 Dec rejection notes (see directory/REVIEW.md):
 *  1. Descriptions say what a tool does and when it helps. They never tell the
 *     model to call another tool first.
 *  2. Every tool that saves a search or spends credits says so, and is not
 *     marked read-only.
 *  3. Listing copy carries data sources and opt-out (directory/LISTING.md).
 *  4. Work email by default. A mobile number or a personal email only when
 *     the user asks for one, and personal email fields are removed from any
 *     result whose call didn't ask for them.
 *  5. No reverse lookup (phone or email in, person out) and no person lookup
 *     that returns a profile.
 *  6. No full profiles: enrich_profile is not in this list, and look-alike
 *     search returns no anchor profile details beyond name, title and company.
 *     The location it searched in shows only as the filter that was used.
 */

/** Contact types allowed in this version. "email" is the personal email, given only on request. */
const DIRECTORY_TYPES = ["work_email", "phone_no", "email"] as const;
const PERSONAL_KEYS = ["email", "personal_email", "personal_emails"];

const COST_PAID =
  "Uses credits: each contact found is charged at your account's price for that type; nothing found costs 0.";

type Override = {
  title?: string;
  description: string;
  /** Paid tools that save a search or spend credits: not read-only. */
  readOnly: boolean;
  inputSchema?: ToolDef["inputSchema"];
  /** Rewrites args before the shared run (e.g. defaults, type limits). */
  args?: (args: Record<string, unknown>) => Record<string, unknown>;
  /** Trims the result before it goes back to the model. */
  result?: (out: unknown, args: Record<string, unknown>) => unknown;
};

function onlyDirectoryTypes(raw: unknown, fallback: string[]): string[] {
  const list = Array.isArray(raw) ? raw.map((t) => String(t ?? "").trim()) : [];
  const bad = list.filter((t) => t && !(DIRECTORY_TYPES as readonly string[]).includes(t));
  if (bad.length) {
    throw new Error(`types can only be work_email, phone_no or email (got: ${bad.join(", ")}).`);
  }
  const kept = list.filter(Boolean);
  return kept.length ? kept : fallback;
}

/** Removes personal email fields at any depth. Adds nothing. */
export function stripPersonal(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPersonal);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PERSONAL_KEYS.includes(k)) continue;
      out[k] = stripPersonal(v);
    }
    return out;
  }
  return value;
}

/** Keeps personal email fields only when the call asked for them. */
function personalOnlyIfAsked(out: unknown, args: Record<string, unknown>): unknown {
  const types = Array.isArray(args.types) ? args.types : [args.type];
  return types.includes("email") ? out : stripPersonal(out);
}

const typesSchema = (desc: string) => ({
  type: "array",
  items: { type: "string", enum: [...DIRECTORY_TYPES] },
  description: desc,
});

const OVERRIDES: Record<string, Override> = {
  get_balance: {
    description:
      "Shows the account's remaining PeakAI credits, plan and the credit price of each lookup type. Free, uses no credits. Helps when the user asks about their balance or what a lookup costs.",
    readOnly: true,
    result: dropReversePrice,
  },
  search_filters: {
    description:
      "Lists the exact values that people and company search accept for industry, seniority, job function, years of experience and company size. Free, uses no credits. Helps when the user's request names one of these and the exact value is not known.",
    readOnly: true,
  },
  recent_searches: {
    description:
      "Lists the user's own recent people and company searches, with how many results each found. Free, uses no credits. Helps when the user wants to continue or repeat an earlier search.",
    readOnly: true,
  },
  company_search: {
    description:
      "Finds companies by industry, company size or keyword, and returns name, industry and location. Free, uses no credits. Saves the search to the user's history so it can be continued with the same search_id.",
    // Saves the search to the user's history, so it is not read-only.
    readOnly: false,
    // The backend matches a company's offices anywhere, not its head office:
    // Germany returns Microsoft, IBM and PepsiCo (seen live 22 Dec). Location
    // stays out of this version until /mcp/company-search matches head office.
    inputSchema: withoutLocations(TOOLS_BY_NAME.get("company_search")!.inputSchema),
    args: (args) => {
      const { locations, ...filters } = (args.filters ?? {}) as Record<string, unknown>;
      const asked = Array.isArray(locations) ? locations.length > 0 : Boolean(locations);
      if (asked) {
        throw new Error("Company search can't filter by location in this version. Use industry, company size or a keyword.");
      }
      return { ...args, filters };
    },
  },
  lead_search: {
    description:
      "Finds business contacts by job title, seniority, job function, company, location, industry or company size. Returns name, title, company and location for each person, without contact details. " +
      "Uses credits: 0.5 credits per row returned, rounded up (10 rows = 5 credits, at most 25 rows per call). Saves the search to the user's history. " +
      "For more rows, pass the same search_id with the next page number.",
    readOnly: false,
  },
  lookalike_search: {
    description:
      "Finds business contacts similar to one person, given that person's profile URL: same kind of role and location, by default at other companies. " +
      "Uses credits, in two parts: the starting profile is looked up at the account's enrich price (0 if not found), then the search costs 0.5 credits per row returned, rounded up. Saves the search to the user's history.",
    readOnly: false,
    result: (out) => {
      if (!out || typeof out !== "object") return out;
      const o = out as Record<string, unknown>;
      const a = (o.anchor ?? {}) as Record<string, unknown>;
      // Name, title and company only: no headline or location of the person.
      return stripPersonal({ ...o, anchor: { name: a.name, title: a.title, company: a.company } });
    },
  },
  lead_enrich: {
    title: "Get work contact for a lead",
    description:
      "Gets the work email for one person from a people search result. Gets their mobile number or personal email only when the user asks for it. " +
      COST_PAID + " A search result id is the input, not a URL.",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        lead_id: { type: "string", description: "The id of a person from a people search result." },
        types: typesSchema(
          "Which contact details to get: work_email (default); phone_no only when the user asks for a phone number; email (personal email) only when the user asks for a personal email.",
        ),
      },
      required: ["lead_id"],
    },
    args: (args) => ({ ...args, types: onlyDirectoryTypes(args.types, ["work_email"]) }),
    result: personalOnlyIfAsked,
  },
  export_leads: {
    title: "Export work contacts for leads",
    description:
      "Exports many people from one search with their work email. Adds mobile numbers or personal emails only when the user asks for them. " +
      COST_PAID + " Rows that were never exported before also cost 0.5 credits each (at least 2); people found through people search carry no export fee, and exporting the same rows again is free. " +
      "Returns counts and a short sample; the full list is saved on the search.",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        search_id: { type: "string", description: "The search_id of a people search." },
        lead_ids: {
          type: "array",
          items: { type: "string" },
          description: "Ids of people from that search (1–1000). Duplicates are removed.",
        },
        types: typesSchema(
          "Contact details to get for rows that don't have them yet: work_email; phone_no only when the user asks for phone numbers; email (personal email) only when the user asks for personal emails. Leave out to export details already found (free).",
        ),
      },
      required: ["search_id", "lead_ids"],
    },
    args: (args) =>
      Array.isArray(args.types) && args.types.length ? { ...args, types: onlyDirectoryTypes(args.types, []) } : args,
    result: personalOnlyIfAsked,
  },
  find_work_email: {
    description:
      "Finds the work email of a known business contact from their profile URL. " +
      COST_PAID,
    readOnly: false,
  },
  find_phone: {
    title: "Find mobile number",
    description:
      "Finds the mobile number of a known business contact from their profile URL. Only for when the user asks for a phone number. " +
      COST_PAID,
    readOnly: false,
  },
  find_personal_email: {
    title: "Find personal email",
    description:
      "Finds the personal email of a known contact from their profile URL. Only for when the user asks for a personal email. " +
      COST_PAID,
    readOnly: false,
  },
  bulk_lookup: {
    title: "Bulk work contact lookup",
    description:
      "Finds the work email for a list of up to 250 profile URLs in one call, or the mobile number or personal email when the user asks for those, and returns a short summary. " +
      COST_PAID + " Duplicates in the list are removed, so no profile is charged twice in one call.",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: [...DIRECTORY_TYPES],
          description: "work_email; phone_no only when the user asks for phone numbers; email (personal email) only when the user asks for personal emails.",
        },
        profile_urls: {
          type: "array",
          items: { type: "string" },
          description: "Profile URLs (1–250). Duplicates are removed.",
        },
      },
      required: ["type", "profile_urls"],
    },
    args: (args) => {
      const t = String(args.type ?? "");
      if (!(DIRECTORY_TYPES as readonly string[]).includes(t)) {
        throw new Error("type can only be work_email, phone_no or email.");
      }
      return args;
    },
    result: personalOnlyIfAsked,
  },
  team_usage: {
    description:
      "Shows how many credits and lookups each teammate in the user's PeakAI organisation used, split by type, with monthly credit limits and pending invites. For organisation admins only. Free, uses no credits. " +
      "Covers the last 30 days unless dates are given; days are counted in India time. Helps when an admin asks who used the team's credits.",
    readOnly: true,
  },
  invite_teammate: {
    description:
      "Invites one person to the user's PeakAI organisation as a member. For organisation admins only. Free, uses no credits. " +
      "Changes the organisation: PeakAI emails the person an invite, and once they accept they join and share the organisation's credits. " +
      "Without confirm, nothing is sent and the result is a preview of who would be invited. confirm: true sends the invite, and is only for after the user has said yes to that exact email address. " +
      "Admin rights, credit limits and cancelling an invite are handled in PeakAI Studio.",
    readOnly: false,
    result: dropNext,
  },
};

/**
 * The full list's invite preview ends with a `next` line that tells the model to
 * call again. Left out here, like `note` below: the preview itself says nothing
 * was sent, and the description says what confirm is for.
 */
function dropNext(out: unknown): unknown {
  const { next: _next, ...rest } = out as Record<string, unknown>;
  return rest;
}

/** reverse_lookup is not in this version, so its price is left out. */
function dropReversePrice(out: unknown): unknown {
  const o = out as Record<string, unknown>;
  if (!o.pricing || typeof o.pricing !== "object") return out;
  const { reverse_lookup: _price, ...pricing } = o.pricing as Record<string, unknown>;
  return { ...o, pricing };
}

/** The shared company_search input without its location filter. */
function withoutLocations(schema: ToolDef["inputSchema"]): ToolDef["inputSchema"] {
  const filters = schema.properties.filters as { properties: Record<string, unknown> };
  const { locations: _locations, ...properties } = filters.properties;
  return { ...schema, properties: { ...schema.properties, filters: { ...filters, properties } } };
}

/** Tools left out of the directory version, and why (for the PR and REVIEW.md). */
export const DIRECTORY_EXCLUDED: Record<string, string> = {
  reverse_lookup: "phone or email in, person out (note 5)",
  enrich_profile: "returns a full profile (notes 5 and 6)",
  find_director_phone: "person lookup by DIN, likely flagged (note 5)",
  find_director_email: "person lookup by DIN, likely flagged (note 5)",
};

/**
 * The full list's results carry a `note` with next-step tips that name other
 * tools ("run lead_search with..."). The directory version leaves those out, so
 * nothing it returns steers the model to calls the user didn't ask for.
 */
function dropNote(out: unknown): unknown {
  if (!out || typeof out !== "object" || Array.isArray(out)) return out;
  const { note: _note, ...rest } = out as Record<string, unknown>;
  return rest;
}

function build(name: string, o: Override): ToolDef {
  const base = TOOLS_BY_NAME.get(name);
  if (!base) throw new Error(`directory: unknown tool ${name}`);
  return {
    ...base,
    title: o.title ?? base.title,
    description: o.description,
    readOnlyHint: o.readOnly,
    destructiveHint: false,
    inputSchema: o.inputSchema ?? base.inputSchema,
    async run(args, ctx) {
      const a = o.args ? o.args(args) : args;
      const out = dropNote(await base.run(a, ctx));
      return o.result ? o.result(out, a) : out;
    },
  };
}

export const DIRECTORY_TOOLS: ToolDef[] = Object.entries(OVERRIDES).map(([name, o]) => build(name, o));

export const DIRECTORY_INSTRUCTIONS = [
  "PeakAI finds business contacts and companies, and gets work contact details for the people the user picks.",
  "",
  "- Free: balance, search filter values, recent searches, company search, team usage and teammate invites.",
  "- Uses credits: people search (0.5 credits per row returned, rounded up), look-alike search, and each work email, mobile number or personal email found. Lookups that find nothing cost 0.",
  "- People, look-alike and company searches are saved to the user's history.",
  "- Company search filters by industry, company size and keyword, not by location.",
  "- Work email is the default contact detail. Mobile numbers and personal emails are returned only when the user asks for them.",
  "- Apps that can draw it show people search results as a table. Each work email and phone number on it has a Reveal button, the price is shown on the table, and the user presses it, for one person or for several ticked people. Bulk lookups and exports show in the same table. A contact already paid for there is not charged again.",
  "- Team usage and teammate invites work for organisation admins only. An invite changes the organisation and emails the person, and is sent only after the user has approved that address.",
  "- Reverse lookups and full profiles are not available in this version.",
].join("\n");
