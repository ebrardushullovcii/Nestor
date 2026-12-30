import {
  type ReplyCheckState,
  type TrackerReplySource,
} from "@nestor/contracts";
import { Dialog } from "@renderer/components/ui/dialog";
import { AutomaticReplyChecks } from "./automatic-reply-checks";
import type { ChangeScope } from "./reply-review-types";

import { useReplyTrackingReview } from "./use-reply-tracking-review";
export function ReplyTrackingDialog({
  open,
  onClose,
  review,
  scope,
  setScope,
  onView,
  possibleMatches,
  mailboxAvailability,
}: {
  open: boolean;
  onClose: () => void;
  review: TrackerReplySource | undefined;
  scope: ChangeScope;
  setScope: (scope: ChangeScope) => void;
  onView?: ((jobId: number) => void) | undefined;
  possibleMatches?: ReplyCheckState["possibleMatches"];
  mailboxAvailability?: ReplyCheckState["availability"] | undefined;
}) {
  const content = useReplyTrackingReview({
    open,
    possibleMatches,
    scope,
    setScope,
    onView,
  });
  const { matchList, history, mail, boards, pausedTogether } = content;
  return (
    <Dialog
      className="h-[40rem]"
      open={content.open}
      onClose={onClose}
      title="Reply tracking"
    >
      <div className="grid gap-5 pb-4 text-sm">
        {review === "mailbox" ? matchList : null}
        {review ? history : null}
        <div
          className={
            review
              ? "grid gap-5 border-t border-(--surface-panel-border) pt-4"
              : "grid gap-5"
          }
        >
          <AutomaticReplyChecks
            state={mail}
            mailboxAvailability={mailboxAvailability}
            sharedPause={pausedTogether}
          />
          <AutomaticReplyChecks state={boards} sharedPause={pausedTogether} />
          {pausedTogether ? (
            <p role="status" className="text-foreground-soft">
              Both checks continue when you resume work in Browser, the daily
              run or the assistant, wherever you paused it.
            </p>
          ) : null}
        </div>
        {review ? null : (
          <>
            {matchList}
            <div className="border-t border-(--surface-panel-border) pt-4">
              {history}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
