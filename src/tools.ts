import {
  BackendError,
  MCP_NOT_IN_PLAN,
  callExtractor,
  getCredits,
  getFilterOptions,
  getSearches,
  leadSearch,
  companySearch,
  leadEnrich,
  exportLeads,
  type ExtractorType,
  type LeadSearchFilters,
  type CompanySearchFilters,
} from "./peakai";
import {
  MSG_LEAD_ID,
  MSG_PROFILE_URL,
  checkDin,
  checkLeadId,
  checkReverseValue,
  checkSearchId,
  isUuid,
  notFoundMessage,
} from "./validate";
import { TEAM_TOOLS } from "./team";
import type { Guard } from "./people-guard";

export interface ToolDef {
  name: string;
  /** Human-readable display title (Anthropic Connectors Directory requirement). */
  title: string;
  description: string;
  /** True for tools that never use credits. Drives the description's cost line and, by default, idempotentHint. */
  free: boolean;
  /**
   * True on every lookup and search tool (Bob, 19 Dec, per Arpan's directory
   * list): none of them changes anything outside PeakAI. Paid tools still spend
   * credits; `free` and the description say which ones do. False on
   * invite_teammate, which changes the organisation and emails someone.
   */
  readOnlyHint: boolean;
  /**
   * Set on paid tools and invite_teammate, and always false: they never delete
   * or overwrite anything. Sent explicitly because MCP clients assume true when
   * it is missing.
   */
  destructiveHint?: boolean;
  /** Only when it differs from `free`: a free tool whose repeat call is not the same as one call. */
  idempotentHint?: boolean;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[] };
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
}

export interface ToolContext {
  jwt: string;
  apiBase: string;
  /** Keeps a contact from being charged twice (people-guard.ts). */
  guard?: Guard;
}

const LINKEDIN_RE = /^https?:\/\/([\w-]+\.)*linkedin\.com\//i;

/**
 * One key per profile, so two spellings of the same URL count as one. Ignores
 * http/https, www. and country subdomains (in.linkedin.com), upper/lower case,
 * query, hash, trailing slashes and anything after the profile name
 * (/in/name/en, /in/name/details/experience). Text that is not a profile URL is
 * its own key: it is never looked up, so it must not hide a valid URL.
 */
export function profileKey(url: string): string {
  const text = url.trim();
  if (!LINKEDIN_RE.test(text)) return text;
  let path = text.replace(/^https?:\/\/[^/]+/i, "").replace(/[?#].*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // Not valid percent-encoding: compare it as written.
  }
  path = path.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return "profile:" + (/^\/in\/[^/]+/.exec(path)?.[0] ?? path);
}

// Billing text used in tool descriptions. Every statement here matches
// PRICE_RECORD.md (read from peakai-backend's billing code). Contact prices are
// set per account, so tools point at get_balance -> pricing for the number.
const PRICE_SEE = "Prices are set per account: get_balance shows yours under `pricing`.";
const NOT_FOUND_FREE = "Nothing found = 0 credits.";
const REPEAT_RULE =
  "Looking up the same profile again is charged again, except on organisation accounts, where a contact the organisation already paid for in the last 28 days is free.";

/** Adds a plain `message` when a single lookup found nothing. Adds only. */
function withNotFound(type: string, result: Record<string, unknown>): Record<string, unknown> {
  const message = notFoundMessage(type, result);
  return message ? { ...result, message } : result;
}

/**
 * One contact by profile address. With the people table on, a contact the user
 * already got for this person from a search comes back free (people-guard.ts).
 */
async function lookupContact(
  ctx: ToolContext,
  type: ExtractorType,
  profile_url: string,
): Promise<Record<string, unknown>> {
  if (ctx.guard && type in BULK_TYPES) {
    // Only a shortcut: when it can't answer, the look-up goes on as always.
    const had = await ctx.guard.call("profile", { url: profile_url, type }).catch((e) => {
      console.error("people guard: profile not checked", e);
      return null;
    });
    if (had) return { linkedin_url: had.linkedin_url, from_cache: true, credits_charged: 0, [BULK_TYPES[type]!.field]: had.values };
  }
  return await callExtractor(ctx.apiBase, ctx.jwt, type, { profile_url });
}

function makeProfileTool(
  name: string,
  title: string,
  description: string,
  type: ExtractorType,
): ToolDef {
  return {
    name,
    title,
    description,
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        profile_url: {
          type: "string",
          description: "Full LinkedIn profile URL, e.g. https://www.linkedin.com/in/johndoe",
        },
      },
      required: ["profile_url"],
    },
    async run(args, ctx) {
      const profile_url = String(args.profile_url ?? "").trim();
      if (!LINKEDIN_RE.test(profile_url)) throw new Error(MSG_PROFILE_URL);
      return withNotFound(type, await lookupContact(ctx, type, profile_url));
    },
  };
}

