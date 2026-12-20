// Input checks that run in the MCP server BEFORE any backend call, so bad input
// is always free and never comes back as "Not enough credits". Pure functions,
// no imports, so they can be tested on their own.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

export const MSG_DIN = "DIN must be an 8-digit number.";
export const MSG_REVERSE = "Enter a valid email address or a phone number with country code.";
export const MSG_LEAD_ID = "Lead ID not found. Use an id from lead_search results.";
export const MSG_SEARCH_ID = "Search ID not found. Run a new search.";
export const MSG_PROFILE_URL =
  "Enter a full LinkedIn profile URL, like https://www.linkedin.com/in/name.";

/**
 * DIN: 8 digits, kept as a string (leading zeros matter). A shorter all-digit
 * DIN whose leading zeros were dropped is padded back to 8, exactly as the
 * backend already does, so input that worked before keeps working.
 */
export function checkDin(raw: unknown): string {
  const din = String(raw ?? "").trim();
  if (!/^\d{1,8}$/.test(din)) throw new Error(MSG_DIN);
  return din.padStart(8, "0");
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * reverse_lookup value: an email, or a phone number. A bare 10-digit number is
 * an Indian mobile (+91 added, as before). Anything else must carry a country
 * code: "+" then 8 to 15 digits. Spaces, dashes, dots and brackets are dropped.
 */
export function checkReverseValue(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) throw new Error(MSG_REVERSE);
  if (value.includes("@")) {
    if (!EMAIL_RE.test(value)) throw new Error(MSG_REVERSE);
    return value;
  }
  const compact = value.replace(/[\s\-().]/g, "");
  if (/^\d{10}$/.test(compact)) return `+91${compact}`;
  if (/^\+\d{8,15}$/.test(compact)) return compact;
  throw new Error(MSG_REVERSE);
}

/** A lead id from lead_search (a UUID). Anything else is not a lead id. */
export function checkLeadId(raw: unknown): string {
  const id = String(raw ?? "").trim();
  if (!isUuid(id)) throw new Error(MSG_LEAD_ID);
  return id;
}

/** A search_id from lead_search / company_search (a UUID). */
export function checkSearchId(raw: unknown): string {
  const id = String(raw ?? "").trim();
  if (!isUuid(id)) throw new Error(MSG_SEARCH_ID);
  return id;
}

const NOT_FOUND_WORDS: Record<string, string> = {
  phone_no: "phone number",
  email: "personal email",
  work_email: "work email",
  din_phone: "phone number",
  din_email: "email",
};

function isMissing(v: unknown): boolean {
  return (
    v == null ||
    v === "" ||
    (typeof v === "string" && v.trim().toLowerCase() === "not found") ||
    (Array.isArray(v) && v.length === 0)
  );
}

/**
 * For a single lookup result, a plain message when nothing was found. The
 * backend does not charge for a miss (it returns before billing), and a miss
 * response carries no credits_charged, so we say so.
 * Returns undefined when something was found.
 */
export function notFoundMessage(type: string, result: Record<string, unknown>): string | undefined {
  if (type === "enrich") {
    return isMissing(result.enrichment_data)
      ? "No profile data found for this profile. No credits were charged."
      : undefined;
  }
  if (type === "reverse_lookup") {
    return result.status === "not_found"
      ? "No profile found for this email or phone number. No credits were charged."
      : undefined;
  }
  const field = type === "din_phone" ? "phone_no" : type === "din_email" ? "email" : type;
  if (!(field in result) || !isMissing(result[field])) return undefined;
  const what = NOT_FOUND_WORDS[type] ?? "contact";
  const where = type.startsWith("din_") ? "this DIN" : "this profile";
  const charged = result.credits_charged;
  const tail = charged === undefined || charged === 0 ? " No credits were charged." : "";
  return `No ${what} found for ${where}.${tail}`;
}

// ---- Redirect URIs (OAuth) ----

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Does the redirect_uri sent to /oauth/authorize match one registered by the
 * client? Exact match, except loopback http URIs (Claude Code and other local
 * clients), where the port is ignored as RFC 8252 section 7.3 asks.
 */
export function redirectUriMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (req.protocol !== "http:" || !LOOPBACK_HOSTS.has(req.hostname)) return false;
  for (const r of registered) {
    let reg: URL;
    try {
      reg = new URL(r);
    } catch {
      continue;
    }
    if (
      reg.protocol === "http:" &&
      reg.hostname === req.hostname &&
      reg.pathname === req.pathname &&
      reg.search === req.search
    ) {
      return true;
    }
  }
  return false;
}

// ---- Hosts ----

/** The only hostnames this server answers on. Any other Host gets a 404. */
export const ALLOWED_HOSTS = new Set([
  "mcp.linkedinenrich.com",
  "mcp.thepeakai.com",
  // Local `wrangler dev` only. Cloudflare routes by hostname, so these never
  // reach the deployed worker.
  "localhost",
  "127.0.0.1",
]);

/**
 * Hostnames that serve the directory version (see src/directory.ts). Bob's
 * call (20 Dec): mcp.thepeakai.com is the address listed in Claude's
 * directory. The full 16-tool list stays on mcp.linkedinenrich.com.
 */
export const DIRECTORY_HOSTS = new Set<string>(["mcp.thepeakai.com"]);

export function hostAllowed(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return ALLOWED_HOSTS.has(host) || DIRECTORY_HOSTS.has(host);
  } catch {
    return false;
  }
}

/** Which tool list a request gets: the directory version on its own host, else the full list. */
export function profileForUrl(url: string): "full" | "directory" {
  try {
    return DIRECTORY_HOSTS.has(new URL(url).hostname) ? "directory" : "full";
  } catch {
    return "full";
  }
}
