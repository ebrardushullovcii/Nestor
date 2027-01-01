import { z } from "zod";
import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";
import { plural } from "../job-and-tool-display";
import { Id } from "./workspace-planning-tools";

/** Where a page sits in a stored list, stated plainly when it is empty. */
function pagePosition(cursor: number, count: number, total: number): string {
  if (total === 0) return "it has no items";
  if (count === 0)
    return `no items from position ${cursor + 1}; it has ${plural(total, "item")}, positions 1–${total}`;
  return `items ${cursor + 1}–${cursor + count} of ${total}`;
}

export const readResultTool = defineTool({
  name: "read_result",
  group: "workspace",
  description:
    "Page through a stable job list by resultSetId or a stored tool output by handle.",
  parameters: json.object({
    resultSetId: json.string(),
    handle: json.string(),
    cursor: json.number("Position to start from; 0 is the first item."),
    limit: json.number("At most 50."),
  }),
  input: z.object({
    resultSetId: Id.optional(),
    handle: Id.optional(),
    cursor: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(50).default(15),
  }),
  label: () => "Reading more results",
  effect: "read",
  async execute(input, { ports, session }) {
    if (input.handle) {
      const page = session.handles.read(
        input.handle,
        input.cursor,
        input.limit,
      );
      if (!page) {
        throw new AssistantToolError(
          "not_found",
          "That stored result has expired. Run the tool again.",
        );
      }
      return {
        summary: `${page.summary} (${pagePosition(input.cursor, page.items.length, page.total)}).`,
        data: { items: page.items, next: page.next },
      };
    }
    if (!input.resultSetId) {
      throw new AssistantToolError(
        "invalid_input",
        "Give a resultSetId or a handle.",
      );
    }
    const resultSet = await session.getResultSet(input.resultSetId);
    if (!resultSet) {
      const known = (await session.listResultSets())
        .slice(-8)
        .reverse()
        .map((set) => `${set.id} (${set.label}, ${set.itemIds.length})`);
      throw new AssistantToolError(
        "not_found",
        `No result set ${input.resultSetId} in this conversation. ${
          known.length
            ? `Result sets here, newest first: ${known.join("; ")}.`
            : "This conversation has no result sets yet."
        }`,
      );
    }
    const ids = resultSet.itemIds.slice(
      input.cursor,
      input.cursor + input.limit,
    );
    const items = await Promise.all(
      ids.map(async (id, offset) => {
        const position = input.cursor + offset + 1;
        if (!/^\d+$/u.test(id)) return { position, id, missing: true };
        const value =
          resultSet.kind === "applications"
            ? await ports.readCommand("get_application", { jobId: Number(id) })
            : await ports.readCommand("get_job", { id: Number(id) });
        return value ? { position, ...value } : { position, id, missing: true };
      }),
    );
    const next = input.cursor + ids.length;
    return {
      summary: `${resultSet.label}: ${pagePosition(input.cursor, ids.length, resultSet.itemIds.length)}.`,
      data: {
        items,
        next: next < resultSet.itemIds.length ? next : null,
        coverage: resultSet.coverage,
      },
    };
  },
});

export const searchConversationTool = defineTool({
  name: "search_conversation",
  group: "workspace",
  description:
    "Finds earlier messages in this conversation by words, including parts no longer in view. Use it before asking the person to repeat something.",
  parameters: json.object({ query: json.string() }, ["query"]),
  input: z.object({ query: z.string().trim().min(1).max(200) }),
  label: () => "Looking back through this conversation",
  effect: "read",
  async execute(input, { session }) {
    const results = await session.searchConversation(input.query, 12);
    return {
      summary:
        results.length === 0
          ? "No earlier message matches."
          : `${plural(results.length, "earlier message")} match.`,
      data: results,
    };
  },
});
