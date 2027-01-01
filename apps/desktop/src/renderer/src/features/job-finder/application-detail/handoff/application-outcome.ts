import {
  describeApplicationStatus,
  type ApplicationRow,
} from "@nestor/contracts";
import { applyFailureLine } from "../../shared/notices/apply-failure";

export type ApplicationNotice = {
  text: string;
  next?: { id: number; action: string };
  pending?: boolean;
  retry?: boolean;
  review?: boolean;
};

export const checking: ApplicationNotice = {
  text: "Checking application…",
  pending: true,
};
export const unavailable: ApplicationNotice = {
  text: "Couldn’t read the latest status. Check Applications.",
};

/**
 * What became of an application the person just acted on, from its status.
 * Short status labels ("Application submitted", "Application skipped") carry
 * no trailing period; full sentences ("Another step is waiting…") do.
 */
export function applicationOutcome(row: ApplicationRow): ApplicationNotice {
  const { lane, reason } = row.status;
  switch (lane) {
    case "working":
      if (reason === "sending")
        return { text: "Submitting application…", pending: true };
      if (reason === "filling" || reason === "queued") return checking;
      if (reason === "checking_send" || reason === "email_code")
        return { text: "Checking whether it was sent…", pending: true };
      // Waiting on something that is not Apply's next move: say what.
      return { text: describeApplicationStatus(row.status).hint };
    case "ready":
      return row.error
        ? { text: applyFailureLine(row.error), review: true }
        : { text: "Ready to review", review: true };
    case "sent":
      return row.submittedAt ? { text: "Application submitted" } : unavailable;
    case "unconfirmed":
      return {
        text: "Submission unconfirmed. Check the site before sending again.",
      };
    case "needs_you":
      return reason === "own_browser"
        ? { text: "Open Needs you to finish in your own browser." }
        : { text: "Another step is waiting in Needs you." };
    case "parked":
      return { text: "Its question is parked in Needs you." };
    case "awaiting_approval":
      return { text: "Approve the resume in Shortlisted to continue." };
    case "not_sent":
      return notSentOutcome(row);
  }
}

function notSentOutcome(row: ApplicationRow): ApplicationNotice {
  const { reason } = row.status;
  if (reason === "failed" || reason === "checked_not_sent")
    return { text: applyFailureLine(row.error) };
  if (reason === "closed") return { text: "Posting closed" };
  if (reason === "skipped") return { text: "Application skipped" };
  if (reason === "resume_failed" || reason === "left_shortlist")
    return { text: describeApplicationStatus(row.status).hint };
  return { text: "Application stopped" };
}
