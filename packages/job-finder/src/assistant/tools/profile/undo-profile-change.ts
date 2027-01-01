import { ProfileToolId } from "./profile-operation-schema";
import { guardResumeEditor } from "../../actions/resume-command-receipts";
import { type AssistantChangeReceipt } from "@nestor/contracts";
import { z } from "zod";
import {
  AssistantToolError,
  defineTool,
  json,
  type AssistantToolContext,
} from "../../turns/tool-kit";

export const undoChangeTool = defineTool({
  name: "undo_change",
  group: "profile",
  description:
    "Undoes one earlier assistant change (profile, preferences, job sites, job moves, settings, tracker, resume or saved answers) directly without loading other tools. Pass receiptId, or omit receiptId to undo the latest undoable change in this conversation. Later edits are kept; fields changed again since are named and left alone.",
  parameters: json.object({
    receiptId: json.string(
      "Receipt id from context or an earlier change; omit to undo the latest reversible change in this conversation.",
    ),
  }),
  input: z.object({ receiptId: ProfileToolId.optional() }),
  label: () => "Undoing a change",
  effect: "local_write",
  async execute(input, context) {
    const reversibleReceipts = async () =>
      (await context.session.listReceipts())
        .filter(
          (entry) =>
            entry.status === "applied" || entry.status === "partially_undone",
        )
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const receipt = input.receiptId
      ? await context.session.getReceipt(input.receiptId)
      : ((await reversibleReceipts())[0] ?? null);
    if (!receipt) {
      if (!input.receiptId) {
        throw new AssistantToolError(
          "not_found",
          "There is no earlier undoable change in this conversation.",
        );
      }
      const recentReceipts = (await reversibleReceipts())
        .slice(0, 8)
        .map((entry) => ({
          receiptId: entry.id,
          summary: entry.summary,
          status: entry.status,
          createdAt: entry.createdAt,
        }));
      throw new AssistantToolError(
        "not_found",
        recentReceipts.length > 0
          ? "No change with that receipt id in this conversation. Choose one of recentReceipts."
          : "No change with that receipt id in this conversation.",
        recentReceipts.length > 0 ? { recentReceipts } : undefined,
      );
    }
    context.session.assertCurrent();
    const outcome = await undoReceipt(context, receipt.id);
    return {
      canFinish: outcome.receipt.status === "undone",
      summary: outcome.message,
      data: { receiptId: receipt.id, status: outcome.receipt.status },
    };
  },
});

/**
 * Undo of one receipt, shared by the tool and the Undo button. Profile,
 * preference and settings entries are routed to their own stores.
 */
export async function undoReceipt(
  context: Pick<AssistantToolContext, "service" | "session" | "ports">,
  receiptId: string,
): Promise<{
  receipt: AssistantChangeReceipt;
  message: string;
}> {
  const { session } = context;
  const receipt = await session.getReceipt(receiptId);
  if (!receipt)
    throw new AssistantToolError("not_found", "That change is gone.");
  if (receipt.status === "undone") {
    return { receipt, message: "That change was already undone." };
  }
  // Old triage receipts belong to the retired job tools; job moves made
  // through the store commands carry app_command receipts.
  if (receipt.target === "job_triage") {
    return {
      receipt,
      message: "That job move can no longer be undone here.",
    };
  }
  const undone: string[] = [];
  const conflicts: string[] = [];
  if (receipt.target === "app_command") {
    const { undo, command } = receiptUndoCommand(context, receipt);
    session.assertCurrent();
    try {
      guardUndoResumeCommand(undo, session);
      const result = await command.execute(
        command.input.parse(undo.input),
        context,
      );

      const undoOutcome = applyCommandUndoCount(undo, receipt, result.data, {
        undone,
        conflicts,
      });
      // Distinguishes sites already removed individually from sites whose
      // user-owned fields were edited since adding (real conflicts).
      for (const entry of undoOutcome ?? []) {
        const siteId = Number(entry.path[1]);
        const label = entry.label ?? `Site ${siteId}`;
        const existing = await context.ports.readCommand("get_site", {
          id: siteId,
        });
        if (existing) conflicts.push(label);
        else undone.push(label);
      }
    } catch (error) {
      if (error instanceof AssistantToolError && error.kind === "conflict")
        return { receipt, message: error.message };
      if (error instanceof Error && /changed since/iu.test(error.message))
        conflicts.push(...receipt.fieldLabels);
      else throw error;
    }
  } else {
    const strip = (target: string) =>
      receipt.entries
        .filter((entry) => entry.path[0] === target)
        .map((entry) => ({ ...entry, path: entry.path.slice(1) }));
    const profileEntries = strip("profile");
    const preferenceEntries = strip("search_preferences");
    const settingsEntries = strip("settings");
    if (profileEntries.length > 0 || preferenceEntries.length > 0) {
      const result = await context.service.undoAssistantProfileChange({
        profileEntries,
        searchPreferencesEntries: preferenceEntries,
        reason: `Undid assistant change: ${receipt.summary}`,
      });
      undone.push(...result.undoneLabels);
      conflicts.push(...result.conflictLabels);
    }
    if (settingsEntries.length > 0) {
      const result = await context.service.undoAssistantSettingsChange({
        entries: settingsEntries,
      });
      undone.push(...result.undoneLabels);
      conflicts.push(...result.conflictLabels);
    }
  }
  const next = changedReceipt(receipt, session, undone, conflicts);
  await session.saveReceipt(next);
  context.ports.publishWorkspaceUpdate();
  const message = undoMessage(receipt, undone, conflicts);
  return { receipt: next, message };
}

