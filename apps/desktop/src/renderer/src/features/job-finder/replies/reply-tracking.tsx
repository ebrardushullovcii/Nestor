import { type ReplyCheckState } from "@nestor/contracts";
import { useState } from "react";
import type { ReplyTrackingProps } from "./reply-tracking-props";
import { ReplyTrackingTrigger } from "./reply-tracking-trigger";
import { ReplyTrackingDialog } from "./reply-review-dialog";

import type { ChangeScope } from "./reply-review-types";
export type { ChangeScope } from "./reply-review-types";

function mailboxWarning(
  status: ReplyCheckState["status"] | undefined,
  availability: ReplyCheckState["availability"] | undefined,
) {
  if (availability === "signed_out")
    return "Mailbox check paused — sign in under Browser to resume.";
  if (availability === "ai_unavailable")
    return "AI is unavailable. Check your AI connection in Settings.";
  if (availability === "unavailable")
    return "Mailbox unavailable. Check that you’re signed in under Browser.";
  if (status === "failed" || status === "unavailable")
    return "The last mailbox check couldn’t finish. Try Check replies again.";
  return null;
}

export function ReplyTracking(props: ReplyTrackingProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (props.open === undefined) setOwnOpen(next);
    props.onOpenChange?.(next);
  };
  const review = props.reviewSource ?? (props.review ? "mailbox" : undefined);
  const [ownScope, setOwnScope] = useState<ChangeScope>(review ?? "all");
  const hasAttention =
    !props.review &&
    (props.updates > 0 || Boolean(props.possibleMatches?.length));
  // Updates can outlast a failed check. Keep them available for review,
  // but give the mailbox problem priority on the trigger.
  const warning = props.review
    ? null
    : mailboxWarning(props.mailboxStatus, props.mailboxAvailability);
  const name = props.review
    ? props.updates
      ? "Review changes"
      : "Review possible matches"
    : hasAttention
      ? "Reply tracking — updates or possible matches to review"
      : "Reply tracking and changes";
  return (
    <>
      <ReplyTrackingTrigger
        warning={warning}
        props={props}
        name={name}
        hasAttention={hasAttention}
        setOpen={setOpen}
      />
      {props.withDialog === false ? null : (
        <ReplyTrackingDialog
          open={open}
          onClose={() => setOpen(false)}
          review={review}
          scope={props.scope ?? ownScope}
          setScope={props.onScopeChange ?? setOwnScope}
          possibleMatches={props.possibleMatches}
          mailboxAvailability={props.mailboxAvailability}
          onView={props.onView}
        />
      )}
    </>
  );
}
