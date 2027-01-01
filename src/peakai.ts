export type ExtractorType =
  | "email"
  | "work_email"
  | "phone_no"
  | "enrich"
  | "reverse_lookup"
  | "din_phone"
  | "din_email";

export interface ExtractorResult {
  linkedin_url?: string;
  [key: string]: unknown;
}

/** Which kind of call failed, so a 400/404 can say what to fix. */
export type ErrorContext = "lookup" | "search" | "enrich" | "export" | "other";

/**
 * Map a backend error (HTTP status + body) to a clean, user-facing message.
 * Never leaks the raw backend body — that can expose the underlying data vendor.
 * Every message is plain text; never a bare "Internal Server Error" or
 * "Bad Request".
 */
export function mapBackendError(status: number, body: string, ctx: ErrorContext = "other"): string {
  const b = body.toLowerCase();
  // Plan gate: search is a credit-feature; unlimited-plan users are blocked.
  // Pass this through verbatim-ish so they don't see the "recharge" line.
  if (b.includes("unlimited plan") || b.includes("not available on")) {
    return "Search is not available on the unlimited plan.";
  }
  if (status === 401 || b.includes("expired") || b.includes("invalid token") || b.includes("unauthor")) {
    return "Invalid or expired access token";
  }
  if (status === 402 || b.includes("not enough credit") || b.includes("recharge") || b.includes("insufficient")) {
    if (b.includes("organisation credit allocation")) {
      return "Your organisation credit allocation is used up or not set. Ask your organisation admin to allocate credits.";
    }
    return "Not enough credits. Please recharge.";
  }
  if (status === 403 || b.includes("not enabled") || b.includes("api access")) {
    return "API access is not enabled for your account. Email studio@thepeakai.com to enable it.";
  }
  if (b.includes("daily") && b.includes("credit limit")) {
    return "Your plan's daily limit for this kind of lookup is reached. It resets at midnight IST.";
  }
  if (status === 429 || b.includes("daily") || b.includes("too many")) {
    if (b.includes("daily")) {
      return "Daily free search limit reached. Try again tomorrow, or narrow your filters and reuse the same search_id to page further.";
    }
    return "Too many requests in a short time. Wait a minute and try again.";
  }
  // Ids that don't exist.
  if (b.includes("lead not found") || (ctx === "enrich" && (status === 404 || status === 400))) {
    return "Lead ID not found. Use an id from lead_search results.";
  }
  if (b.includes("no matching leads")) {
    return "Search ID not found, or these lead IDs are not in that search. Use the search_id and lead ids from lead_search.";
  }
  if (b.includes("invalid search_id") || b.includes("search not found") || (ctx === "search" && status === 404)) {
    return "Search ID not found. Run a new search.";
  }
  if (status === 422) {
    return "PeakAI could not open this LinkedIn profile. Use the public profile URL (linkedin.com/in/...). No credits were charged.";
  }
  if (status === 400 || status === 404) {
    if (ctx === "search") {
      // Never echo the raw body (can leak the data vendor). Point at the fix.
      return "Invalid search request — check your filter values with search_filters (use exact ids/labels).";
    }
    if (ctx === "export") {
      return "Invalid export request. Use the search_id and lead ids from lead_search.";
    }
    return "PeakAI could not read this input. Check the value and try again.";
  }
  if (status >= 500) {
    return `PeakAI could not finish this request right now (error ${status}). Please try again in a minute.`;
  }
  return `PeakAI request failed (${status})`;
}

/** Backend code for an account whose plan doesn't include MCP (the unlimited plan). */
export const MCP_NOT_IN_PLAN = "MCP_NOT_IN_PLAN";

/** A failed backend call. `code` is set only when callers need to act on it. `status` is the HTTP status it came with. */
export class BackendError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "BackendError";
    this.code = code;
    this.status = status;
  }
}

/**
 * The error to throw for a failed backend response. The plan refusal is written
 * by our own backend for users, so its text is shown as it came. Everything else
 * goes through mapBackendError.
 */
async function backendError(res: Response, ctx: ErrorContext = "other"): Promise<BackendError> {
  const body = await res.text();
  let parsed: { code?: unknown; error?: unknown } | null = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    // not JSON: mapped below
  }
  if (parsed?.code === MCP_NOT_IN_PLAN) {
    const text = typeof parsed.error === "string" ? parsed.error.trim() : "";
    return new BackendError(text || "MCP isn't part of your PeakAI plan. No credits were used.", MCP_NOT_IN_PLAN, res.status);
  }
  return new BackendError(mapBackendError(res.status, body, ctx), undefined, res.status);
}