type UndoCommand = NonNullable<AssistantChangeReceipt["undoCommand"]>;
function receiptUndoCommand(
  context: AssistantToolContext,
  receipt: AssistantChangeReceipt,
) {
  const undo = receipt.undoCommand;
  const command = context.ports.commands?.find(
    (tool) => tool.name === undo?.name,
  );
  if (!undo || !command || command.effect !== "local_write")
    throw new AssistantToolError(
      "not_found",
      "That Undo command is unavailable.",
    );

  return { undo, command };
}
function guardUndoResumeCommand(
  undo: UndoCommand,
  session: AssistantToolContext["session"],
) {
  if (undo.name === "undo_resume_change" || undo.name === "undo_resume_level")
    guardResumeEditor(Number(undo.input.jobId), { session });
}
function undoCount(data: unknown) {
  const outcome = z
    .union([z.object({ moved: z.number() }), z.object({ changed: z.number() })])
    .parse(data);
  const changed = "moved" in outcome ? outcome.moved : outcome.changed;

  return changed;
}
function insertedSiteEntries(
  undo: UndoCommand,
  receipt: AssistantChangeReceipt,
) {
  return undo.name === "undo_site_change" &&
    receipt.entries.length > 0 &&
    receipt.entries.every(
      (entry) =>
        entry.kind === "insert" &&
        entry.path[0] === "sites" &&
        Number.isInteger(Number(entry.path[1])),
    )
    ? receipt.entries
    : null;
}
function applyCommandUndoCount(
  undo: UndoCommand,
  receipt: AssistantChangeReceipt,
  data: unknown,
  { undone, conflicts }: { undone: string[]; conflicts: string[] },
) {
  if (undo.expectedCount !== undefined) {
    const changed = undoCount(data);
    const siteInsertEntries = insertedSiteEntries(undo, receipt);
    if (siteInsertEntries && changed < undo.expectedCount)
      return siteInsertEntries;
    if (changed > 0) undone.push(...receipt.fieldLabels);
    if (changed < undo.expectedCount) conflicts.push(...receipt.fieldLabels);
  } else undone.push(...receipt.fieldLabels);
  return null;
}
function changedReceipt(
  receipt: AssistantChangeReceipt,
  session: AssistantToolContext["session"],
  undone: string[],
  conflicts: string[],
) {
  const status =
    conflicts.length === 0
      ? ("undone" as const)
      : undone.length === 0
        ? receipt.status
        : ("partially_undone" as const);
  const next = {
    ...receipt,
    status,
    undoneAt: status === "applied" ? receipt.undoneAt : session.now(),
    undoConflicts: [...new Set(conflicts)].slice(0, 60),
  };

  return next;
}
function undoMessage(
  receipt: AssistantChangeReceipt,
  undone: string[],
  conflicts: string[],
) {
  const conflictText =
    conflicts.length > 0
      ? ` ${[...new Set(conflicts)].join(", ")} ${conflicts.length === 1 ? "was" : "were"} changed again since, so ${conflicts.length === 1 ? "it was" : "they were"} left as ${conflicts.length === 1 ? "it is" : "they are"}.`
      : "";
  const message =
    undone.length > 0
      ? `Undid "${receipt.summary.replace(/\.$/u, "")}".${conflictText}`
      : `Nothing was undone.${conflictText}`;

  return message;
}
