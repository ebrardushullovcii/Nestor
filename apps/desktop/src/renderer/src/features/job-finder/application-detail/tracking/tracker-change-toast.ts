import { type TrackerChange } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { describeError } from "../use-application";

/** Every local tracker change offers the same guarded store Undo. */
export function useTrackerChangeToast() {
  const { showToast } = useToast();
  return (
    title: string,
    change: TrackerChange & { alsoUndo?: readonly number[] },
    description?: string,
  ) => {
    const undoId = change.undoId;
    // Newest first: a change that had to be logged in two steps (a new entry,
    // then the stage move through it) rolls back as one.
    const undoIds = undoId === null ? [] : [undoId, ...(change.alsoUndo ?? [])];
    showToast({
      ...(undoId === null ? {} : { id: `tracker-change-${undoId}` }),
      title,
      ...(description ? { description } : {}),
      tone: "success",
      ...(undoId === null
        ? {}
        : {
            action: {
              label: "Undo",
              onClick: () => {
                void undoIds
                  .reduce<Promise<{ changed: number; skipped: number }>>(
                    (done, id) =>
                      done.then(async (sum) => {
                        const next = await window.nestor.tracker.run(
                          "undo_tracker_change",
                          { undoId: id },
                        );
                        return {
                          changed: sum.changed + next.changed,
                          skipped: sum.skipped + next.skipped,
                        };
                      }),
                    Promise.resolve({ changed: 0, skipped: 0 }),
                  )
                  .then((result) =>
                    showToast({
                      title: result.changed
                        ? "Tracker change undone"
                        : "Nothing changed",
                      ...(result.changed ? { tone: "success" as const } : {}),
                      ...(result.skipped
                        ? { description: "Later edits were kept." }
                        : {}),
                    }),
                  )
                  .catch((error: unknown) =>
                    showToast({ title: describeError(error), tone: "warning" }),
                  );
              },
            },
          }),
    });
  };
}
