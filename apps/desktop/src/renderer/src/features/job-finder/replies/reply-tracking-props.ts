import {
  type ReplyCheckState,
  type TrackerReplySource,
} from "@nestor/contracts";
import type { ChangeScope } from "./reply-review-types";

export type ReplyTrackingProps = {
  adjacent: boolean;
  mailboxStatus?: ReplyCheckState["status"];
  updates: number;
  review?: boolean;
  reviewSource?: TrackerReplySource | undefined;
  scope?: ChangeScope;
  onScopeChange?: (scope: ChangeScope) => void;
  onView?: ((jobId: number) => void) | undefined;
  possibleMatches?: ReplyCheckState["possibleMatches"];
  mailboxAvailability?: ReplyCheckState["availability"] | undefined;
  /**
   * Controlled open state, so the dialog can live on a trigger that stays
   * mounted while a check runs (a notice's trigger disappears then).
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** False when another, always-mounted ReplyTracking shows the dialog. */
  withDialog?: boolean;
};
