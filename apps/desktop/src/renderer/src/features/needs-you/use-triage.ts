import { useCallback, useEffect, useRef, useState } from "react";
import type {
  NeedsYouTriage,
  NeedsYouTriageCommandInput,
  NeedsYouTriageCommandName,
  NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { onApplicationChanges } from "./application-changes";
import { describeError } from "./task-pane";
import { plural } from "./triage-format";

/** Told of an Undo that changed something, or that running forms kept. */
export type UndoListener = (
  undoId: number,
  outcome?: NeedsYouTriageCommandOutput<"undo_needs_you_bulk">,
) => void;

/** How long an Undo stays offered after a workbench action. */
export const UNDO_MS = 10_000;

export const runTriage = <K extends NeedsYouTriageCommandName>(
  name: K,
  input: NeedsYouTriageCommandInput<K>,
): Promise<NeedsYouTriageCommandOutput<K>> =>
  window.nestor.needsYou.triage(name, input);

/** The workbench read, again after every store change that can touch it. */
export function useTriage(progressOnly = false) {
  const [triage, setTriage] = useState<NeedsYouTriage | null>(null);
  const [progress, setProgress] = useState<
    NeedsYouTriageCommandOutput<"answer_progress">
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [checkingProgress, setCheckingProgress] = useState(false);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    try {
      // All items already reads its own filtered list. Don't fetch a second
      // copy of all open questions just to restore the person's progress.
      const value = progressOnly
        ? null
        : await runTriage("needs_you_triage", {});
      const rows = progressOnly
        ? await runTriage("answer_progress", {})
        : (value?.answerProgress ?? []);
      if (read === latest.current) {
        setTriage(value);
        setProgress((prior) =>
          prior.length === rows.length &&
          prior.every((item, i) => {
            const row = rows[i]!;
            return (
              item.progressId === row.progressId &&
              item.startedAttempt === row.startedAttempt &&
              item.jobId === row.jobId &&
              item.company === row.company &&
              item.title === row.title
            );
          })
            ? prior
            : rows,
        );
        setError(null);
      }
    } catch (reason) {
      if (read === latest.current) setError(describeError(reason));
    } finally {
      if (read === latest.current) setCheckingProgress(false);
    }
  }, [progressOnly]);
  // The old queue no longer describes this edit. Wait for the winning
  // read even if a store notification supersedes the immediate one.
  // Undo can outlive All items and run back on the workbench.
  const currentRefresh = useRef(refresh);
  currentRefresh.current = refresh;
  const refreshAfterAnswer = useCallback(() => {
    setCheckingProgress(true);
    return currentRefresh.current();
  }, []);
  useEffect(() => {
    // A job site signed in or moved, or a job closed or was hidden.
    const unsubscribe = onApplicationChanges(refresh, () => latest.current++, [
      "saved_answers",
      "profile",
      "sites",
      "stage",
      "move",
    ]);
    void refresh();
    return () => {
      latest.current++;
      unsubscribe();
    };
  }, [refresh]);
  return {
    triage,
    setTriage,
    progress,
    error,
    refresh,
    checkingProgress,
    refreshAfterAnswer,
  };
}

/**
 * What the action's toast says; a warning when it did not do what was asked.
 * `null` shows no toast: the caller shows the receipt and its Undo in place
 * (a settled card), so the person never sees two competing Undo buttons.
 */
export type UndoableTitle =
  | string
  | { title: string; description?: string; tone?: "warning" }
  | null;

function undoMessage({
  changed,
  skipped,
  applyStartError,
  alreadyResumed,
}: NeedsYouTriageCommandOutput<"undo_needs_you_bulk">) {
  if (applyStartError)
    return `Undo recorded. Apply couldn’t start. ${applyStartError}`;
  if (alreadyResumed) {
    const count = plural(alreadyResumed, "application", "applications");
    return `${changed ? "Partially undone." : "Nothing was undone."} ${count} already resumed.`;
  }
  if (!skipped) return "Undone.";
  return changed
    ? "Partially undone. Kept later changes."
    : "Nothing was undone. This item has changed.";
}

/**
 * Undoes one workbench action and says what happened, for the toast's Undo
 * and for an Undo shown in place of a settled card.
 */
export function useRunUndo(
  refresh: () => Promise<void>,
  onUndo?: UndoListener,
  announce?: ReturnType<typeof useToast>["showToast"],
) {
  const { showToast } = useToast();
  const report = announce ?? showToast;
  return useCallback(
    (undoId: number, onUndone?: (refreshed: Promise<void>) => void) =>
      runTriage("undo_needs_you_bulk", { undoId })
        .then((result) => {
          const { changed, skipped, applyStartError } = result;
          const refreshed = refresh();
          if (changed) onUndone?.(refreshed);
          // Forms that already started keep the answer even when nothing
          // else changed; the listener shows them beside their progress.
          if (changed || result.alreadyResumed) onUndo?.(undoId, result);
          report({
            ...(!skipped && !applyStartError
              ? { id: "needs-you-undo-success" }
              : {}),
            title: undoMessage(result),
            tone: skipped || applyStartError ? "warning" : "success",
          });
          return changed > 0;
        })
        .catch((reason: unknown) => {
          showToast({ title: describeError(reason), tone: "warning" });
          return false;
        }),
    [refresh, onUndo, report, showToast],
  );
}

/**
 * Runs one workbench action and offers its Undo for ten seconds. The undo
 * restores only what no later change has touched, and says so. Resolves
 * with the action's result, or null when it failed.
 */
export function useUndoableAction(
  refresh: () => Promise<void>,
  onUndo?: UndoListener,
  announce?: ReturnType<typeof useToast>["showToast"],
) {
  const { showToast, dismissToast } = useToast();
  const report = announce ?? showToast;
  const runUndo = useRunUndo(refresh, onUndo, announce);
  return useCallback(
    async <
      T extends { undoId: number | null; applyStartError?: string | undefined },
    >(
      // Editors that report save failures inline can pass the committed result.
      action: (() => Promise<T>) | T,
      title: (result: T) => UndoableTitle,
      onUndone?: (refreshed: Promise<void>) => void,
    ): Promise<T | null> => {
      try {
        const result = typeof action === "function" ? await action() : action;
        void refresh();
        const undoId = result.undoId;
        const receipt = title(result);
        // A hidden "Undone" mustn't reappear when the next edit's Undo is clicked.
        dismissToast("needs-you-undo-success");
        const said = result.applyStartError
          ? {
              title: `Saved. Apply couldn’t start. ${result.applyStartError}`,
              tone: "warning" as const,
            }
          : receipt;
        if (said === null) return result;
        report({
          title: typeof said === "string" ? said : said.title,
          ...(receipt !== null &&
          typeof receipt !== "string" &&
          receipt.description
            ? { description: receipt.description }
            : {}),
          tone: typeof said === "string" ? "success" : (said.tone ?? "success"),
          duration: UNDO_MS,
          ...(undoId
            ? {
                keepWhileQueued: true,
                action: {
                  label: "Undo",
                  onClick: () => void runUndo(undoId, onUndone),
                },
              }
            : {}),
        });
        return result;
      } catch (reason) {
        showToast({ title: describeError(reason), tone: "warning" });
        return null;
      }
    },
    [refresh, showToast, dismissToast, report, runUndo],
  );
}
