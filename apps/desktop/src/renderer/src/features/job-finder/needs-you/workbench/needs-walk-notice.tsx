import { Button } from "@renderer/components/ui/button";
import type { WorkItem, useWorkThrough } from "../../shared/notices/work-through";
import { workThrough } from "../../shared/notices/work-through";
import type { useNeedsSelection } from "../list/use-needs-selection";

export function NeedsWalkNotice({
  walk,
  walkItem,
  resolvedSelection,
}: {
  walk: ReturnType<typeof useWorkThrough>["walk"];
  walkItem: WorkItem | null;
  resolvedSelection: ReturnType<typeof useNeedsSelection>;
}) {
  return (
    <>
      {walk && walkItem ? (
        <p
          className="flex flex-wrap items-center gap-2 text-sm text-foreground-soft"
          data-needs-walk
          role="status"
        >
          {walk.paused ? (
            <>
              Paused at {walk.index + 1} of {walk.items.length}
              <Button onClick={() => workThrough.resume()} size="toolbar">
                Continue
              </Button>
            </>
          ) : (
            <>
              <span>
                {walkItem.kind === "site"
                  ? `${walkItem.siteKind === "captcha" ? "Verifying" : "Signing in"} · ${walkItem.label} · `
                  : "Working through "}
                {walk.index + 1} of {walk.items.length}
              </span>
              <Button
                onClick={() => workThrough.skip()}
                size="toolbar"
                variant="ghost"
              >
                Skip
              </Button>
            </>
          )}
          <Button
            onClick={() => workThrough.stop()}
            size="toolbar"
            variant="ghost"
          >
            Stop
          </Button>
        </p>
      ) : null}
      {/* A failed list read is shown in the list itself (ListPane's
              error state, with Try again); a failed selection check is
              here, with its own way on. */}
      {resolvedSelection.error ? (
        <p
          className="flex flex-wrap items-center gap-2 text-(length:--text-small) text-foreground"
          role="alert"
        >
          <span>{resolvedSelection.error}</span>
          <Button
            onClick={resolvedSelection.retry}
            size="toolbar"
            type="button"
            variant="ghost"
          >
            Check again
          </Button>
        </p>
      ) : null}
    </>
  );
}
