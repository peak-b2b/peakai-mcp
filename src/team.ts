import { BackendError, getCredits, mapBackendError } from "./peakai";
import type { ToolDef } from "./tools";

/**
 * Team tools for organisation admins: team_usage reads what each teammate used,
 * invite_teammate sends an invite. On both servers; src/directory.ts words them
 * for the listed one.
 *
 * They call the same backend routes Studio's Team page uses (/ext/org/*). The
 * backend decides who may do this: it takes the organisation from the signed-in
 * user, never from input, and refuses anyone who is not an admin of it. Nothing
 * here checks roles by itself.
 */

type Ctx = { jwt: string; apiBase: string };

const STUDIO_TEAM = "Studio (studio.thepeakai.com) > Team";

/** Our wording for the backend's stable error codes. Anything else is mapped as usual. */
const ORG_ERRORS: Record<string, string> = {
  NOT_ADMIN: "Only an admin of your PeakAI organisation can do this. Ask your organisation admin.",
  NO_ORG: "Your PeakAI account isn't part of an organisation, so there is no team to show or add to.",
  ORG_NOT_FOUND: "PeakAI could not find your organisation. Email studio@thepeakai.com.",
  EMAIL_REQUIRED: "Enter the teammate's email address.",
  INVALID_EMAIL: "Enter one valid email address.",
  SELF_INVITE: "That is your own email address. You are already in the organisation.",
  INVITE_PENDING: "This person already has a pending invite. No new invite was sent.",
  ALREADY_MEMBER: "This person is already in your organisation. No invite was sent.",
  INVITE_LIMIT: "Your organisation has reached today's invite limit. Try again tomorrow.",
};

async function orgError(res: Response): Promise<BackendError> {
  const text = await res.text();
  let body: { code?: unknown; error?: unknown } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: mapped below
  }
  let code = typeof body?.code === "string" ? body.code : "";
  if (!code) {
    // The members route sends its refusals as text, with no code.
    const said = String(body?.error ?? "");
    if (/not part of an organisation/i.test(said)) code = "NO_ORG";
    else if (/admin role required/i.test(said)) code = "NOT_ADMIN";
  }
  const known = Object.hasOwn(ORG_ERRORS, code) ? ORG_ERRORS[code] : undefined;
  if (known) return new BackendError(known, code);
  // A 4xx is a clear refusal, so it carries a code too. A 5xx has none: the
  // backend may have done part of the work.
  return new BackendError(mapBackendError(res.status, text), res.status < 500 ? `HTTP_${res.status}` : undefined);
}

async function orgCall<T>({ jwt, apiBase }: Ctx, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${apiBase}/ext/org/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw await orgError(res);
  return (await res.json()) as T;
}

/**
 * /ext/org is shared with Studio, so the backend's plan check for this
 * connector (on /mcp) doesn't cover it. Reading the balance first runs that
 * check: accounts without MCP get its refusal here, before any team call.
 */
async function requireMcpPlan({ jwt, apiBase }: Ctx): Promise<void> {
  await getCredits(apiBase, jwt);
}

interface Metric {
  total: number;
  unique: number;
  duplicates: number;
  credits: number;
}
interface UsageReport {
  org_name: string | null;
  totals: Metric;
  by_type: Record<string, Metric>;
  members: Array<Metric & { user_id: string; email: string | null; role: string | null; by_type: Record<string, Metric> }>;
}
interface Roster {
  organisation: { org_name: string | null; org_credits: number | null; allocation_enabled: boolean };
  members: Array<{
    member_email: string | null;
    role: string | null;
    invite_status: "accepted" | "pending" | "rejected";
    user_id: string | null;
    created_at: string;
    monthly_credit_limit: number | null;
    monthly_credit_used: number;
    monthly_credit_remaining: number | null;
  }>;
}

// The backend also counts searches and exports as rows. They are shown under
// by_type, and only these types are added up as "lookups".
const LOOKUP_TYPES = new Set(["phone_no", "email", "work_email", "enrich", "din_phone", "din_email", "reverse_lookup"]);

