import type { ApplyAgentResult, ApplyProposal } from "../types";
import type { createContextParts } from "@nestor/agent-runtime";
import type {
  ApplyFormControl,
  ApplyFormObservation,
  ApplyPageHands,
} from "../../page/page-types";

export type PressControl = Pick<
  ApplyFormControl,
  "ref" | "label" | "visible" | "formIndex" | "scopeKey" | "frame"
>;

export interface RecordedSendPress {
  at: string;
  url: string | null;
  control: PressControl;
  tabId?: string;
  privateTab?: true;
  verificationForm?: { url: string | null; control: PressControl };
}

export interface SendNetworkEvidence {
  finalSubmitHttpErrors: string[];
  transportFailures: string[];
  draftFieldErrors: string[];
}

export type SendMutationWatch = ReturnType<
  NonNullable<ApplyPageHands["watchFormMutations"]>
> & { origin: string };

export type UploadAttemptRecord = {
  field: string;
  ref: string;
  fileInputRef: string | undefined;
  currentFileInputRef: string | undefined;
  documentId: string;
  method: string | undefined;
  result: string;
  siteMessage: string | undefined;
  pending: boolean;
  network: NonNullable<ApplyFormControl["upload"]>["network"];
  requests: NonNullable<ApplyFormControl["upload"]>["requests"];
};

export type DeferredFillRecord = {
  before: ApplyFormObservation;
  proposal: Extract<
    ApplyProposal,
    { tool: "type" | "select" | "set_checkbox" }
  >;
  ref: string;
  entry: ApplyAgentResult["filled"][number];
  control?: ApplyFormControl | undefined;
  valueReadability?: ApplyFormControl["valueReadability"] | undefined;
  stateNote?: string | undefined;
  activeAuxId?: string | undefined;
};

export function storeContextPart(
  run: { contextParts: ReturnType<typeof createContextParts> },
  text: string,
  pageChars = 16_000,
): string {
  return run.contextParts.store(text, pageChars);
}

export function note(
  run: {
    notes: string[];
    timeline: ApplyAgentResult["timeline"];
    now: () => Date;
  },
  text: string,
) {
  run.notes.push(text);
  run.timeline.push({
    at: run.now().toISOString(),
    text,
    label: "Application activity",
  });
}
