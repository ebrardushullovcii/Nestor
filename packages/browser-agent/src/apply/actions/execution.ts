import type {
  ApplyControlValueReadability,
  ApplyPersonRequest,
  ApplyWriteResult,
} from "@nestor/contracts";
import type { StoreContextPart } from "../../page/picker-options";
import type {
  ApplyAgentConfig,
  ApplyAttachedDocument,
  ApplyFilledControl,
} from "../types";
import type { ApplyFormObservation } from "../../page/page-types";

/** State records actions; it never decides whether the model may act. */
export interface ApplyGuardState {
  hasWritten: boolean;
  lastFieldLabel: string | null;
  notes: string[];
}
export function createApplyGuardState(): ApplyGuardState {
  return { hasWritten: false, lastFieldLabel: null, notes: [] };
}
export interface ApplyExecutorDeps {
  seenObservation?: ApplyFormObservation;
  /** True only when `seenObservation` came from an immediately preceding `observe()` with no intervening browser work. */
  reuseSeenObservation?: boolean;
  /** When true (inside a multi-field fill_fields batch), skip the post-write full-page observe() for succeeded non-lookup field writes; caller flushes one observe() after the batch. */
  deferObserve?: boolean;
  config: ApplyAgentConfig;
  now: () => Date;
  guardState: ApplyGuardState;
  storeContextPart?: StoreContextPart;
  onProgress?: () => void;
  openSendForClick?: (
    observation: ApplyFormObservation,
    ref: string,
  ) => string | undefined;
}
export type OpenSendPress = {
  sendCallId: string;
  requests: NonNullable<ApplyWriteResult["clickFacts"]>["requestsAfterClick"];
};
export type ApplyExecutionOutcome =
  | { kind: "observed"; observation: ApplyFormObservation }
  | { kind: "read"; text: string; observation: ApplyFormObservation }
  | {
      kind: "filled";
      filled: ApplyFilledControl;
      stateNote?: string;
      valueReadability?: ApplyControlValueReadability;
      observation: ApplyFormObservation;
      /** True when the post-write full-page observe() was deferred for batch flushing. */
      observationDeferred?: boolean;
    }
  | {
      kind: "attached";
      attachment: ApplyAttachedDocument;
      attachedControlRef?: string;
      observation: ApplyFormObservation;
    }
  | {
      kind: "moved";
      note: string;
      observation: ApplyFormObservation;
      progress: boolean;
      clickFacts?: ApplyWriteResult["clickFacts"];
      openSendPress?: OpenSendPress;
    }
  | {
      kind: "refused";
      reason: string;
      observation: ApplyFormObservation;
      uploadFailed?: boolean;
      clickFacts?: ApplyWriteResult["clickFacts"];
      openSendPress?: OpenSendPress;
    }
  | {
      kind: "ready_to_send";
      finalActionRef: string;
      finalActionLabel: string;
      observation: ApplyFormObservation;
    }
  | {
      kind: "finished";
      reason: string;
      stuck: boolean;
      needsPerson: boolean;
      applicationClosed?: boolean;
      duplicateOfApplication?: number;
      forPerson?: ApplyPersonRequest[];
    };

/** One action while it runs: the page it was asked on and what it may use. */
export interface ActionStep {
  deps: ApplyExecutorDeps;
  config: ApplyAgentConfig;
  observation: ApplyFormObservation;
  at: string;
}

type Refused = Extract<ApplyExecutionOutcome, { kind: "refused" }>;

export function refused(
  step: ActionStep,
  reason: string,
  more: Partial<Omit<Refused, "kind" | "reason">> = {},
): Refused {
  return {
    kind: "refused",
    reason,
    observation: step.observation,
    ...more,
  };
}

/** What a slow picker needs to be stopped and to show it is still working. */
export function pickerRunOptions({ config, deps }: ActionStep): {
  signal?: AbortSignal;
  onProgress?: () => void;
} {
  return {
    ...(config.signal ? { signal: config.signal } : {}),
    ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
  };
}
