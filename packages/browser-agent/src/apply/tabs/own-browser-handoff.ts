import {
  isNonApplicationFormNoiseAnswer,
  normalizeFormQuestionPrompt,
  type ApplicationAttemptProgress,
  type ApplicationUploadInvalidation,
  type ApplyPersonRequest,
} from "@nestor/contracts";
import {
  redactVerificationData,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import type { ApplyAgentResult } from "../types";
import type { TrackedAttemptedAttachment } from "../attachments/tracked-attachment";
import { resetAuxiliaryTabFormForRouteChange } from "./tab-form";
import { sanitizeUploadPageUrl } from "./tab-upload-state";
import type { ApplyFormObservation } from "../../page/page-types";
import {
  type AuxiliaryTabFormState,
  createAuxiliaryTabFormState,
} from "./review-form";

export interface OwnBrowserAuxiliaryHandoffSnapshot {
  tabId: string;
  finalUrl: string;
  entryUrl: string | null;
  observation: ApplyFormObservation;
  filled: ApplyAgentResult["filled"];
  reviewFilled: ApplyAgentResult["filled"];
  observedFieldKeys: string[];
  attachments: ApplyAgentResult["attachments"];
  postSendClearedFieldKeys: string[];
  postSendClearedLabels: string[];
}

function fieldKeyOrigin(fieldKey: string | undefined): string | null {
  const rawUrl = fieldKey?.split("|")[0];
  return rawUrl ? (URL.parse(rawUrl)?.origin ?? null) : null;
}

export function mergeOwnBrowserFilled(input: {
  current: ApplyAgentResult["filled"];
  preSendSnapshotFilled?: ApplyAgentResult["filled"] | undefined;
  siteRejectedFilled: ReadonlyMap<string, ApplyAgentResult["filled"][number]>;
  postSendClearedFieldKeys: ReadonlySet<string>;
  postSendClearedLabels: ReadonlySet<string>;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
  filterOrigin?: string | null | undefined;
}): ApplyAgentResult["filled"] {
  const {
    preSendSnapshotFilled,
    siteRejectedFilled,
    postSendClearedFieldKeys,
    postSendClearedLabels,
    isSafeValue,
    filterOrigin,
  } = input;
  // Drop all cross-origin answers (both observed and model-entered from an
  // earlier aggregator origin) while keeping same-origin fields and cross-origin
  // iframes embedded on the active employer page (whose fieldKey uses the host URL).
  const matchesOriginFilter = (
    entry: ApplyAgentResult["filled"][number],
  ): boolean => {
    if (!filterOrigin) return true;
    const origin = fieldKeyOrigin(entry.fieldKey);
    return !origin || origin === filterOrigin;
  };
  const isNotSearchNoise = (
    entry: ApplyAgentResult["filled"][number],
  ): boolean =>
    !isNonApplicationFormNoiseAnswer({
      fieldKey: entry.fieldKey,
      control: entry.control,
      question: entry.label,
      sourceId: entry.answer.sourceId,
      written:
        entry.answer.sourceKind === "generated" &&
        !entry.answer.sourceId.startsWith("observed."),
    });
  const current = input.current.filter(
    (entry) => matchesOriginFilter(entry) && isNotSearchNoise(entry),
  );
  const preserved = [
    ...(preSendSnapshotFilled ?? []),
    ...siteRejectedFilled.values(),
  ].filter((entry) => matchesOriginFilter(entry) && isNotSearchNoise(entry));
  if (preserved.length === 0) {
    return current;
  }
  const merged = new Map<string, ApplyAgentResult["filled"][number]>();
  const labelCounts = new Map<string, number>();
  for (const entry of preserved) {
    const normalizedLabel = normalizeFormQuestionPrompt(entry.label);
    if (normalizedLabel) {
      labelCounts.set(
        normalizedLabel,
        (labelCounts.get(normalizedLabel) ?? 0) + 1,
      );
    }
  }
  for (const entry of preserved) {
    const key = entry.fieldKey ?? entry.label;
    const normalizedLabel = normalizeFormQuestionPrompt(entry.label);
    const wasCleared = entry.fieldKey
      ? postSendClearedFieldKeys.has(entry.fieldKey)
      : Boolean(
          normalizedLabel &&
          postSendClearedLabels.has(normalizedLabel) &&
          labelCounts.get(normalizedLabel) === 1,
        );
    if (wasCleared) continue;
    if (isSafeValue(entry)) {
      merged.set(key, entry);
    }
  }
  for (const entry of current) {
    const key = entry.fieldKey ?? entry.label;
    if (!merged.has(key)) {
      const normalized = normalizeFormQuestionPrompt(entry.label);
      for (const [existingKey, existing] of merged) {
        if (
          (!entry.fieldKey || !existing.fieldKey) &&
          normalizeFormQuestionPrompt(existing.label) === normalized
        ) {
          merged.delete(existingKey);
          break;
        }
      }
    }
    merged.set(key, entry);
  }
  return [...merged.values()];
}

function selectOwnBrowserAuxiliaryTab(input: {
  before: ApplyFormObservation;
  isPrivateTab: (observation: ApplyFormObservation, tabId: string) => boolean;
  isEmployerBoundTab: (
    observation: ApplyFormObservation,
    tabId: string,
  ) => boolean;
  primaryHasFormWork: boolean;
  auxiliaryTabForms: ReadonlyMap<string, AuxiliaryTabFormState>;
}): AuxiliaryTabFormState | null {
  const {
    before,
    isPrivateTab,
    isEmployerBoundTab,
    primaryHasFormWork,
    auxiliaryTabForms,
  } = input;
  const activeAux = before.tabs?.find((tab) => tab.active && !tab.primary);
  if (activeAux) {
    if (
      isPrivateTab(before, activeAux.id) ||
      !isEmployerBoundTab(before, activeAux.id)
    ) {
      return null;
    }
    const existing = auxiliaryTabForms.get(activeAux.id);
    if (existing) {
      return existing;
    }
    const created = createAuxiliaryTabFormState(activeAux.id);
    resetAuxiliaryTabFormForRouteChange(created, before, false);
    return created;
  }
  if (primaryHasFormWork) return null;
  const openAuxTabIds = new Set(
    (before.tabs ?? []).filter((tab) => !tab.primary).map((tab) => tab.id),
  );
  let best: AuxiliaryTabFormState | null = null;
  for (const state of auxiliaryTabForms.values()) {
    if (!openAuxTabIds.has(state.tabId)) continue;
    if (!state.hasFormWork || !state.lastObservation) continue;
    if (
      isPrivateTab(state.lastObservation, state.tabId) ||
      !isEmployerBoundTab(state.lastObservation, state.tabId)
    ) {
      continue;
    }
    if (!best || state.lastWorkOrder > best.lastWorkOrder) {
      best = state;
    }
  }
  return best;
}

export function promoteAuxiliaryAttachmentForEmployer(
  entry: ApplyAgentResult["attachments"][number],
  tracked: TrackedAttemptedAttachment | undefined,
  fallbackTabPageUrl: string | undefined,
): ApplyAgentResult["attachments"][number] {
  if (tracked?.privateMailbox) {
    return entry;
  }
  const tabPageUrl = tracked?.tabPageUrl ?? fallbackTabPageUrl;
  const tabOrigin =
    tracked?.origin ??
    (tabPageUrl ? (URL.parse(tabPageUrl)?.origin ?? null) : null);
  let fieldKey = entry.fieldKey;
  if (tabPageUrl && fieldKey) {
    const separatorIndex = fieldKey.indexOf("|");
    if (separatorIndex > 0) {
      const keyUrl = fieldKey.slice(0, separatorIndex);
      const keyOrigin = URL.parse(keyUrl)?.origin ?? null;
      if (tabOrigin && keyOrigin !== tabOrigin) {
        fieldKey = `${tabPageUrl}${fieldKey.slice(separatorIndex)}`;
      }
    }
  }
  const nativeControlLabel = tracked?.nativeControlLabel?.trim();
  return {
    ...entry,
    ...(fieldKey ? { fieldKey } : {}),
    ...(nativeControlLabel ? { controlLabel: nativeControlLabel } : {}),
    ...(tabOrigin ? { origin: tabOrigin } : {}),
  };
}

export function collectOwnBrowserAuxiliaryAttachments(input: {
  tabState: AuxiliaryTabFormState;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
}): ApplyAgentResult["attachments"] {
  const { tabState, reviewAttachments, attemptedAttachments } = input;
  const fallbackTabPageUrl = sanitizeUploadPageUrl(
    tabState.lastObservation?.url,
  );
  const liveEntries: ApplyAgentResult["attachments"] = [];
  const liveNormalizedLabels = new Set<string>();
  const liveFieldKeys = new Set<string>();
  for (const [key, entry] of reviewAttachments) {
    const tracked = attemptedAttachments.get(key);
    if (tracked?.auxiliaryTabId !== tabState.tabId) continue;
    const promoted = promoteAuxiliaryAttachmentForEmployer(
      entry,
      tracked,
      fallbackTabPageUrl,
    );
    liveEntries.push(promoted);
    if (promoted.fieldKey) liveFieldKeys.add(promoted.fieldKey);
    const normalizedLabel = normalizeFormQuestionPrompt(promoted.controlLabel);
    if (normalizedLabel) liveNormalizedLabels.add(normalizedLabel);
  }
  const merged = new Map<string, ApplyAgentResult["attachments"][number]>();
  const add = (promoted: ApplyAgentResult["attachments"][number]) => {
    const dedupeKey =
      promoted.fieldKey ??
      `${promoted.controlLabel}|${promoted.documentId ?? promoted.fileName.toLowerCase()}`;
    merged.set(dedupeKey, promoted);
  };
  for (const entry of tabState.preSendReviewSnapshot?.attachments ?? []) {
    const tracked = entry.fieldKey
      ? attemptedAttachments.get(entry.fieldKey)
      : undefined;
    const promoted = promoteAuxiliaryAttachmentForEmployer(
      entry,
      tracked,
      fallbackTabPageUrl,
    );
    const normalizedLabel = normalizeFormQuestionPrompt(promoted.controlLabel);
    const superseded = Boolean(
      (entry.fieldKey &&
        tabState.postSendSupersededAttachmentKeys.has(entry.fieldKey)) ||
      (promoted.fieldKey &&
        tabState.postSendSupersededAttachmentKeys.has(promoted.fieldKey)) ||
      (promoted.documentId &&
        tabState.postSendSupersededDocumentIds.has(promoted.documentId)) ||
      (normalizedLabel &&
        (tabState.postSendSupersededControlLabels.has(normalizedLabel) ||
          liveNormalizedLabels.has(normalizedLabel))) ||
      (promoted.fieldKey && liveFieldKeys.has(promoted.fieldKey)),
    );
    if (superseded) continue;
    add(promoted);
  }
  for (const promoted of liveEntries) {
    add(promoted);
  }
  return [...merged.values()];
}

export function captureOwnBrowserAuxiliaryHandoff(input: {
  activeHandoff?: boolean;
  /** The run ends with the form filled in and nothing asked of the person. */
  finishedForm?: boolean;
  forPerson: readonly ApplyPersonRequest[] | undefined;
  before: ApplyFormObservation;
  isPrivateTab: (observation: ApplyFormObservation, tabId: string) => boolean;
  isEmployerBoundTab: (
    observation: ApplyFormObservation,
    tabId: string,
  ) => boolean;
  primaryHasFormWork: boolean;
  auxiliaryTabForms: ReadonlyMap<string, AuxiliaryTabFormState>;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  isSafeValue: (entry: ApplyAgentResult["filled"][number]) => boolean;
}): OwnBrowserAuxiliaryHandoffSnapshot | null {
  const hasOwnBrowser = Boolean(
    input.forPerson?.some(
      (item) =>
        typeof item !== "string" &&
        "onPage" in item &&
        item.onPage === "own_browser",
    ),
  );
  if (!hasOwnBrowser && !input.activeHandoff && !input.finishedForm)
    return null;
  const selected = selectOwnBrowserAuxiliaryTab({
    before: input.before,
    isPrivateTab: input.isPrivateTab,
    isEmployerBoundTab: input.isEmployerBoundTab,
    primaryHasFormWork: input.primaryHasFormWork,
    auxiliaryTabForms: input.auxiliaryTabForms,
  });
  if (!selected) return null;
  const observation = selected.lastObservation ?? input.before;
  const finalUrl = sanitizeRecordedUrl(observation.url);
  if (!finalUrl) return null;
  const safeCurrent = [...selected.reviewFilled.values()].filter(
    input.isSafeValue,
  );
  const reviewFilled = mergeOwnBrowserFilled({
    current: safeCurrent,
    preSendSnapshotFilled: selected.preSendReviewSnapshot?.filled,
    siteRejectedFilled: selected.siteRejectedFilled,
    postSendClearedFieldKeys: selected.postSendClearedFieldKeys,
    postSendClearedLabels: selected.postSendClearedLabels,
    isSafeValue: input.isSafeValue,
    filterOrigin: observation.origin || URL.parse(finalUrl)?.origin || null,
  });
  const attachments = collectOwnBrowserAuxiliaryAttachments({
    tabState: selected,
    reviewAttachments: input.reviewAttachments,
    attemptedAttachments: input.attemptedAttachments,
  });
  // A page opened beside the form, such as its privacy policy, holds no work.
  if (
    !hasOwnBrowser &&
    !input.activeHandoff &&
    !reviewFilled.length &&
    !attachments.length
  )
    return null;
  return {
    tabId: selected.tabId,
    finalUrl,
    entryUrl: selected.entryUrl,
    observation,
    filled: [...selected.filled],
    reviewFilled,
    observedFieldKeys: [...selected.observedFields],
    attachments,
    postSendClearedFieldKeys: [...selected.postSendClearedFieldKeys],
    postSendClearedLabels: [...selected.postSendClearedLabels],
  };
}

export function buildAuxiliaryHandoffProgress(input: {
  snapshot: OwnBrowserAuxiliaryHandoffSnapshot;
  investigations: NonNullable<ApplicationAttemptProgress["investigations"]>;
  invalidatedUploads: ReadonlyMap<string, ApplicationUploadInvalidation>;
}): ApplicationAttemptProgress | null {
  const { snapshot, investigations, invalidatedUploads } = input;
  const currentPageUrl = sanitizeUploadPageUrl(snapshot.finalUrl);
  if (!currentPageUrl) return null;
  const values = snapshot.reviewFilled.map(({ label, answer }) => ({
    field: label,
    value: answer.value,
  }));
  return redactVerificationData({
    pageUrl: currentPageUrl,
    step: snapshot.observation.step,
    filledFields: [...new Set(values.map(({ field }) => field))],
    filledValues: values,
    ...(investigations.length ? { investigations: [...investigations] } : {}),
    uploadedFiles: snapshot.attachments.map((entry) => ({
      field: entry.controlLabel,
      fileName: entry.fileName,
      ...(entry.documentId === undefined
        ? {}
        : { documentId: entry.documentId }),
    })),
    ...(invalidatedUploads.size
      ? { invalidatedUploadReceipts: [...invalidatedUploads.values()] }
      : {}),
  });
}