function makeDirectorTool(
  name: string,
  title: string,
  description: string,
  type: ExtractorType,
): ToolDef {
  return {
    name,
    title,
    description,
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        din: {
          type: "string",
          description: "Director Identification Number (DIN) of an Indian company director: 8 digits, as text, e.g. \"01234567\".",
        },
      },
      required: ["din"],
    },
    async run(args, { jwt, apiBase }) {
      // Checked here, before any backend call, so bad input is free.
      const din = checkDin(args.din);
      return withNotFound(type, await callExtractor(apiBase, jwt, type, { din }));
    },
  };
}

// Lookup types supported in bulk. Each maps to the field its result carries.
const BULK_TYPES: Record<string, { field: string; label: string }> = {
  phone_no: { field: "phone_no", label: "phone number" },
  email: { field: "email", label: "personal email" },
  work_email: { field: "work_email", label: "work email" },
};

const BULK_MAX = 250;

// Export caps. Pure export (packaging already-revealed rows) is fast, so we
// allow big batches. Reveal-and-export runs the slow enrichment waterfall, so a
// call that also reveals is capped much lower to stay inside the connector
// timeout — reveal in batches, then export the whole set in one go.
const EXPORT_MAX = 1000;
const EXPORT_REVEAL_MAX = 100;

// Beta: search tools return only a small sample to the agent — the human opens
// view_url to confirm before we trust bulk output.
const SAMPLE_ROWS = 5;

// lead_search returns EVERY row, but trimmed to these five fields so a size-50
// page stays cheap on tokens. Field names vary by source, so take the first
// non-empty value from the likely keys.
const pickStr = (row: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
};
function compactLead(l: Record<string, unknown>) {
  return {
    id: l.id,
    name:
      pickStr(l, "name", "full_name", "fullname") ??
      ([pickStr(l, "first_name"), pickStr(l, "last_name")].filter(Boolean).join(" ") || undefined),
    title: pickStr(l, "title", "job_title", "designation", "position", "headline"),
    company: pickStr(l, "company", "company_name", "current_company", "companyName"),
    location: pickStr(l, "location", "location_name", "city", "country"),
  };
}

// Exact company-size bands the backend accepts (from /mcp/filter-options).
// Bake them into the schema so the agent never guesses an invalid band.
const HEADCOUNT_BANDS = [
  "1-10",
  "11-50",
  "51-200",
  "201-500",
  "501-1000",
  "1001-5000",
  "5001-10000",
  "10001+",
];

function interpretResult(type: string, result: Record<string, unknown>) {
  const raw = result[BULK_TYPES[type]!.field];
  const notFound =
    raw == null ||
    raw === "" ||
    (typeof raw === "string" && raw.trim().toLowerCase() === "not found") ||
    (Array.isArray(raw) && raw.length === 0);
  return {
    notFound,
    value: notFound ? undefined : raw,
    from_cache: result.from_cache,
    credits_charged: result.credits_charged,
    credits_remaining: result.credits_remaining,
  };
}

