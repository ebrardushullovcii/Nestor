import type { ReplyCheckSchedule } from "@nestor/contracts";
import { ListChecks, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";

/** Unreviewed jobs survive the next empty check and a workspace restart. */
export function BoardCheckNotice({ onReview }: { onReview: () => void }) {
  const [changes, setChanges] = useState<ReplyCheckSchedule["boardChanges"]>();
  // Keep the last contents only for the closing animation. The grid
  // collapses its own row and the parent layout's gap together.
  const previous = useRef<ReplyCheckSchedule["boardChanges"]>(undefined);
  const revision = useRef(0);
  useEffect(() => {
    const read = async () => {
      const current = ++revision.current;
      try {
        const state = await window.nestor.tracker.boardSchedule();
        if (current === revision.current) setChanges(state.boardChanges);
      } catch {
        // The tracking dialog offers retry when settings cannot be read.
      }
    };
    const stop = window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker") void read();
    });
    void read();
    return () => {
      revision.current++;
      stop();
    };
  }, []);
  const visible = Boolean(changes?.count);
  if (visible) previous.current = changes;
  const { count, through } = previous.current ?? { count: 0, through: 0 };
  const dismiss = async () => {
    const current = ++revision.current;
    try {
      const state = await window.nestor.tracker.boardSchedule({
        reviewedThrough: through,
      });
      if (current === revision.current) setChanges(state.boardChanges);
    } catch {
      // Keep the notice and its Review action if the acknowledgement failed.
    }
  };
  return (
    <div
      inert={!visible}
      aria-hidden={!visible}
      className={`-mt-1.5 grid min-w-0 transition-[grid-template-rows,opacity] duration-(--duration-base) ease-(--ease-standard) motion-reduce:transition-none ${visible ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
    >
      <div className="min-h-0 overflow-clip">
        {count ? (
          <div
            role="status"
            className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-(--radius-field) border border-(--surface-panel-border) bg-card px-3 py-1 text-xs text-foreground-soft"
          >
            <ListChecks aria-hidden className="size-3.5 shrink-0 text-primary" />
            <p className="min-w-0 flex-1 text-foreground">
              {count === 1 ? "1 new update" : count + " new updates"} from job
              boards
            </p>
            <Button variant="outline" size="xs" onClick={onReview}>
              Review board changes
            </Button>
            <Button
              aria-label="Dismiss job board updates"
              size="icon-xs"
              variant="ghost"
              onClick={() => void dismiss()}
            >
              <X aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