function usageOf(m: { credits: number; by_type: Record<string, Metric> }) {
  let lookups = 0;
  const by_type: Record<string, { count: number; credits: number }> = {};
  for (const [type, v] of Object.entries(m.by_type)) {
    if (LOOKUP_TYPES.has(type)) lookups += v.total;
    by_type[type] = { count: v.total, credits: v.credits };
  }
  return { credits_used: m.credits, lookups, by_type };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A YYYY-MM-DD day as the moment it starts in India, where PeakAI's day boundaries are. */
function dayStart(raw: unknown, name: string): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const v = String(raw).trim();
  const utc = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
  // The round trip refuses days that don't exist, like 2026-02-30.
  if (Number.isNaN(utc) || new Date(utc).toISOString().slice(0, 10) !== v) {
    throw new Error(`${name} must be a date like 2026-12-01.`);
  }
  return Date.parse(`${v}T00:00:00+05:30`);
}

/**
 * The period to ask for. Both days are included. The backend stops just before
 * `to`, so it gets the start of the next day. No dates: the last 30 days.
 */
function period(args: Record<string, unknown>): { from: number; to: number } {
  const first = dayStart(args.from, "from");
  const last = dayStart(args.to, "to");
  const to = last === undefined ? Date.now() : last + DAY_MS;
  const from = first ?? to - 30 * DAY_MS;
  if (from >= to) throw new Error("from must be on or before to, and not in the future.");
  return { from, to };
}

/** A moment as India time, e.g. "2026-12-01 00:00 IST". */
function ist(ms: number): string {
  return `${new Date(ms + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ")} IST`;
}

// One plain address. Stricter than the backend, which would accept "a@x.com,b@x.com".
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]{2,}$/;

/** What a new teammate can spend. The backend starts every new member with no allowance. */
function creditsLine(allocationEnabled: boolean): string {
  return allocationEnabled
    ? `Your organisation gives each member a monthly credit limit, so they can't use credits until an admin sets one in ${STUDIO_TEAM}, after they accept.`
    : "Once they accept, they can spend from your organisation's shared credits.";
}

