import { type ApplicationDetails, type TrackerStatus } from "@nestor/contracts";

export type ApplyActionBusy =
  | "open"
  | "stop"
  | "retry"
  | "refill"
  | "send"
  | "sent"
  | "own_send"
  | "undo_own_send"
  | "not_sent"
  | "check_ai"
  | "reopen"
  | null;

export interface ApplyActionsProps {
  details: ApplicationDetails;
  showStop: boolean;
  applyUrl: string | null;
  hideActionNeededLine: boolean;
  trackerStatus?: TrackerStatus | undefined;
}
