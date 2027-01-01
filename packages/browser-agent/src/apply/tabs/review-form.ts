import { normalizeFormQuestionPrompt } from "@nestor/contracts";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
} from "../form-state/step-receipts";
import type { ApplyAgentResult } from "../types";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

export interface ReviewFieldOwner {
  formIndex: number | undefined;
  scopeKey?: string | undefined;
  frame: string;
  frameOrigin?: string | null;
  nativeIdentity?: string | undefined;
  label?: string | undefined;
  kind?: ApplyFormControl["kind"] | undefined;
}

export interface ReviewFormBucket {
  /** Writes to a still-mounted step before the site displays its panel. */
  collapsedWrites?: Map<string, string>;
  reviewFilled: Map<string, ApplyAgentResult["filled"][number]>;
  reviewLabels: Map<string, string>;
  observedFields: Set<string>;
  siteRejectedFilled: Map<string, ApplyAgentResult["filled"][number]>;
  postSendClearedFieldKeys: Set<string>;
  postSendClearedLabels: Set<string>;
  fieldOwners: Map<string, ReviewFieldOwner>;
  preSendReviewSnapshot: {
    filled: ApplyAgentResult["filled"];
    attachments: ApplyAgentResult["attachments"];
  } | null;
}

function createReviewFormBucket(): ReviewFormBucket {
  return {
    reviewFilled: new Map(),
    reviewLabels: new Map(),
    observedFields: new Set(),
    siteRejectedFilled: new Map(),
    postSendClearedFieldKeys: new Set(),
    postSendClearedLabels: new Set(),
    fieldOwners: new Map(),
    preSendReviewSnapshot: null,
  };
}

export function collapsedPanelField(
  page: ApplyFormObservation,
  c: ApplyFormControl,
) {
  return (
    (page.step.index !== null || page.step.label) &&
    !c.visible &&
    c.visibility?.cssHidden &&
    c.visibility.zeroSize
  );
}

export function mountedControl(
  page: ApplyFormObservation,
  c: ApplyFormControl,
) {
  return JSON.stringify([
    page.url?.split(/[?#]/u)[0],
    c.frame,
    c.scopeKey ?? c.formIndex,
    c.kind,
    c.nativeIdentity,
    c.ref,
  ]);
}

export function recordBucketFilledWrite(input: {
  bucket: ReviewFormBucket;
  filledLog: ApplyAgentResult["filled"];
  observation: ApplyFormObservation;
  control: ApplyFormControl | undefined;
  fieldKey: string;
  entry: ApplyAgentResult["filled"][number];
  deliberatelyCleared: boolean;
  nonReadable: boolean;
  onWriteAccepted?: () => void;
}): void {
  const {
    bucket,
    filledLog,
    observation,
    control,
    fieldKey,
    entry,
    deliberatelyCleared,
    nonReadable,
    onWriteAccepted,
  } = input;
  if (
    control &&
    (!isApplicantAnswerControl(control) ||
      isBackingChoiceControl(control, observation.controls))
  ) {
    return;
  }
  onWriteAccepted?.();
  if (
    control &&
    collapsedPanelField(observation, control) &&
    !bucket.fieldOwners.has(fieldKey)
  ) {
    const early = (bucket.collapsedWrites ??= new Map<string, string>());
    const id = mountedControl(observation, control);
    const prior = early.get(id);
    if (prior && prior !== fieldKey) bucket.reviewFilled.delete(prior);
    early.set(id, fieldKey);
  }
  const latest = bucket.reviewFilled.get(fieldKey);
  filledLog.push(entry);
  const resolvedLabel = latest?.label ?? entry.label;
  const normalizedResolvedLabel = normalizeFormQuestionPrompt(resolvedLabel);
  if (deliberatelyCleared) {
    bucket.postSendClearedFieldKeys.add(fieldKey);
    if (normalizedResolvedLabel) {
      bucket.postSendClearedLabels.add(normalizedResolvedLabel);
    }
    bucket.siteRejectedFilled.delete(fieldKey);
  } else if (!nonReadable && entry.answer.value.trim()) {
    bucket.postSendClearedFieldKeys.delete(fieldKey);
    if (normalizedResolvedLabel) {
      bucket.postSendClearedLabels.delete(normalizedResolvedLabel);
    }
    bucket.siteRejectedFilled.delete(fieldKey);
  } else if (latest && !nonReadable) {
    bucket.siteRejectedFilled.set(fieldKey, latest);
  }
  if (!nonReadable && entry.answer.value.trim()) {
    bucket.reviewFilled.set(fieldKey, {
      ...entry,
      ...(latest ? { label: latest.label } : {}),
    });
  } else if (nonReadable || deliberatelyCleared) {
    bucket.reviewFilled.delete(fieldKey);
  }
}

export interface AuxiliaryTabFormState extends ReviewFormBucket {
  tabId: string;
  filled: ApplyAgentResult["filled"];
  lastObservation: ApplyFormObservation | null;
  lastOrigin: string | null;
  lastRouteUrl: string | null;
  entryUrl: string | null;
  postSendSupersededAttachmentKeys: Set<string>;
  postSendSupersededControlLabels: Set<string>;
  postSendSupersededDocumentIds: Set<string>;
  fileInputObserved: boolean;
  fileInputRoutes?: Set<string | null>;
  uploadsAttempted: number;
  hasFormWork: boolean;
  lastWorkOrder: number;
}

export function createAuxiliaryTabFormState(
  tabId: string,
): AuxiliaryTabFormState {
  return {
    tabId,
    ...createReviewFormBucket(),
    filled: [],
    lastObservation: null,
    lastOrigin: null,
    lastRouteUrl: null,
    entryUrl: null,
    postSendSupersededAttachmentKeys: new Set(),
    postSendSupersededControlLabels: new Set(),
    postSendSupersededDocumentIds: new Set(),
    fileInputObserved: false,
    fileInputRoutes: new Set(),
    uploadsAttempted: 0,
    hasFormWork: false,
    lastWorkOrder: 0,
  };
}
