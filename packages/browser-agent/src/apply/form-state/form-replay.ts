import type {
  ApplicationAttemptProgress,
  ApplyFormPathStep,
} from "@nestor/contracts";
import { questionPrompt } from "./question-text";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

export type FormReplayPreparedLiveness =
  | "live_unchanged"
  | "tab_missing"
  | "page_closed_or_blank";

export interface FormReplayPreparedSnapshot {
  jobUrl: string;
  formUrl: string | null;
  preparedAt: string;
  liveness: FormReplayPreparedLiveness;
  livenessReason: string;
  resumeArtifact: {
    id: string;
    fileName: string;
    sha256: string;
    level: string;
    approvedAt: string | null;
  };
  fieldAnswersMap: Readonly<Record<string, string>>;
  attachmentReceipts: readonly FormReplayAttachment[];
  letterText: string | null;
  preparedQuestions: readonly string[];
}

/**
 * What an earlier run recorded. These are facts for the model; only a new
 * model tool call can write them to a page.
 */
export interface FormReplay {
  answers: readonly FormReplayAnswer[];
  attachments: readonly FormReplayAttachment[];
  path: readonly ApplyFormPathStep[];
  /** The page the earlier run's form was on. */
  formUrl?: string | undefined;
  formStep?: ApplicationAttemptProgress["step"];
  /**
   * Durable snapshot captured when `Fill in for me` parked this application at
   * `ready`, together with the live-tab liveness probe when the person pressed
   * Send later.
   */
  preparedSnapshot?: FormReplayPreparedSnapshot | undefined;
}

export interface FormReplayAnswer {
  fieldKey?: string | undefined;
  question: string;
  answer: string;
  source: string;
  sourceId?: string | undefined;
  written: boolean;
  groundedIn: readonly string[];
}

export interface FormReplayAttachment {
  fieldKey?: string | undefined;
  savedSha256?: string | undefined;
  field: string;
  fileName: string;
  label: string;
}

/** One screen of a form: its address without query, and its step label. */
export function screenKey(observation: ApplyFormObservation): string {
  const step =
    observation.step.label ??
    (observation.step.index !== null && observation.step.total !== null
      ? `Step ${observation.step.index} of ${observation.step.total}`
      : "");
  return `${observation.url?.split(/[?#]/u)[0] ?? ""}|${step}`;
}

/** The review card's identity for one field, as the run records it. */
export function reviewFieldKey(
  observation: ApplyFormObservation,
  control: ApplyFormControl,
): string {
  const label = questionPrompt(control);
  const groupedChoice =
    Boolean(control.choiceGroupKey) &&
    (control.kind === "radio" || control.answerControlType === "multi_choice");
  const sameLabel = observation.controls.filter(
    (entry) => questionPrompt(entry) === label,
  );
  // All members of a ref-keyed radio or multi-choice checkbox group represent
  // one question and must share one review key (anchored to the group's first
  // member) rather than creating duplicate entries per checkbox option.
  const anchor = groupedChoice
    ? (sameLabel.find(
        (entry) => entry.choiceGroupKey === control.choiceGroupKey,
      ) ?? control)
    : control;
  const ordinal = sameLabel.indexOf(anchor);
  const questionKey =
    control.choiceGroupKey && !control.choiceGroupKey.startsWith("ref:")
      ? control.choiceGroupKey
      : `field:${control.kind}:${ordinal}`;
  return `${screenKey(observation)}|${questionKey}|${label}`.slice(0, 2_000);
}