export const TOOLS: ToolDef[] = [
  makeProfileTool(
    "find_phone",
    "Find phone number",
    "Find a person's personal phone number(s) from their LinkedIn profile URL. Use when the user wants to call or message one specific person. " +
      "PAID: charges your account's phone price (pricing.phone_no) when a number is found. " + NOT_FOUND_FREE + " " + REPEAT_RULE + " " + PRICE_SEE,
    "phone_no",
  ),
  makeProfileTool(
    "find_personal_email",
    "Find personal email",
    "Find a person's personal email address from their LinkedIn profile URL. Use when the user wants a personal (not company) email for one person. " +
      "PAID: charges your account's email price (pricing.email) when an email is found. " + NOT_FOUND_FREE + " " + REPEAT_RULE + " " + PRICE_SEE,
    "email",
  ),
  makeProfileTool(
    "find_work_email",
    "Find work email",
    "Find a person's work (company) email address from their LinkedIn profile URL. Use for B2B outreach to one person. " +
      "PAID: charges your account's work email price (pricing.work_email) when an email is found. " + NOT_FOUND_FREE + " " + REPEAT_RULE + " " + PRICE_SEE,
    "work_email",
  ),
  makeProfileTool(
    "enrich_profile",
    "Enrich a profile",
    "Fetch a person's full LinkedIn profile (name, headline, experience, education and more) from their profile URL. Use to research one person. No phone or email. " +
      "PAID: charges your account's enrich price (pricing.enrich) when profile data is returned. Nothing found = 0 credits. Every call that returns data is charged, repeats included. " + PRICE_SEE,
    "enrich",
  ),
  makeDirectorTool(
    "find_director_phone",
    "Find director phone",
    "Find a phone number for an Indian company director from their DIN (Director Identification Number, 8 digits). " +
      "PAID: charges your account's director phone price when a number is found; this price is often higher than a normal phone lookup and get_balance does not list it yet. " +
      "Nothing found = 0 credits. Every found lookup is charged, repeats included.",
    "din_phone",
  ),
  makeDirectorTool(
    "find_director_email",
    "Find director email",
    "Find an email for an Indian company director from their DIN (Director Identification Number, 8 digits). " +
      "PAID: charges your account's director email price when an email is found (get_balance does not list this price yet). " +
      "Nothing found = 0 credits. Every found lookup is charged, repeats included.",
    "din_email",
  ),
  {
    name: "reverse_lookup",
    title: "Reverse lookup by phone or email",
    description:
      "Find the person behind an email address or phone number and return their profile. A bare 10-digit number is treated as an Indian mobile (+91 added); otherwise pass the number with its country code, e.g. +14155550123. " +
      "PAID: charges your account's reverse lookup price (pricing.reverse_lookup) when a profile is found. " + NOT_FOUND_FREE + " " + PRICE_SEE,
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        value: {
          type: "string",
          description: "An email address or phone number to reverse-look up",
        },
      },
      required: ["value"],
    },
    async run(args, { jwt, apiBase }) {
      // Checked here, before any backend call, so bad input is free. A bare
      // 10-digit number is still treated as an Indian mobile.
      const value = checkReverseValue(args.value);
      return withNotFound("reverse_lookup", await callExtractor(apiBase, jwt, "reverse_lookup", { lookupValue: value }));
    },
  },
  {
    name: "bulk_lookup",
    title: "Bulk contact lookup",
    description:
      "Find a phone number or email for many LinkedIn profiles in ONE call. Processed one by one server-side and returned as a compact summary, so it uses far fewer tokens than calling a single-lookup tool per profile. Use this whenever you have a list of profiles (e.g. from a spreadsheet). Max 250 profiles per call — split larger lists into batches of 100–250. " +
      "PAID: each profile where the contact is found is charged at your account's price for that type (pricing.phone_no, pricing.email or pricing.work_email). Profiles with nothing found cost 0. Duplicates in the list are removed, so a profile is not charged twice in one call. " +
      REPEAT_RULE + " State the likely cost before a large batch. Stops early if credits run out. " + PRICE_SEE,
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["phone_no", "email", "work_email"],
          description: "What to find for each profile: phone_no, email (personal), or work_email.",
        },
        profile_urls: {
          type: "array",
          items: { type: "string" },
          description: "LinkedIn profile URLs (1–250). Duplicates are removed automatically.",
        },
      },
      required: ["type", "profile_urls"],
    },
    async run(args, ctx) {
      const type = String(args.type ?? "");
      if (!(type in BULK_TYPES)) throw new Error("type must be one of: phone_no, email, work_email");
      const input = Array.isArray(args.profile_urls) ? args.profile_urls : [];
      if (input.length === 0) throw new Error("profile_urls must be a non-empty array");

      // Dedupe (preserve order) so we never charge twice for the same profile,
      // however its URL is written.
      const seen = new Set<string>();
      const urls: string[] = [];
      for (const u of input) {
        const url = String(u ?? "").trim();
        if (!url) continue;
        const key = profileKey(url);
        if (seen.has(key)) continue;
        seen.add(key);
        urls.push(url);
      }
      if (urls.length > BULK_MAX) {
        throw new Error(
          `Too many profiles (${urls.length}). Max ${BULK_MAX} per call — split into batches of 100–250.`,
        );
      }

      const results: Array<Record<string, unknown>> = [];
      let found = 0;
      let not_found = 0;
      let errors = 0;
      let credits_charged_total = 0;
      let credits_remaining: unknown;
      let aborted: string | undefined;

      // Sequential on purpose — gentle on the backend and keeps credit
      // accounting predictable. Per-row failures are recorded and we continue;
      // running out of credits stops the whole batch.
      for (const profile_url of urls) {
        if (!LINKEDIN_RE.test(profile_url)) {
          results.push({ profile_url, status: "error", message: "Not a linkedin.com URL" });
          errors++;
          continue;
        }
        try {
          const r = await lookupContact(ctx, type as ExtractorType, profile_url);
          const got = interpretResult(type, r);
          if (typeof got.credits_charged === "number") credits_charged_total += got.credits_charged;
          if (got.credits_remaining !== undefined) credits_remaining = got.credits_remaining;
          if (got.notFound) {
            not_found++;
            results.push({ profile_url, status: "not_found" });
          } else {
            found++;
            results.push({ profile_url, status: "found", value: got.value, from_cache: got.from_cache });
          }
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e);
          if (e instanceof BackendError && e.code === MCP_NOT_IN_PLAN) {
            // Every other profile would be refused too. Nothing looked up yet:
            // answer with the refusal itself. Otherwise keep the paid results.
            if (found + not_found === 0) throw e;
            aborted = "not_in_plan";
            errors++;
            results.push({ profile_url, status: "error", message });
            break;
          }
          if (message.includes("Not enough credits")) {
            aborted = "out_of_credits";
            break;
          }
          errors++;
          results.push({ profile_url, status: "error", message });
        }
      }

      return {
        type,
        requested: input.length,
        duplicates_removed: input.length - urls.length,
        processed: results.length,
        found,
        not_found,
        errors,
        credits_charged_total,
        credits_remaining,
        ...(aborted ? { aborted } : {}),
        results,
      };
    },
  },
  {
    name: "search_filters",
    title: "Valid values for industries, seniority and job functions",
    description:
      "Return the exact allowed values for the enum-style search filters used by lead_search and company_search: industries (id+label), seniority_levels, functions, years_of_experience, years_at_current_company, company_headcount, profile_languages. FREE. " +
      "Use before filtering by industry, seniority, function, or headcount — a guessed value matches nothing. Pass the id or label back in the corresponding filter (e.g. seniorityLevelIds, functionIds, industries).",
    free: true,
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, required: [] },
    async run(_args, { apiBase }) {
      return await getFilterOptions(apiBase);
    },
  },
  {
    name: "recent_searches",
    title: "Your recent searches, so the agent can reuse them",
    description:
      "List the user's own recent searches — each with its name, kind (lead/company), and how many rows were found / enriched / exported. FREE. " +
      "Use to continue or reuse a past search: reuse its search_id to page or reveal, or copy its targeting into a new lead_search. High enriched/exported counts mark the searches the user acted on.",
    free: true,
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "How many recent searches to return (default 10, max 50)." },
      },
      required: [],
    },
    async run(args, { jwt, apiBase }) {
      let limit = typeof args.limit === "number" ? Math.floor(args.limit) : 10;
      if (limit < 1) limit = 1;
      if (limit > 50) limit = 50;
      const r = await getSearches(apiBase, jwt, limit);
      return {
        total: r.total,
        searches: r.searches,
        note:
          "These are the user's past searches. Reuse a search_id to page/enrich/export it, or infer their target and prefill filters for a new lead_search.",
      };
    },
  },
  {
    name: "lookalike_search",
    title: "Find similar people",
    description:
      "Give ONE LinkedIn profile URL; this enriches it, learns the person's role/company/location, and runs a first-pass lead_search for SIMILAR people — 'here are more like this one'. " +
      "PAID, two charges: the anchor profile is enriched at your account's enrich price (pricing.enrich; 0 if the profile is not found), then the look-alike search charges like lead_search: ceil(rows returned × 0.5) credits, default 10 rows = 5 credits, up to 25 rows per call. " +
      "Returns the anchor summary, the derived_filters it used, and a sample of look-alikes with lead_ids + view_url. " +
      "TO SHARPEN: call search_filters, then re-run lead_search adding the industries / seniorityLevelIds / functionIds / companyHeadcount that match the anchor — the LLM reading the anchor profile picks these best. " +
      "By default it excludes the anchor's own company so you get peers elsewhere, not their colleagues.",
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        profile_url: {
          type: "string",
          description: "Full LinkedIn profile URL of the person to find look-alikes of.",
        },
        exclude_same_company: {
          type: "boolean",
          description: "Exclude people at the anchor's current company (default true — you usually want peers elsewhere).",
        },
        page: { type: "number", description: "1-based page of look-alikes. Default 1." },
      },
      required: ["profile_url"],
    },
    async run(args, { jwt, apiBase }) {
      const profile_url = String(args.profile_url ?? "").trim();
      if (!LINKEDIN_RE.test(profile_url)) throw new Error(MSG_PROFILE_URL);
      const excludeSame = args.exclude_same_company !== false;
      const page = typeof args.page === "number" && args.page > 0 ? args.page : 1;

      // Enrich the anchor (charged) and read its profile blob defensively —
      // provider field names vary, so try several keys for each signal.
      const enriched = (await callExtractor(apiBase, jwt, "enrich", { profile_url })) as Record<string, any>;
      const data = (enriched.enrichment_data ?? enriched) as Record<string, any>;
      const basic = (data.basic_info ?? {}) as Record<string, any>;
      const exp = Array.isArray(data.experience) ? (data.experience as any[]) : [];
      const cur = (exp[0] ?? {}) as Record<string, any>;
      const firstStr = (...vals: unknown[]): string | undefined => {
        for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
        return undefined;
      };
      // Enrichment returns location as an object: { full, country, city }, where
      // country is only a code. Older shapes had a plain string.
      const loc = (basic.location && typeof basic.location === "object" ? basic.location : {}) as Record<string, any>;
      const anchor = {
        name: firstStr(basic.fullname, basic.full_name, basic.name),
        headline: firstStr(basic.headline, basic.occupation, basic.sub_title),
        title: firstStr(cur.title, cur.position, basic.job_title, basic.occupation),
        company: firstStr(cur.companyName, cur.company, basic.current_company, basic.company),
        location: firstStr(basic.location, loc.full, loc.city, basic.location_name, basic.geo, basic.city, basic.country),
      };

      const filters: LeadSearchFilters = {};
      if (anchor.title) filters.jobTitles = [anchor.title];
      if (anchor.location) filters.locations = [anchor.location];
      // Deliberately NOT using the headline as free-text search — it's noisy
      // and over-constrains to ~0 matches. Title (+ location/industry the agent
      // adds via search_filters) is the right look-alike signal.
      if (excludeSame && anchor.company) filters.excludeCurrentCompanies = [anchor.company];

      let results: Record<string, unknown> | null = null;
      if (filters.jobTitles || filters.search) {
        const r = await leadSearch(apiBase, jwt, filters, page);
        results = {
          message: `Found ${r.count} of ${r.total} look-alikes (page ${page}). Charged ${Math.ceil(r.count * 0.5)} credits for the search (ceil of 0.5/row). Verify: ${r.view_url}`,
          search_id: r.search_id,
          count: r.count,
          total: r.total,
          view_url: r.view_url,
          lead_ids: (r.leads ?? []).map((l) => l.id).filter(Boolean),
          sample: (r.leads ?? []).slice(0, SAMPLE_ROWS),
        };
      }

      return {
        anchor,
        derived_filters: filters,
        results,
        note:
          "First pass uses the anchor's title + location only. To sharpen, read the anchor above, call search_filters, " +
          "and re-run lead_search adding industries / seniorityLevelIds / functionIds / companyHeadcount that fit. " +
          "The anchor enrichment was charged as a lookup; the look-alike search bills like any lead search (0.5/row)." +
          (results ? "" : " (No search ran — the profile lacked a usable title/headline; build lead_search manually from the anchor.)"),
      };
    },
  },
  {
    name: "lead_search",
    title: "Search people",
    description:
      "Find PEOPLE by filters (job titles, seniority, function, companies, locations, industries, company headcount). Returns DISCOVERY rows — name, title, company, location — NOT phone/email. " +
      "PAID: charges ceil(rows returned × 0.5) credits (1 row = 1, 10 rows = 5, 25 rows = 13). `size` defaults to 10 (= 5 credits). No daily limit on credit plans. " +
      "Returns up to 25 rows per call. For more, call again with the same search_id, filters and page+1. " +
      "To get CONTACTS, reveal separately afterwards (lead_enrich for one, export_leads for many) — priced per contact. " +
      "Because discovery bills, get filters right FIRST (preparation is free): (1) for industry/seniority/function/headcount, call search_filters for exact values; (2) recall recent_searches to reuse targeting; (3) then run lead_search. " +
      "COST CONTROL: keep size small (default 10). Raise only on request, and state the cost first for anything large (e.g. 25 rows = 13 credits). Use get_balance if a search may exceed credits. " +
      "IF total IS 0: filters too tight — broaden and retry. Check `ignored_filters` for filters that didn't apply.",
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        filters: {
          type: "object",
          description: "Lead filters. All optional; combine to narrow results. For industries/seniorityLevelIds/functionIds use exact ids or labels from search_filters.",
          properties: {
            search: { type: "string", description: "Free-text keyword search across the profile." },
            jobTitles: { type: "array", items: { type: "string" }, description: "Current job titles to match, e.g. [\"Head of Sales\", \"CMO\"]." },
            pastJobTitles: { type: "array", items: { type: "string" }, description: "Titles the person held previously." },
            companies: { type: "array", items: { type: "string" }, description: "Current employer names to match." },
            pastCompanies: { type: "array", items: { type: "string" }, description: "Former employer names." },
            locations: { type: "array", items: { type: "string" }, description: "Person locations, e.g. [\"Bangalore\", \"United States\"]." },
            companyHeadquarterLocations: { type: "array", items: { type: "string" }, description: "Filter by where the person's company is headquartered." },
            industries: { type: "array", items: { type: "string" }, description: "Industry ids or labels (see search_filters → industries)." },
            seniorityLevelIds: { type: "array", items: { type: "string" }, description: "Seniority ids or labels (see search_filters → seniority_levels), e.g. \"CXO\", \"Director\"." },
            functionIds: { type: "array", items: { type: "string" }, description: "Job-function ids or labels (see search_filters → functions), e.g. \"Engineering\", \"Sales\"." },
            companyHeadcount: { type: "array", items: { type: "string", enum: HEADCOUNT_BANDS }, description: "Company size bands. Allowed: " + HEADCOUNT_BANDS.join(", ") + "." },
            recentlyChangedJobs: { type: "boolean", description: "Only people who recently changed jobs (a strong outreach signal)." },
            excludeCurrentCompanies: { type: "array", items: { type: "string" }, description: "Exclude people currently at these companies (e.g. your own customers)." },
            excludeCurrentJobTitles: { type: "array", items: { type: "string" }, description: "Exclude these current titles." },
            excludeLocations: { type: "array", items: { type: "string" }, description: "Exclude these locations." },
            maxPerCompany: { type: "number", description: "Cap leads returned per company (spreads results across more companies)." },
          },
        },
        size: { type: "number", description: "How many rows to return and bill (0.5 credit each, total rounded up). Default 10. At most 25 rows come back per call. Keep small; raise only on request and disclose cost first." },
        page: { type: "number", description: "1-based page number. Default 1. For the next people, add 1 and send the same search_id and filters. Without the search_id a new search starts and some people are skipped." },
        search_id: { type: "string", description: "Reuse a search_id from a prior call to continue the same search instead of starting over." },
      },
      required: ["filters"],
    },
    async run(args, { jwt, apiBase, guard }) {
      const filters = (args.filters ?? {}) as LeadSearchFilters;
      let size = typeof args.size === "number" && args.size > 0 ? Math.floor(args.size) : 10;
      if (size > 100) size = 100;
      const page = typeof args.page === "number" && args.page > 0 ? args.page : 1;
      const search_id =
        typeof args.search_id === "string" && args.search_id.trim() ? checkSearchId(args.search_id) : undefined;
      const r = await leadSearch(apiBase, jwt, filters, page, search_id, size);
      // For the people table. The search is already paid for, so it never fails because of this.
      await guard
        ?.call("remember", { search_id: r.search_id, page, size, total: r.total, more: r.has_more, filters, view_url: r.view_url, leads: (r.leads ?? []).map((l) => ({ id: l.id, linkedin_url: l.linkedin_url })) })
        .catch((e) => console.error("people table: search not remembered", e));
      // Every row on this page, compacted to id/name/title/company/location.
      const leads = (r.leads ?? []).map(compactLead);
      return {
        // A page asked for again comes back free, so the backend's own number is used.
        message: `Found ${r.count} of ${r.total} (discovery, no contacts). Charged ${r.credits_charged ?? Math.ceil(r.count * 0.5)} credits (ceil of 0.5/row; a page you already have is free). Reveal contacts separately. Verify: ${r.view_url}`,
        search_id: r.search_id,
        page,
        size,
        count: r.count,
        total: r.total,
        view_url: r.view_url,
        ...(r.result_cap !== undefined ? { result_cap: r.result_cap } : {}),
        ...(r.ignored_filters ? { ignored_filters: r.ignored_filters } : {}),
        // Id list for this page, kept for callers that pass it straight to
        // export_leads. The same ids are on each row in `leads`.
        lead_ids: (r.leads ?? []).map((l) => l.id).filter(Boolean),
        leads,
        note:
          "Discovery rows (id/name/title/company/location) — no contacts yet. All rows on this page are in `leads`. " +
          "Reveal contacts: lead_enrich(lead_id, types) for one, export_leads(search_id, lead_ids, types) for many. " +
          ((r.has_more ?? r.total > r.count) ? "More rows: reuse search_id with page+1 (up to 25 rows per call)." : ""),
      };
    },
  },
  {
    name: "company_search",
    title: "Search companies",
    description:
      "Find COMPANIES in PeakAI's database by filters (industries, locations, headcount). FREE discovery — no credits charged. No daily limit. " +
      "`size` defaults to 10 and the tool returns at most `size` companies. To reach the PEOPLE at these companies, take their names and run lead_search with companies:[...] (+ jobTitles/seniority). " +
      "IF total IS 0: broaden the filters and retry; check `ignored_filters` for filters that didn't apply.",
    free: true,
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        filters: {
          type: "object",
          description: "Company filters. All optional; combine to narrow results. Use exact industry ids/labels from search_filters.",
          properties: {
            search: { type: "string", description: "Free-text keyword search across company data." },
            industries: { type: "array", items: { type: "string" }, description: "Industry ids or labels (see search_filters → industries)." },
            locations: { type: "array", items: { type: "string" }, description: "Company locations to match." },
            headcount: { type: "array", items: { type: "string", enum: HEADCOUNT_BANDS }, description: "Company size bands. Allowed: " + HEADCOUNT_BANDS.join(", ") + "." },
          },
        },
        size: { type: "number", description: "How many companies to return. Default 10. Free discovery." },
        page: { type: "number", description: "1-based page number. Default 1. To pull more, keep search_id and increment this." },
        search_id: { type: "string", description: "Reuse a search_id from a prior call to continue the same search." },
      },
      required: ["filters"],
    },
    async run(args, { jwt, apiBase }) {
      const filters = (args.filters ?? {}) as CompanySearchFilters;
      let size = typeof args.size === "number" && args.size > 0 ? Math.floor(args.size) : 10;
      if (size > 100) size = 100;
      const page = typeof args.page === "number" && args.page > 0 ? args.page : 1;
      const search_id =
        typeof args.search_id === "string" && args.search_id.trim() ? checkSearchId(args.search_id) : undefined;
      const r = await companySearch(apiBase, jwt, filters, page, search_id, size);
      // Never hand back more than was asked for, even if the backend page is
      // bigger (it returned 3 for size 2, and 50 for size 30).
      const companies = (r.companies ?? []).slice(0, size);
      const sample = companies.slice(0, SAMPLE_ROWS);
      return {
        message: `Found ${companies.length} of ${r.total} (free discovery). Verify: ${r.view_url}`,
        search_id: r.search_id,
        page,
        size,
        count: companies.length,
        total: r.total,
        view_url: r.view_url,
        ...(r.result_cap !== undefined ? { result_cap: r.result_cap } : {}),
        ...(r.ignored_filters ? { ignored_filters: r.ignored_filters } : {}),
        sample,
        companies,
        note:
          "Free discovery. All returned companies are in `companies`; `sample` is the first few. " +
          "For people at these companies, run lead_search with companies:[...]. " +
          (r.total > r.count ? "More: reuse search_id with page+1." : ""),
      };
    },
  },
  {
    name: "lead_enrich",
    title: "Get contact for a lead",
    description:
      "Get contact details (phone, personal email, work email) for ONE lead found via lead_search. PAID per contact found: each entry in `types` that returns a value is charged at your account's price for that type (pricing.phone_no, pricing.email, pricing.work_email); a type with nothing found costs 0. This is on top of the search charge. " +
      REPEAT_RULE + " " + PRICE_SEE + " " +
      "Only request the types the user actually needs (prefer work_email for B2B outreach), and only for the specific leads they want — do NOT bulk-enrich a whole search. " +
      "Pass the lead's `id` from lead_search results — NOT a URL. Returns a value per type; empty or null means none was found and nothing was charged for that type.",
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        lead_id: {
          type: "string",
          description: "The lead `id` from lead_search results (not a linkedin_url).",
        },
        types: {
          type: "array",
          items: { type: "string", enum: ["phone_no", "email", "work_email"] },
          description: "Which contacts to fetch: phone_no, email (personal), work_email. Each one found is charged.",
        },
      },
      required: ["lead_id", "types"],
    },
    async run(args, { jwt, apiBase, guard }) {
      const raw_id = String(args.lead_id ?? "").trim();
      if (LINKEDIN_RE.test(raw_id)) {
        throw new Error("Pass the lead `id` from lead_search results, not a linkedin_url — lead_enrich resolves the id.");
      }
      // Checked here, before any backend call, so a bad id is free.
      const lead_id = checkLeadId(raw_id);
      const input = Array.isArray(args.types) ? args.types : [];
      const seen = new Set<string>();
      const types: string[] = [];
      for (const t of input) {
        const type = String(t ?? "").trim();
        if (type && type in BULK_TYPES && !seen.has(type)) {
          seen.add(type);
          types.push(type);
        }
      }
      if (types.length === 0) {
        throw new Error("types must be a non-empty array of: phone_no, email, work_email");
      }
      // With the people table on, a contact the user already got there is not paid for again.
      if (guard) return await guard.call("enrich", { lead_id, types });
      return await leadEnrich(apiBase, jwt, lead_id, types);
    },
  },
  {
    name: "export_leads",
    title: "Export contacts for leads",
    description:
      "Reveal phone/email for MANY searched leads at once — the bulk version of lead_enrich, and the efficient way to get contacts after a discovery lead_search. " +
      "COST: (1) Reveal: each contact found is charged at your account's price for that type, the same as lead_enrich; nothing found = 0; contacts already revealed are free. " +
      "(2) Export row fee: none for leads that came from lead_search, because lead_search already charged for those rows. Rows never exported before (e.g. from a search made outside this connector) cost floor(rows × 0.5) credits, at least 2. Exporting the same rows again is free. " +
      "Pass search_id + the lead_ids to reveal + the `types` wanted. ONLY call after the user confirms they want these contacts, and state the count and cost first. " + PRICE_SEE + " " +
      "TWO MODES via `types`: " +
      "(a) omit `types` → fast pure export of contacts already revealed — use this to take up to " + String(EXPORT_MAX) + " out at once. " +
      "(b) include `types` → also reveal those contacts for any unrevealed rows (each type charged per lead); keep these calls to " + String(EXPORT_REVEAL_MAX) + " leads or fewer since revealing is slower. " +
      "To export a large set with fresh contacts: reveal in batches of ~" + String(EXPORT_REVEAL_MAX) + " (types set), then do one final export with types omitted to pull everything together. " +
      "Returns COUNTS + a 3-row sample only; the full contacts live behind the search's view_url.",
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        search_id: { type: "string", description: "The search_id from lead_search." },
        lead_ids: {
          type: "array",
          items: { type: "string" },
          description: "Lead `id`s from lead_search to export (1–" + String(EXPORT_MAX) + "). NOT URLs. Duplicates are removed.",
        },
        types: {
          type: "array",
          items: { type: "string", enum: ["phone_no", "email", "work_email"] },
          description: "OPTIONAL. Contacts to reveal for unrevealed rows before exporting. Omit to export only already-revealed contacts (fast, large batches). Each contact found is charged at your account's price for that type.",
        },
      },
      required: ["search_id", "lead_ids"],
    },
    async run(args, { jwt, apiBase }) {
      // Checked here, before any backend call, so bad ids are free.
      const search_id = checkSearchId(args.search_id);

      const rawIds = Array.isArray(args.lead_ids) ? args.lead_ids : [];
      const seenId = new Set<string>();
      const lead_ids: string[] = [];
      for (const v of rawIds) {
        const id = String(v ?? "").trim();
        if (!id) continue;
        if (LINKEDIN_RE.test(id)) {
          throw new Error("lead_ids must be lead `id`s from lead_search, not URLs.");
        }
        if (!isUuid(id)) throw new Error(MSG_LEAD_ID);
        if (!seenId.has(id)) {
          seenId.add(id);
          lead_ids.push(id);
        }
      }
      if (lead_ids.length === 0) throw new Error("lead_ids must be a non-empty array of lead ids");

      const rawTypes = Array.isArray(args.types) ? args.types : [];
      const seenType = new Set<string>();
      const types: string[] = [];
      for (const t of rawTypes) {
        const type = String(t ?? "").trim();
        if (type && type in BULK_TYPES && !seenType.has(type)) {
          seenType.add(type);
          types.push(type);
        }
      }
      const revealing = types.length > 0;

      // Reveal-and-export is slow per row → tighter cap; pure export is fast.
      const cap = revealing ? EXPORT_REVEAL_MAX : EXPORT_MAX;
      if (lead_ids.length > cap) {
        throw new Error(
          revealing
            ? `Too many leads to reveal in one call (${lead_ids.length}). Max ${cap} when types are set — reveal in batches of ~${cap}, then export the full set with types omitted.`
            : `Too many leads (${lead_ids.length}). Max ${cap} per export call.`,
        );
      }

      const r = await exportLeads(apiBase, jwt, search_id, lead_ids, revealing ? types : undefined);

      // Compress: counts + a tiny sample, never the full row set.
      const leads = r.leads ?? [];
      const hasVal = (v: unknown) =>
        Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== "";
      const countTypes = revealing ? types : ["phone_no", "email", "work_email"];
      const found: Record<string, number> = {};
      for (const t of countTypes) found[t] = leads.filter((l) => hasVal(l[t])).length;
      const sample = leads.slice(0, 3).map((l) => ({
        name: l.name,
        company: l.company,
        phone_no: l.phone_no,
        email: l.email,
        work_email: l.work_email,
      }));

      // The backend's credits_charged is the row fee only. Reveals are billed one
      // by one before it and their total is not returned, so say so instead of
      // "Charged 0 credits". credits_remaining is read after both, but only comes
      // back when there was a row fee.
      const foundText = Object.entries(found)
        .filter(([, n]) => revealing || n > 0)
        .map(([t, n]) => `${n} ${BULK_TYPES[t]!.label}${n === 1 ? "" : "s"}`)
        .join(", ");
      return {
        message:
          `Exported ${leads.length}/${lead_ids.length} leads. ` +
          `Row fee: ${r.credits_charged} credits (${r.charged_rows} billed rows). ` +
          `Contacts found: ${foundText || "none"}.` +
          (revealing
            ? " Each contact revealed for the first time is also charged at your account's price for that type; that is not part of the row fee."
            : "") +
          (r.credits_remaining != null
            ? ` ${r.credits_remaining} credits remaining.`
            : revealing
              ? " Your credit balance shows the new total."
              : ""),
        mode: revealing ? "reveal_and_export" : "export_only",
        requested: lead_ids.length,
        exported: leads.length,
        enriched_count: r.enriched_count,
        charged_rows: r.charged_rows,
        credits_charged: r.credits_charged,
        credits_remaining: r.credits_remaining,
        found,
        sample,
        note:
          "Only counts + a 3-row sample are returned to keep this cheap on tokens. " +
          "All exported contacts are saved on the search — open its view_url to download the full set.",
      };
    },
  },
  {
    name: "get_balance",
    title: "Your credit balance and your lookup prices",
    description:
      "Check the remaining PeakAI credit balance, plan, and this account's per-lookup prices (`pricing`: credits per phone, personal email, work email, enrich and reverse lookup found). FREE — no credits charged. Use before a paid call to state its cost.",
    free: true,
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, required: [] },
    async run(_args, { jwt, apiBase }) {
      return await getCredits(apiBase, jwt);
    },
  },
  ...TEAM_TOOLS,
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
