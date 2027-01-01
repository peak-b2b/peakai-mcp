import type { Guard } from "./people-guard";
import { TableError } from "./people-guard";
import type { ToolContext, ToolDef } from "./tools";
import { PEOPLE_TABLE_HTML } from "./people-table-view";
import { checkLeadId, checkSearchId, isUuid } from "./validate";

/**
 * The people table: lead_search's answer, drawn as a table in the chat (an MCP
 * App), on both hosts.
 *
 * How it works: lead_search points at a ui:// page through
 * `_meta.ui.resourceUri`. A chat app that can draw it reads the page with
 * resources/read and hands it the same answer everyone gets. The page then
 * calls the three tools below through the chat app. They all go through
 * people-guard.ts, which is where "charged once" is kept.
 */

/** Chat apps may keep the page by its address, so change the address when the page changes. */
export const PEOPLE_TABLE_URI = "ui://peakai/people-table-4.html";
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

/** Extra fields on a tool that draws a screen. */
export interface UiFields {
  /** resourceUri: the page to draw. visibility ["app"]: only the page's buttons call it, the AI doesn't see it. */
  ui: { resourceUri: string; visibility?: Array<"model" | "app"> };
}

const BUTTON: UiFields["ui"] = { resourceUri: PEOPLE_TABLE_URI, visibility: ["app"] };

function guardOf(ctx: ToolContext): Guard {
  if (!ctx.guard) throw new TableError("unavailable", "The table's buttons aren't available right now. No credits were used.");
  return ctx.guard;
}

function price(raw: unknown): number {
  if (typeof raw !== "number" || !(raw >= 0)) throw new TableError("bad_input", "The price on the button is missing. No credits were used.");
  return raw;
}

const SEARCH_ID = { type: "string", description: "The search_id of the table." };

export const PEOPLE_TABLE_TOOLS: Array<ToolDef & UiFields> = [
  {
    name: "people_table_state",
    title: "What the people table shows",
    description:
      "Used by the people table itself when it opens: the people on it, the contacts already paid for, prices and balance. In a chat, use recent_searches or get_balance instead.",
    free: true,
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        search_id: SEARCH_ID,
        lead_ids: { type: "array", items: { type: "string" }, description: "The ids of the people in the search answer." },
      },
      required: ["search_id", "lead_ids"],
    },
    ui: BUTTON,
    async run(args, ctx) {
      const search_id = checkSearchId(args.search_id);
      const lead_ids = (Array.isArray(args.lead_ids) ? args.lead_ids : []).filter((x): x is string => typeof x === "string" && isUuid(x)).slice(0, 100);
      if (!lead_ids.length) throw new TableError("bad_input", "Lead ids are missing. No credits were used.");
      return await guardOf(ctx).call("state", { search_id, lead_ids });
    },
  },
  {
    name: "people_table_contact",
    title: "Get one contact on the people table",
    description:
      "The button for one work email or phone number on the people table. Charged at your account's price when found, once per person; nothing found costs 0. In a chat, use lead_enrich instead.",
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        search_id: SEARCH_ID,
        lead_id: { type: "string", description: "The id of the person." },
        type: { type: "string", enum: ["work_email", "phone_no"], description: "What to get." },
        price_shown: { type: "number", description: "The price on the button. If the real price is different, nothing is charged." },
      },
      required: ["search_id", "lead_id", "type", "price_shown"],
    },
    ui: BUTTON,
    async run(args, ctx) {
      const type = args.type;
      if (type !== "work_email" && type !== "phone_no") throw new TableError("bad_input", "type must be work_email or phone_no. No credits were used.");
      return await guardOf(ctx).call("contact", {
        search_id: checkSearchId(args.search_id),
        lead_id: checkLeadId(args.lead_id),
        type,
        price_shown: price(args.price_shown),
      });
    },
  },
  {
    name: "people_table_next",
    title: "More people on the people table",
    description:
      "The Next button on the people table. Costs 0.5 credits per person returned, rounded up, and people already on the table are never charged again. In a chat, use lead_search with the same search_id and the next page instead.",
    free: false,
    readOnlyHint: true,
    destructiveHint: false,
    inputSchema: {
      type: "object",
      properties: {
        search_id: SEARCH_ID,
        last_lead_id: { type: "string", description: "The id of the last person on the table." },
        price_shown: { type: "number", description: "The price on the button. If the real price is different, nothing is charged." },
      },
      required: ["search_id", "last_lead_id", "price_shown"],
    },
    ui: BUTTON,
    async run(args, ctx) {
      return await guardOf(ctx).call("next", {
        search_id: checkSearchId(args.search_id),
        last_lead_id: checkLeadId(args.last_lead_id),
        price_shown: price(args.price_shown),
      });
    },
  },
];

/**
 * The same three tools in the directory version, in its style: a description
 * says what the tool does and what it costs, and never points to another tool.
 * Those that spend credits or save people to the history are not marked read-only.
 */
const DIRECTORY_TEXT: Record<string, { description: string; readOnly: boolean }> = {
  people_table_state: {
    description:
      "Loads the people table when it opens: the people on it, the contacts already paid for, the prices and the balance. Used by the table itself. Free, uses no credits.",
    readOnly: true,
  },
  people_table_contact: {
    description:
      "The button for one person's work email or mobile number on the people table, used when the user presses it. " +
      "Uses credits: charged at the price on the button when found; nothing found costs 0, and the same contact is not charged twice.",
    readOnly: false,
  },
  people_table_next: {
    description:
      "The Next button on the people table, used when the user presses it. Adds more people from the same search and saves them to the user's history. " +
      "Uses credits: 0.5 credits per person added, rounded up, at most the price on the button.",
    readOnly: false,
  },
};

export const DIRECTORY_TABLE_TOOLS: Array<ToolDef & UiFields> = PEOPLE_TABLE_TOOLS.map((t) => {
  const { description, readOnly } = DIRECTORY_TEXT[t.name]!;
  return { ...t, description, readOnlyHint: readOnly };
});