export const TEAM_TOOLS: ToolDef[] = [
  {
    name: "team_usage",
    title: "Team usage by teammate",
    description:
      "Show how many credits and lookups each teammate in the user's PeakAI organisation used, split by type, with monthly credit limits, credits left and pending invites. " +
      "Only organisation admins can see this. Covers the last 30 days unless dates are given; days are counted in India time.",
    free: true,
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "First day, YYYY-MM-DD. Default: 30 days before the end." },
        to: { type: "string", description: "Last day, YYYY-MM-DD, included. Default: now." },
      },
      required: [],
    },
    async run(args, ctx) {
      const { from, to } = period(args);
      await requireMcpPlan(ctx);
      const query = new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });
      const usage = await orgCall<UsageReport>(ctx, `usage?${query}`);
      // The usage report lists only people who used something. The member list
      // adds everyone else, limits and pending invites. Usage still answers
      // if that second call fails.
      const roster = await orgCall<Roster>(ctx, "members").catch(() => null);

      const used = new Map(usage.members.map((m) => [m.user_id, m]));
      const teammates: Array<Record<string, unknown> & { credits_used: number }> = [];
      for (const r of roster?.members ?? []) {
        if (r.invite_status !== "accepted") continue;
        const u = r.user_id ? used.get(r.user_id) : undefined;
        if (r.user_id) used.delete(r.user_id);
        teammates.push({
          email: r.member_email ?? u?.email ?? null,
          role: r.role ?? u?.role ?? null,
          ...usageOf(u ?? { credits: 0, by_type: {} }),
          ...(roster!.organisation.allocation_enabled
            ? {
                monthly_credit_limit: r.monthly_credit_limit ?? "no limit",
                monthly_credits_used: r.monthly_credit_used,
                ...(r.monthly_credit_remaining === null ? {} : { monthly_credits_left: r.monthly_credit_remaining }),
              }
            : {}),
        });
      }
      // People with usage who are not on the member list any more.
      for (const u of used.values()) {
        teammates.push({
          email: u.email,
          role: u.role,
          ...usageOf(u),
          ...(roster ? { status: "no longer in the organisation" } : {}),
        });
      }
      teammates.sort((a, b) => b.credits_used - a.credits_used);

      return {
        organisation: usage.org_name,
        period: { from: ist(from), to: ist(to - 1) },
        totals: usageOf({ credits: usage.totals.credits, by_type: usage.by_type }),
        teammates,
        ...(roster
          ? {
              organisation_credits_left: roster.organisation.org_credits,
              pending_invites: roster.members
                .filter((r) => r.invite_status === "pending")
                .map((r) => ({ email: r.member_email, role: r.role, invited_at: r.created_at })),
            }
          : { warning: "The member list could not be loaded, so teammates with no usage, limits and pending invites are missing." }),
      };
    },
  },
  {
    name: "invite_teammate",
    title: "Invite a teammate",
    description:
      "Invite one person to the user's PeakAI organisation as a member. Only organisation admins can do this. " +
      "This changes the organisation: PeakAI emails the person an invite, and once they accept they join and share the organisation's credits. " +
      "Two steps: without `confirm` nothing is sent and it returns what would happen. Show that to the user, and call again with confirm: true only after they say yes to this exact email address. Ask again for every person. " +
      `Making someone an admin, setting their credit limit and cancelling an invite are done in ${STUDIO_TEAM}.`,
    free: true,
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "The teammate's email address, as given by the user. One per call." },
        confirm: {
          type: "boolean",
          description: "true only after the user has seen the preview and said yes to inviting this address. Leave out to get the preview.",
        },
      },
      required: ["email"],
    },
    async run(args, ctx) {
      const email = String(args.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw new Error(ORG_ERRORS.INVALID_EMAIL);
      await requireMcpPlan(ctx);

      // Also the admin check for the preview: the backend refuses anyone else.
      const { organisation, members } = await orgCall<Roster>(ctx, "members");
      const existing = members.filter((m) => (m.member_email ?? "").toLowerCase() === email);
      if (existing.some((m) => m.invite_status === "accepted")) {
        throw new BackendError(ORG_ERRORS.ALREADY_MEMBER!, "ALREADY_MEMBER");
      }
      if (existing.some((m) => m.invite_status === "pending")) {
        throw new BackendError(ORG_ERRORS.INVITE_PENDING!, "INVITE_PENDING");
      }
      const org = organisation.org_name ?? "your organisation";
      const credits = creditsLine(organisation.allocation_enabled);

      // Only a real `true` sends. A string or a number doesn't.
      if (args.confirm !== true) {
        return {
          status: "not_sent",
          email,
          organisation: org,
          role: "member",
          message: `Nothing sent yet. This will email ${email} an invite to join ${org} on PeakAI as a member. ${credits} Inviting uses no credits.`,
          next: "Ask the user to confirm this address, then call again with confirm: true.",
        };
      }

      let sent: { email_sent?: boolean };
      try {
        sent = await orgCall(ctx, "invite", { email, role: "member" });
      } catch (e) {
        // A clear refusal from the backend means nothing was sent. Anything
        // else (timeout, server error) may have gone through.
        if (e instanceof BackendError && e.code) throw e;
        throw new Error(
          `PeakAI did not confirm the invite to ${email}, so it may or may not have been created. Check the pending invites before trying again.`,
        );
      }
      return {
        status: "invited",
        email,
        organisation: org,
        role: "member",
        message:
          `${email} is invited to ${org}. ` +
          (sent.email_sent
            ? "PeakAI is emailing them the invite. If it doesn't arrive, they can sign in at studio.thepeakai.com with this address and accept there."
            : "No email was sent, so ask them to sign in at studio.thepeakai.com with this address and accept there.") +
          ` ${credits}`,
      };
    },
  },
];
