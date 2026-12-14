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
    }
  }, [progressOnly]);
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
  return { triage, setTriage, progress, error, refresh };
}

/** What the action's toast says; a warning when it did not do what was asked. */
export type UndoableTitle =
  | string
  | { title: string; description?: string; tone?: "warning" };

/**
 * Runs one workbench action and offers its Undo for ten seconds. The undo
 * restores only what no later change has touched, and says so. Resolves
 * with the action's result, or null when it failed.
 */
export function useUndoableAction(refresh: () => Promise<void>) {
  const { showToast } = useToast();
  return useCallback(
    async <
      T extends { undoId: number | null; applyStartError?: string | undefined },
    >(
      // Editors that report save failures inline can pass the committed result.
      action: (() => Promise<T>) | T,
      title: (result: T) => UndoableTitle,
      onUndone?: () => void,
    ): Promise<T | null> => {
      try {
        const result = typeof action === "function" ? await action() : action;
        void refresh();
        const undoId = result.undoId;
        const receipt = title(result);
        const said = result.applyStartError
          ? {
              title: `Saved. Apply couldn’t start. ${result.applyStartError}`,
              tone: "warning" as const,
            }
          : receipt;
        showToast({
          title: typeof said === "string" ? said : said.title,
          ...(typeof receipt !== "string" && receipt.description
            ? { description: receipt.description }
            : {}),
          tone: typeof said === "string" ? "success" : (said.tone ?? "success"),
          duration: UNDO_MS,
          ...(undoId
            ? {
                keepWhileQueued: true,
                action: {
                  label: "Undo",
                  onClick: () =>
                    void runTriage("undo_needs_you_bulk", { undoId })
                      .then(({ changed, skipped, applyStartError }) => {
                        if (changed) onUndone?.();
                        void refresh();
                        showToast({
                          title: applyStartError
                            ? `Undo recorded. Apply couldn’t start. ${applyStartError}`
                            : skipped && !changed
                              ? "Nothing to undo: it changed since."
                              : skipped
                                ? "Undone, except what changed since."
                                : "Undone.",
                          tone:
                            skipped || applyStartError ? "warning" : "success",
                        });
                      })
                      .catch((reason: unknown) =>
                        showToast({
                          title: describeError(reason),
                          tone: "warning",
                        }),
                      ),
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
    [refresh, showToast],
  );
}
