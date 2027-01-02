import { type SessionHostContext } from "./session-host-state";
import {
  type AssistantMessage,
  type AssistantResultSet,
} from "@nestor/contracts";

export const sessionResultSets = {
  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  async freezeContextLists(
    conversationId: string,
    context: AssistantMessage["context"],
  ): Promise<string[]> {
    if (!context) return [];
    const make = async (
      kind: AssistantResultSet["kind"],
      source: AssistantResultSet["source"],
      label: string,
      {
        itemIds,
        coverage = null,
      }: { itemIds: readonly string[]; coverage?: string | null },
    ) => {
      const unique = [...new Set(itemIds)];
      if (unique.length === 0) return null;
      const resultSet: AssistantResultSet = {
        id: this.createId("result_set"),
        conversationId,
        kind,
        label,
        itemIds: unique.slice(0, 3000),
        source,
        coverage,
        pageItems: [],
        pageUrl: null,
        createdAt: this.now(),
      };
      await this.repository.upsertResultSet(resultSet);
      return resultSet.id;
    };
    const pending: Promise<string | null>[] = [];
    const list = context.list;
    // Needs you rows are read by id from the message's own screen facts.
    if (
      list &&
      list.listKind !== "needs_you" &&
      list.listKind !== "saved_answers"
    ) {
      const kind =
        list.listKind === "applications"
          ? "applications"
          : list.listKind === "companies"
            ? "companies"
            : "jobs";
      pending.push(
        make(kind, "screen_selection", "Selected on screen", {
          itemIds: list.selectedIds,
          coverage: list.filterSummary,
        }),
        make(kind, "screen_displayed", "Shown on screen", {
          itemIds: list.displayedIds,
          coverage: list.filterSummary,
        }),
        make(kind, "screen_filter", "All in the current filter", {
          itemIds: list.filteredIds,
          coverage: list.filterSummary,
        }),
      );
    }
    // Freeze the focused record and explicit @mentions so follow-ups after
    // navigation or restart keep exact identity without confusing them with
    // ticked screen_selection rows.
    const focused =
      context.focus &&
      (context.focus.kind === "job" || context.focus.kind === "application")
        ? {
            kind:
              context.focus.kind === "application"
                ? ("applications" as const)
                : ("jobs" as const),
            id: context.focus.id,
          }
        : context.editor?.editor === "resume"
          ? { kind: "jobs" as const, id: context.editor.jobId }
          : null;
    if (
      focused &&
      !(
        list &&
        list.selectedIds.length === 1 &&
        list.selectedIds[0] === focused.id
      )
    ) {
      pending.push(
        make(focused.kind, "tool_query", "Focused on screen", {
          itemIds: [focused.id],
        }),
      );
    }
    const mentionedJobs = context.mentions
      .filter((entry) => entry.kind === "job")
      .map((entry) => entry.id);
    if (mentionedJobs.length > 0) {
      pending.push(
        make("jobs", "tool_query", "Mentioned in message", {
          itemIds: mentionedJobs,
        }),
      );
    }
    const mentionedApps = context.mentions
      .filter((entry) => entry.kind === "application")
      .map((entry) => entry.id);
    if (mentionedApps.length > 0) {
      pending.push(
        make("applications", "tool_query", "Mentioned in message", {
          itemIds: mentionedApps,
        }),
      );
    }
    const ids = await Promise.all(pending);
    return ids.filter((id): id is string => id !== null);
  },

  /**
   * The lists this conversation showed, in their fixed order, so "the second
   * one" keeps pointing at the same record after older messages are
   * summarized (plan: Long thread), plus recent reversible change receipts so
   * "undo that" survives navigation, compaction and restart.
   */
  async describeOrderedLists(conversationId: string): Promise<string | null> {
    const rawSets = (await this.repository.listResultSets(conversationId))
      .filter(
        (entry) =>
          entry.source === "tool_query" ||
          entry.source === "page_collection" ||
          entry.source === "screen_selection",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const seenKeys = new Set<string>();
    const sets: AssistantResultSet[] = [];
    for (const set of rawSets) {
      const key = `${set.kind}|${set.label}|${set.itemIds.join(",")}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      sets.push(set);
      if (sets.length >= 6) break;
    }
    const receipts = (await this.repository.listChangeReceipts(conversationId))
      .filter(
        (receipt) =>
          receipt.status === "applied" || receipt.status === "partially_undone",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 4);
    if (sets.length === 0 && receipts.length === 0) return null;
    const titles = new Map<string, string>();
    await Promise.all(
      sets.flatMap((set) =>
        set.itemIds.slice(0, 12).map(async (id) => {
          if (!/^\d+$/u.test(id)) return;
          const key = `${set.kind}:${id}`;
          try {
            const value =
              set.kind === "applications"
                ? await this.ports.readCommand("get_application", {
                    jobId: Number(id),
                  })
                : await this.ports.readCommand("get_job", { id: Number(id) });
            if (value) {
              const job = "job" in value ? value.job : value;
              titles.set(key, `${job.title} at ${job.company}`);
            }
          } catch {
            /* A removed row keeps its frozen position. */
          }
        }),
      ),
    );
    const lines: string[] = [];
    if (sets.length > 0) {
      lines.push(
        "Lists shown earlier, newest first. Their order is fixed: position n always means the same record.",
      );
      for (const set of sets) {
        lines.push(`${set.label} (result set ${set.id}, ${set.createdAt}):`);
        set.itemIds.slice(0, 12).forEach((id, index) => {
          const title = titles.get(`${set.kind}:${id}`);
          lines.push(`  ${index + 1}. ${title ? `${title} ` : ""}[${id}]`);
        });
        if (set.itemIds.length > 12) {
          lines.push(`  … ${set.itemIds.length - 12} more (read_result).`);
        }
      }
    }
    if (receipts.length > 0) {
      lines.push(
        "Recent reversible changes (undo_change by receiptId, newest first):",
      );
      for (const receipt of receipts) {
        lines.push(`- ${receipt.id}: ${receipt.summary} (${receipt.status})`);
      }
    }
    return lines.join("\n").slice(0, 8_000);
  },

  async recentReversibleReceipts(
    conversationId: string,
  ): Promise<{ id: string; summary: string; status: string }[]> {
    return (await this.repository.listChangeReceipts(conversationId))
      .filter(
        (receipt) =>
          receipt.status === "applied" || receipt.status === "partially_undone",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 4)
      .map((receipt) => ({
        id: receipt.id,
        summary: receipt.summary,
        status: receipt.status,
      }));
  },

  async resultSetsFor(
    message: AssistantMessage,
  ): Promise<AssistantResultSet[]> {
    const sets: AssistantResultSet[] = [];
    for (const id of message.contextResultSetIds) {
      const resultSet = await this.repository.getResultSet(id);
      if (resultSet) sets.push(resultSet);
    }
    return sets;
  },
} satisfies ThisType<
  Pick<SessionHostContext, "createId" | "now" | "ports" | "repository">
>;
