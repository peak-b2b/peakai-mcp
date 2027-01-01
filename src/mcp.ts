import { TOOLS, type ToolContext, type ToolDef } from "./tools";
import { DIRECTORY_INSTRUCTIONS, DIRECTORY_TOOLS } from "./directory";
import { DIRECTORY_TABLE_TOOLS, PEOPLE_TABLE_TOOLS, PEOPLE_TABLE_URI, UI_RESOURCES, type UiFields } from "./people-table";
import { TableError } from "./people-guard";
import { COMMIT, VERSION } from "./version";

/**
 * full: all 18 tools (custom connector). directory: the listed version, 14 tools.
 * Both have the people table, with three more tools that only its buttons use.
 */
export type Profile = "full" | "directory";

type AnyTool = ToolDef & Partial<UiFields>;
/** These also draw the table. Their answers stay the same text as before. */
const DRAWN = new Set(["lead_search", "bulk_lookup", "export_leads"]);
function withTable(tools: ToolDef[], buttons: AnyTool[], instructions: () => string) {
  const all: AnyTool[] = [
    ...tools.map((t) => (DRAWN.has(t.name) ? { ...t, ui: { resourceUri: PEOPLE_TABLE_URI } } : t)),
    ...buttons,
  ];
  return { tools: all, byName: new Map(all.map((t) => [t.name, t])), instructions };
}
const PROFILES: Record<Profile, { tools: AnyTool[]; byName: Map<string, AnyTool>; instructions: () => string }> = {
  full: withTable(TOOLS, PEOPLE_TABLE_TOOLS, () => SERVER_INSTRUCTIONS),
  directory: withTable(DIRECTORY_TOOLS, DIRECTORY_TABLE_TOOLS, () => DIRECTORY_INSTRUCTIONS),
};

// Server-level guidance surfaced to the connecting agent on `initialize`.
// This is the single highest-leverage place to shape how the model uses the
// toolset — keep it tight, imperative, and free of vendor names.
const SERVER_INSTRUCTIONS = [
  "PeakAI is a B2B lead-generation and contact-enrichment API. It finds people and companies, then reveals contact details (phone, personal email, work email) for the people the user picks.",
  "",
  "HOW BILLING WORKS ON THIS CONNECTOR:",
  "- Free tools: get_balance, search_filters, recent_searches, company_search, team_usage, invite_teammate. They never use credits.",
  "- lead_search is paid discovery: it returns people (name, title, company, location) and charges ceil(rows returned × 0.5) credits. Default size 10 = 5 credits; at most 25 rows per call. It does NOT include phone or email.",
  "- Contacts (phone/email) are a separate paid step, charged per contact found: lead_enrich for one lead, export_leads for many. Lookups that find nothing cost 0.",
  "- Contact prices are set per account. get_balance returns them under `pricing`. State the cost before any large search or bulk reveal.",
  "",
  "HOW TO GET GOOD RESULTS:",
  "- Searches match exact filter values. A guessed industry, seniority, function or headcount value matches nothing, so resolve values with search_filters first.",
  "- Each lead_search is charged, so settle who the user wants (role, location, company type, how many) before running it. Ask when the request is vague.",
  "- Combining filters gives a smaller, more exact list, and a smaller list costs less.",
  "- recent_searches holds the user's past searches; reuse one to continue earlier work.",
  "- lookalike_search finds people similar to one profile the user points to.",
  "- Show the user the filters used and the credits spent.",
  "",
  "PEOPLE TABLE:",
  "- Some apps draw lead_search results as a table, with a Reveal button for each work email and phone number, and ticks to get several at once. The user presses those themselves. Don't reveal contacts for them unless they ask.",
  "- Those apps also draw bulk_lookup and export_leads results in that table, so there is no need to write the whole list out again.",
  "",
  "TEAM (organisation admins only):",
  "- team_usage shows credits and lookups per teammate.",
  "- invite_teammate adds a person to the organisation and emails them. Show the user the preview and get a yes for that exact address before confirming, every time.",
  "",
  "SAFETY:",
  "- Reveal contacts only for the specific leads the user wants, not the whole search.",
  "- Profile tools take a real LinkedIn profile URL; lead tools take ids from search results, never URLs.",
].join("\n");

