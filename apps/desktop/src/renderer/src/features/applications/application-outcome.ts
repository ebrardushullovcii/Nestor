import type { ApplicationRow } from "@nestor/contracts";
import { applyFailureLine } from "./apply-failure";
import { isUnfilledDeclinedApplication } from "../job-finder/lib/application-work-state";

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
 * Short status labels ("Application submitted", "Application skipped") carry
 * no trailing period; full sentences ("Another step is waiting…") do.
 */
export function applicationOutcome(row: ApplicationRow): ApplicationNotice {
  switch (row.state) {
    case "running":
    case "queued":
      return checking;
    case "submitting":
      return { text: "Submitting application…", pending: true };
    case "ready":
      if (isUnfilledDeclinedApplication(row))
        return { text: "Application stopped" };
      return row.error
        ? { text: applyFailureLine(row.error), review: true }
        : { text: "Ready to review", review: true };
    case "submitted":
      return row.submittedAt ? { text: "Application submitted" } : unavailable;
    case "uncertain":
      return {
        text: "Submission unconfirmed. Check the site before sending again.",
      };
    case "needs_you":
      return { text: "Another step is waiting in Needs you." };
    case "blocked":
      return { text: "Open Needs you to finish in your own browser." };
    case "failed":
      return { text: applyFailureLine(row.error) };
    case "closed":
      return { text: "Posting closed" };
    case "skipped":
      return { text: "Application skipped" };
    case "stopped":
      return { text: "Application stopped" };
  }
}
