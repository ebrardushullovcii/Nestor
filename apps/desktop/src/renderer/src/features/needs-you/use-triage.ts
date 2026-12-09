import { useCallback, useEffect, useRef, useState } from "react";
import type {
  NeedsYouTriage,
  NeedsYouTriageCommandInput,
  NeedsYouTriageCommandName,
  NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { describeError } from "./task-pane";

/** How long an Undo stays offered after a workbench action. */
export const UNDO_MS = 10_000;

export const runTriage = <K extends NeedsYouTriageCommandName>(
  name: K,
  input: NeedsYouTriageCommandInput<K>,
): Promise<NeedsYouTriageCommandOutput<K>> =>
  window.nestor.needsYou.triage(name, input);

/** The workbench read, again after every store change that can touch it. */
export function useTriage() {
  const [triage, setTriage] = useState<NeedsYouTriage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    try {
      const value = await runTriage("needs_you_triage", {});
      if (read === latest.current) {
        setTriage(value);
        setError(null);
      }
    } catch (reason) {
      if (read === latest.current) setError(describeError(reason));
    }
  }, []);
  useEffect(() => {
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (
        change.cause === "application" ||
        change.cause === "saved_answers" ||
        change.cause === "profile" ||
        // A job site signed in or moved, or a job closed or was hidden.
        change.cause === "sites" ||
        change.cause === "stage" ||
        change.cause === "move"
      )
        void refresh();
    });
    void refresh();
    return () => {
      latest.current++;
      unsubscribe();
    };
  }, [refresh]);
  return { triage, setTriage, error, refresh };
}

/** What the action's toast says; a warning when it did not do what was asked. */
export type UndoableTitle = string | { title: string; tone: "warning" };

/**
 * Runs one workbench action and offers its Undo for ten seconds. The undo
 * restores only what no later change has touched, and says so. Resolves
 * with the action's result, or null when it failed.
 */
export function useUndoableAction(refresh: () => Promise<void>) {
  const { showToast } = useToast();
  return useCallback(
    async <T extends { undoId: number | null }>(
      action: () => Promise<T>,
      title: (result: T) => UndoableTitle,
    ): Promise<T | null> => {
      try {
        const result = await action();
        void refresh();
        const undoId = result.undoId;
        const said = title(result);
        showToast({
          title: typeof said === "string" ? said : said.title,
          tone: typeof said === "string" ? "success" : said.tone,
          duration: UNDO_MS,
          ...(undoId
            ? {
                action: {
                  label: "Undo",
                  onClick: () =>
                    void runTriage("undo_needs_you_bulk", { undoId })
                      .then(({ changed, skipped }) => {
                        void refresh();
                        showToast({
                          title:
                            skipped && !changed
                              ? "Nothing to undo: it changed since."
                              : skipped
                                ? "Undone, except what changed since."
                                : "Undone.",
                          tone: skipped ? "warning" : "success",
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
