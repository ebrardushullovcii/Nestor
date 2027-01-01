import type { ReplyCheckSchedule } from "@nestor/contracts";
import { ListChecks, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";

import type { NoticeRow } from "../../shared/notices/notice-stack";

/**
 * The job-board updates notice, as one row of the screen's single status bar
 * (`NoticeStack`). Unreviewed jobs survive the next empty check and a
 * workspace restart.
 */
export function useBoardCheckNoticeRow(
  enabled: boolean,
  onReview: () => void,
): NoticeRow | null {
  const [changes, setChanges] = useState<ReplyCheckSchedule["boardChanges"]>();
  const revision = useRef(0);
  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);
  if (!enabled || !changes?.count) return null;
  const { count, through } = changes;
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
  return {
    key: "board-updates",
    priority: 1,
    attrs: { "data-board-check-notice": true },
    icon: <ListChecks aria-hidden className="size-3.5 shrink-0 text-primary" />,
    message: `${count === 1 ? "1 new update" : `${count} new updates`} from job boards`,
    actions: (
      <Button variant="ghost" size="xs" onClick={onReview}>
        Review board changes
      </Button>
    ),
    dismiss: (
      <Button
        aria-label="Dismiss job board updates"
        size="icon-xs"
        variant="ghost"
        onClick={() => void dismiss()}
      >
        <X aria-hidden />
      </Button>
    ),
  };
}
