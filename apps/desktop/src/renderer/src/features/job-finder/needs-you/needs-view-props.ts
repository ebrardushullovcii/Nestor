import type { ReactNode } from "react";
import type { AnswerFollowUp } from "./progress/answer-progress";
import type { useTriage } from "./workbench/use-triage";

export type NeedsYouView = "workbench" | "application" | "list";

export type NeedsViewProps = {
  onView: (view: NeedsYouView) => void;
  followUp: AnswerFollowUp;
};

export type NeedsWorkbenchProps = {
  workbench: ReturnType<typeof useTriage>;
  byApplication: boolean;
  followUp: AnswerFollowUp;
  onView: (view: NeedsYouView) => void;
  applicationNeeds?: ReactNode;
  /** Ready forms and uncertain sends are still being read for the first time. */
  applicationsPending: boolean;
  applicationCount: number | null;
  readyCount?: number | null;
  unconfirmedCount?: number | null;
  /** Distinct application IDs covered by `applicationNeeds` (ready-to-send & uncertain sends). */
  applicationIds?: readonly number[] | null;
};