interface JsonRpcReq {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: any;
}

function ok(id: any, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}
function err(id: any, code: number, message: string) {
  return { jsonrpc: "2.0" as const, id, error: { code, message } };
}

export async function handleMcp(
  req: JsonRpcReq,
  ctx: ToolContext,
  profile: Profile = "full",
): Promise<unknown> {
  const { tools, byName: toolsByName, instructions } = PROFILES[profile];
  if (!req || typeof req !== "object" || Array.isArray(req) || typeof req.method !== "string") {
    return err((req as any)?.id ?? null, -32600, "Invalid request: send one JSON-RPC 2.0 object with a method.");
  }
  const { id, method, params } = req;

  switch (method) {
    case "initialize":
      return ok(id, {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "peakai-mcp", version: `${VERSION}+${COMMIT}` },
        instructions: instructions(),
      });

    case "notifications/initialized":
      return null;

    case "tools/list":
      return ok(id, {
        tools: tools.map((t) => ({
          name: t.name,
          title: t.title,
          // Every description opens by saying whether the tool is free or uses credits.
          // Full list: every description opens with free or credits. Directory
          // descriptions already say it in their own words.
          description:
            profile !== "full" ? t.description : (t.free ? "Free: uses no credits. " : "Uses credits. ") + t.description,
          inputSchema: t.inputSchema,
          annotations: {
            title: t.title,
            readOnlyHint: t.readOnlyHint,
            // Sent on every tool so the directory sees both labels. Read-only
            // tools never change anything, so they are never destructive.
            destructiveHint: t.destructiveHint ?? false,
            // Free tools give the same answer for the same call. Paid tools can
            // spend credits on each call, so they are not idempotent.
            idempotentHint: t.idempotentHint ?? t.free,
            // Every tool reaches outside data (people, companies, contacts).
            openWorldHint: true,
          },
          // The page that draws this tool's result. The flat key is the older spelling.
          ...(t.ui ? { _meta: { ui: t.ui, "ui/resourceUri": t.ui.resourceUri } } : {}),
        })),
      });

    case "resources/list":
      return ok(id, { resources: UI_RESOURCES.map(({ text: _text, ...r }) => r) });

    case "resources/read": {
      // A chat app can keep an older tool list for hours, with the page's older
      // address in it. That address gets today's page, never an empty box.
      const old = /^ui:\/\/peakai\/people-table-\d+\.html$/.test(String(params?.uri));
      const r = UI_RESOURCES.find((x) => x.uri === params?.uri) ?? (old ? UI_RESOURCES[0] : undefined);
      if (!r) return err(id, -32002, `Resource not found: ${params?.uri}`);
      return ok(id, { contents: [{ uri: params.uri, mimeType: r.mimeType, text: r.text, _meta: r._meta }] });
    }

    case "tools/call": {
      const name = params?.name as string;
      const args = (params?.arguments ?? {}) as Record<string, unknown>;
      const tool = toolsByName.get(name);
      if (!tool) return err(id, -32601, `Unknown tool: ${name}`);
      try {
        const data = await tool.run(args, ctx);
        return ok(id, {
          // The full answer as text, for apps that can't draw a screen.
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          // Only for the table's own buttons. lead_search answers as it always did.
          ...(tool.ui?.visibility ? { structuredContent: data } : {}),
        });
      } catch (e: any) {
        return ok(id, {
          content: [{ type: "text", text: `Error: ${e?.message ?? String(e)}` }],
          isError: true,
          ...(e instanceof TableError ? { structuredContent: e.structured } : {}),
        });
      }
    }

    case "ping":
      return ok(id, {});

    default:
      return err(id, -32601, `Method not found: ${method}`);
  }
}
