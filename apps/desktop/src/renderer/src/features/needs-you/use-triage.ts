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
        change.cause === "profile"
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

/**
 * Runs one workbench action and offers its Undo for ten seconds. The undo
 * restores only what no later change has touched, and says so.
 */
export function useUndoableAction(refresh: () => Promise<void>) {
  const { showToast } = useToast();
  return useCallback(
    async <T extends { undoId: number | null }>(
      action: () => Promise<T>,
      title: (result: T) => string,
    ): Promise<boolean> => {
      try {
        const result = await action();
        void refresh();
        const undoId = result.undoId;
        showToast({
          title: title(result),
          tone: "success",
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
        return true;
      } catch (reason) {
        showToast({ title: describeError(reason), tone: "warning" });
        return false;
      }
    },
    [refresh, showToast],
  );
}
