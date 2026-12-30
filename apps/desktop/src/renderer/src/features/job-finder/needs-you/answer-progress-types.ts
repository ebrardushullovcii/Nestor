import type {
  ApplicationRow,
  NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
export type AnswerRecipient = Pick<
  ApplicationRow,
  "id" | "jobId" | "title" | "company"
> & { progressId?: number; startedAttempt?: number | null };

/** The question an answer was saved for and the value saved. */
export type AnsweredWith = { question: string; value: string };

/**
 * What an Undo could not take back: forms that had already started with the
 * answer keep it. Shown beside those applications so it can be reviewed.
 */
export type RetainedAnswer = AnsweredWith & {
  undoId: number;
  applicationIds: ReadonlySet<number>;
};

type UndoOutcome = Pick<
  NeedsYouTriageCommandOutput<"undo_needs_you_bulk">,
  "changed" | "alreadyResumed"
>;

export type AnswerFollowUp = {
  recipients: readonly AnswerRecipient[];
  setRecipients: (
    roles: AnswerRecipient[],
    undoId: number | null,
    answered?: AnsweredWith,
  ) => void;
  onUndo?: (undoId: number, outcome?: UndoOutcome) => void;
  dismiss: (shown: readonly AnswerRecipient[]) => void;
  retained?: RetainedAnswer | null;
};

export type AnswerProgressProps = {
  recipients: readonly AnswerRecipient[];
  /**
   * Open the rows at first. Needs you never does: its finished applications
   * start folded so the items still waiting lead. The Assistant's answer
   * card opens them once nothing else is left to do there.
   */
  defaultExpanded?: boolean;
  onDismiss?: () => void;
  onLeave?: () => void;
  retained?: RetainedAnswer | null | undefined;
};

export type AnswerProgressApplication = {
  role: AnswerRecipient;
  row: ApplicationRow | undefined;
  resumed: boolean;
  kept: boolean;
};