export async function callExtractor(
  apiBase: string,
  jwt: string,
  type: ExtractorType,
  params: Record<string, string>,
): Promise<ExtractorResult> {
  // POST /mcp on the new backend — the lookup endpoint that accepts a regular
  // Nhost access token via the Authorization header. `params` carries the
  // type-specific input (profile_url, din, or value), sent in the JSON body
  // alongside the lookup `type`.
  const res = await fetch(`${apiBase}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ type, ...params }),
  });

  if (!res.ok) {
    throw await backendError(res, "lookup");
  }
  return (await res.json()) as ExtractorResult;
}

export async function getCredits(apiBase: string, jwt: string): Promise<unknown> {
  // Under /mcp like every other call here, so the backend's plan check covers it.
  const res = await fetch(`${apiBase}/mcp/balance`, {
    method: "GET",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
  });
  if (!res.ok) throw await backendError(res);
  const data = (await res.json()) as Record<string, unknown>;
  // /mcp/balance returns { credits, account_type } — `credits` already
  // reflects organisation credits for org accounts, so no effective-credit
  // reconciliation is needed anymore.
  // Also pass on the account's own per-lookup prices and plan limits, so the
  // agent can state the real cost before a paid call (prices differ by account).
  const out: Record<string, unknown> = {
    credits: data.credits,
    account_type: data.account_type,
  };
  for (const k of [
    "pricing",
    "plan",
    "is_unlimited",
    "daily_phone_limit",
    "daily_email_limit",
    "daily_phone_remaining",
    "daily_email_remaining",
  ]) {
    if (data[k] !== undefined) out[k] = data[k];
  }
  return out;
}

/**
 * POST a JSON body to a backend path with the user's JWT and return the parsed
 * JSON response. Shared by the /mcp/* search + enrich endpoints below. Backend
 * errors are mapped to clean messages via mapBackendError (never leaks the raw
 * body / underlying data vendor).
 */
async function postJson(
  apiBase: string,
  path: string,
  jwt: string,
  body: unknown,
  ctx: ErrorContext = "other",
): Promise<unknown> {
  const res = await fetch(`${apiBase}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await backendError(res, ctx);
  return await res.json();
}

export interface LeadSearchFilters {
  search?: string;
  jobTitles?: string[];
  pastJobTitles?: string[];
  companies?: string[];
  pastCompanies?: string[];
  locations?: string[];
  companyHeadquarterLocations?: string[];
  industries?: string[];
  companyHeadcount?: string[];
  seniorityLevelIds?: string[];
  functionIds?: string[];
  recentlyChangedJobs?: boolean;
  excludeCurrentCompanies?: string[];
  excludeCurrentJobTitles?: string[];
  excludeLocations?: string[];
  maxPerCompany?: number;
}

export interface LeadSearchResult {
  search_id: string;
  total: number;
  count: number;
  view_url: string;
  leads: Array<Record<string, unknown>>;
  result_cap?: number;
  ignored_filters?: unknown;
  credits_charged?: number;
  /** False when the search has nobody left to show. */
  has_more?: boolean;
}

export interface CompanySearchFilters {
  search?: string;
  industries?: string[];
  locations?: string[];
  headcount?: string[];
}

export interface CompanySearchResult {
  search_id: string;
  total: number;
  count: number;
  view_url: string;
  companies: Array<Record<string, unknown>>;
  result_cap?: number;
  ignored_filters?: unknown;
}

export interface LeadEnrichResult {
  lead_id: string;
  vanity_url?: string;
  phone_no: string[];
  email: string[];
  work_email: string[];
}

/**
 * POST /mcp/lead-search — on the mcp channel this charges ceil(rows × 0.5)
 * credits on the rows returned (default 10 rows, at most 25 per page). Returns
 * a persisted search + one page of leads. Pass `searchId` from a prior call to append the
 * next page under the same search instead of starting a new one.
 */
export async function leadSearch(
  apiBase: string,
  jwt: string,
  filters: LeadSearchFilters,
  page: number,
  searchId?: string,
  size?: number,
): Promise<LeadSearchResult> {
  const body: Record<string, unknown> = { filters, page };
  if (searchId) body.search_id = searchId;
  if (size && size > 0) body.limit = size;
  return (await postJson(apiBase, "/mcp/lead-search", jwt, body, "search")) as LeadSearchResult;
}

/** POST /mcp/company-search — FREE company search. One page = 50 companies. */
export async function companySearch(
  apiBase: string,
  jwt: string,
  filters: CompanySearchFilters,
  page: number,
  searchId?: string,
  size?: number,
): Promise<CompanySearchResult> {
  const body: Record<string, unknown> = { filters, page };
  if (searchId) body.search_id = searchId;
  if (size && size > 0) body.limit = size;
  return (await postJson(apiBase, "/mcp/company-search", jwt, body, "search")) as CompanySearchResult;
}

/**
 * GET /mcp/filter-options — public reference data (no auth): valid ids/labels
 * for the enum-style filters (industries, seniority, functions, headcount, …).
 * Fetch this to build precise searches; guessed enum values match nothing.
 */
export async function getFilterOptions(apiBase: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${apiBase}/mcp/filter-options`, {
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) throw await backendError(res);
  return (await res.json()) as Record<string, unknown>;
}

export interface SearchSummary {
  search_id: string;
  search_name: string | null;
  kind: "lead" | "company";
  total_rows: number;
  enriched_rows: number;
  exported_rows: number;
  created_at: string;
  updated_at?: string | null;
}

/**
 * GET /mcp/searches — the user's own recent searches (one row each, with
 * found/enriched/exported counts). This is the "memory" the agent can recall to
 * continue prior work and reuse a person's targeting across sessions.
 */
export async function getSearches(
  apiBase: string,
  jwt: string,
  limit: number,
): Promise<{ searches: SearchSummary[]; total: number }> {
  const res = await fetch(`${apiBase}/mcp/searches?limit=${limit}`, {
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
  });
  if (!res.ok) throw await backendError(res);
  return (await res.json()) as { searches: SearchSummary[]; total: number };
}

/** One person of a saved search, with only the contacts this user already paid for. */
export interface SavedLead {
  id: string;
  name: string | null;
  title: string | null;
  company: string | null;
  location: string | null;
  linkedin_url: string | null;
  /** "exported" once the people search itself was paid for. */
  status: string;
  created_at: string;
  phone_no: string[] | null;
  email: string[] | null;
  work_email: string[] | null;
}

/** GET /mcp/searches/:id — FREE. One search of this user: its people and the contacts already paid for. */
export async function getSearch(apiBase: string, jwt: string, searchId: string): Promise<{ leads: SavedLead[] }> {
  const res = await fetch(`${apiBase}/mcp/searches/${searchId}`, {
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
  });
  if (!res.ok) throw await backendError(res, "search");
  const data = (await res.json()) as { leads?: SavedLead[] };
  return { leads: data.leads ?? [] };
}

/**
 * POST /mcp/search-enrich — CHARGED per lookup (channel tagged 'mcp' server-side).
 * Resolves contact details for a lead by its `id` (from lead_search), NOT a URL.
 */
export async function leadEnrich(
  apiBase: string,
  jwt: string,
  lead_id: string,
  types: string[],
): Promise<LeadEnrichResult> {
  return (await postJson(apiBase, "/mcp/search-enrich", jwt, { lead_id, types }, "enrich")) as LeadEnrichResult;
}

export interface ExportLeadsResult {
  enriched_count: number;
  credits_charged: number;
  credits_remaining: number | null;
  charged_rows: number;
  leads: Array<Record<string, unknown>>;
}

/**
 * POST /mcp/lead-export — the deliberate EXPORT step: take MANY searched leads
 * out in ONE call. Two modes, set by `types`:
 *  - types omitted → pure export of already-revealed contacts (fast; the heavy
 *    enrichment already happened). Good for taking ~1000 out at once.
 *  - types provided → reveal-and-export: unrevealed rows are enriched
 *    concurrently (8 at a time) and billed as one batch; already-revealed rows
 *    are free. Slower per row, so keep these batches smaller.
 * Export is charged (0.5 credit/row, min 2) on rows not previously exported;
 * re-downloading an already-exported row is free.
 */
export async function exportLeads(
  apiBase: string,
  jwt: string,
  searchId: string,
  leadIds: string[],
  types?: string[],
): Promise<ExportLeadsResult> {
  const body: Record<string, unknown> = { search_id: searchId, lead_ids: leadIds };
  if (types && types.length > 0) body.enrich_types = types;
  return (await postJson(apiBase, "/mcp/lead-export", jwt, body, "export")) as ExportLeadsResult;
}

export async function exchangePassword(
  apiBase: string,
  id: string,
  password: string,
): Promise<{ access_token: string; email?: string; token_expires_in?: string }> {
  const res = await fetch(`${apiBase}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, password }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  return (await res.json()) as {
    access_token: string;
    email?: string;
    token_expires_in?: string;
  };
}

/**
 * Refresh an Nhost session using the stored refresh token.
 * Hits POST {nhostAuthBase}/v1/token?refreshToken=<token>.
 * Returns the new accessToken and (rotated) refreshToken.
 */
export async function refreshNhost(
  nhostAuthBase: string,
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken: string; accessTokenExpiresIn: number } | null> {
  const url = `${nhostAuthBase}/v1/token?refreshToken=${encodeURIComponent(refreshToken)}`;
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    accessToken?: string;
    refreshToken?: string;
    accessTokenExpiresIn?: number;
  };
  if (!data.accessToken || !data.refreshToken) return null;
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    accessTokenExpiresIn: data.accessTokenExpiresIn ?? 900,
  };
}

/**
 * Decode JWT exp claim without verification.
 * Returns Unix-seconds, or null if unparseable.
 */
export function jwtExp(jwt: string): number | null {
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  try {
    // base64url → base64
    const padded = parts[1]!.replace(/-/g, "+").replace(/_/g, "/").padEnd(parts[1]!.length + ((4 - (parts[1]!.length % 4)) % 4), "=");
    const json = atob(padded);
    const claims = JSON.parse(json) as { exp?: number };
    return claims.exp ?? null;
  } catch {
    return null;
  }
}
