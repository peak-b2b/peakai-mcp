import { TOOLS, TOOLS_BY_NAME } from "./tools";

// Server-level guidance surfaced to the connecting agent on `initialize`.
// This is the single highest-leverage place to shape how the model uses the
// toolset — keep it tight, imperative, and free of vendor names.
const SERVER_INSTRUCTIONS = [
  "PeakAI is a B2B lead-generation and contact-enrichment API. Your job is to run a WORLD-CLASS search: produce a precise, intent-matched shortlist of people WITH their contacts.",
  "",
  "HOW BILLING WORKS ON THIS CONNECTOR (read first):",
  "- A lead search is a PAID action: it finds people AND returns their contacts in one step, charging 0.5 credit per result row. Default size is 10 rows = 5 credits. There is no separate free browse step and no daily limit.",
  "- Because every search bills, get it RIGHT before running: nail the intent and resolve exact filter values first. Preparation is free (list filter values, recall recent searches, check balance); the search itself spends.",
  "- Keep the size small by default (10). Only pull more when the user asks, and state the cost first for anything large (e.g. 50 rows ≈ 25 credits). Check balance if a search may exceed it.",
  "",
  "PRINCIPLES OF A GREAT SEARCH:",
  "- Understand intent before searching. Establish the ideal customer — who, where, what kind of company, and how many — asking a few sharp questions when the request is underspecified. Nail this before spending, since each search bills.",
  "- Never guess filter values. Resolve exact values first; an invented enum silently matches nothing and still wastes a paid search.",
  "- Favour precision over volume. Combine constraints so the list is the actual target, not everyone who loosely qualifies. A small, exactly-right list beats a large, vague one — and costs less.",
  "- Prepare, don't trial-and-error. Use the free preparation tools to get filters exact in one shot rather than re-running paid searches. When the user can point to an ideal person, seed from that profile.",
  "- Show your work. Surface the exact filters and the credits spent so the outcome is predictable and steerable.",
  "",
  "TOOLS:",
  "- recall recent searches — the user's memory. FREE. Start here to reuse proven targeting.",
  "- list filter values — exact allowed values. FREE. Consult before filtering by any category/level; never hardcode.",
  "- lead search — find people WITH contacts. PAID (0.5/row, default 10). This is the main action.",
  "- look-alike search — find people resembling a given profile (enriches the anchor, then a paid lead search).",
  "- company search — find companies; reach their people by feeding the names into lead search.",
  "- check balance — remaining credits. FREE.",
  "",
  "SAFETY:",
  "- State the credit cost of a search before running a large one; small default searches may run directly.",
  "- The profile-lookup tools take a real profile URL; lead tools take ids from search results, never URLs.",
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
  ctx: { jwt: string; apiBase: string },
): Promise<unknown> {
  const { id, method, params } = req;

  switch (method) {
    case "initialize":
      return ok(id, {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "peakai-mcp", version: "0.1.0" },
        instructions: SERVER_INSTRUCTIONS,
      });

    case "notifications/initialized":
      return null;

    case "tools/list":
      return ok(id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: t.readOnlyHint },
        })),
      });

    case "tools/call": {
      const name = params?.name as string;
      const args = (params?.arguments ?? {}) as Record<string, unknown>;
      const tool = TOOLS_BY_NAME.get(name);
      if (!tool) return err(id, -32601, `Unknown tool: ${name}`);
      try {
        const data = await tool.run(args, ctx);
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        });
      } catch (e: any) {
        return ok(id, {
          content: [{ type: "text", text: `Error: ${e?.message ?? String(e)}` }],
          isError: true,
        });
      }
    }

    case "ping":
      return ok(id, {});

    default:
      return err(id, -32601, `Method not found: ${method}`);
  }
}
