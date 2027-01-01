import {
  isNonApplicationFormNoiseAnswer,
  normalizeFormQuestionPrompt,
  type ApplicationAttemptProgress,
  type ApplicationUploadInvalidation,
  type ApplyPersonRequest,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  redactVerificationData,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import {
  isSameAuxiliaryApplicationRoute,
  sanitizeUploadPageUrl,
} from "./auxiliary-tab-attachments";
import { screenKey } from "./form-replay";
import { questionPrompt } from "./policy-executor";
import { questionLabel } from "./question-text";
import {
  isApplicantAnswerControl,
  isBackingChoiceControl,
  observedControlValue,
} from "./step-receipts";
import type {
  ApplyAgentResult,
  ApplyFormControl,
  ApplyFormObservation,
} from "./types";
import type { TrackedAttemptedAttachment } from "./attachments/tracked-attachment";

const SESSION_SUBSTEP_PATH_RE =
  /\/apply\/(?:cv|resume|upload|documents?|questions?|profile|personal|experience|education|review|summary|confirm|verify|submit|step(?:[-_/]?\d+)?)(?:\/|$)|\/verify\/?$/iu;

const WEBMAIL_ROUTE_PATH_RE =
  /(?:^|\/)(?:compose|inbox|webmail|mail|mailboxes?|owa|zimbra|roundcube|squirrelmail|fastmail|protonmail)(?:\/|$)/iu;

const EMAIL_COMPOSE_FIELD_LABEL_RE =
  /^(?:to|cc|bcc|from|reply[- ]?to|recipients?|(?:add\s+a\s+)?subject(?:\s+line)?|message(?:\s+body)?|body|email\s+body|(?:type|write|enter)\s+(?:your\s+)?(?:message|email)(?:\s+here)?|compose(?:\s+(?:email|message))?)$/iu;

const APPLICANT_IDENTITY_OR_ROLE_FIELD_RE =
  /\b(?:first\s+name|last\s+name|full\s+name|surname|given\s+name|family\s+name|email(?:\s+address)?|e-mail|phone(?:\s+number)?|mobile|telephone|linkedin|github|portfolio|resume|curriculum\s+vitae|\bcv\b|work\s+authorization|sponsorship|salary|compensation|notice\s+period|years?\s+of\s+experience|current\s+location|country\s+of\s+residence)\b/iu;

function cleanLeafLabel(label: string): string {
  const leaf =
    label
      .split(/\s+—\s+/u)
      .at(-1)
      ?.trim() ?? label.trim();
  return leaf.replace(/[\s*:?!.…]+$/gu, "").trim();
}

function isEmailComposeLabel(label: string): boolean {
  const cleaned = cleanLeafLabel(label);
  return Boolean(cleaned && EMAIL_COMPOSE_FIELD_LABEL_RE.test(cleaned));
}

/**
 * True when a URL looks like a webmail/mailbox surface (either a recognized
 * mailbox host or a custom-domain `/compose`, `/inbox`, `/webmail`, `/owa` route).
 */
export function isLikelyWebmailUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  if (isVerificationMailboxUrl(rawUrl)) return true;
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  return (
    WEBMAIL_ROUTE_PATH_RE.test(parsed.pathname) ||
    /^#(?:inbox|compose|sent|drafts)(?:[/?]|$)/iu.test(parsed.hash)
  );
}

/**
 * True when the observed page controls look like an email compose window
 * (e.g. `To`/`Recipients`/`Cc`/`Bcc` or `Subject`/`Add a subject` paired with
 * a message body control, even on an unknown custom-domain webmail host).
 */
export function isLikelyEmailComposeObservation(
  observation: ApplyFormObservation | null | undefined,
): boolean {
  if (!observation) return false;
  const labels = observation.controls
    .filter((control) => control.visible && !control.disabled)
    .map((control) =>
      cleanLeafLabel(control.label || control.placeholder || ""),
    );
  const hasRecipient = labels.some((label) =>
    /^(?:to|cc|bcc|recipients?)$/iu.test(label),
  );
  const hasSubject = labels.some((label) =>
    /^(?:add\s+a\s+)?subject(?:\s+line)?$/iu.test(label),
  );
  const hasMessageBody = labels.some((label) =>
    /^(?:message(?:\s+body)?|body|email\s+body|(?:type|write|enter)\s+(?:your\s+)?(?:message|email)(?:\s+here)?|compose(?:\s+(?:email|message))?)$/iu.test(
      label,
    ),
  );
  return (
    (hasRecipient && (hasSubject || hasMessageBody)) ||
    (hasSubject && hasMessageBody)
  );
}

/**
 * True when an unbound non-private auxiliary tab holds genuine employer
 * application form work (e.g. a careers/ATS form opened via `open_tab` after
 * hitting an aggregator paywall), rather than a custom-domain webmail compose
 * window.
 */
export function hasApplicantEmployerFormWork(
  observation: ApplyFormObservation | null | undefined,
  tabState: AuxiliaryTabFormState | undefined,
  options?: { hasUploadedAttachment?: boolean | undefined },
): boolean {
  if (!observation?.url || !tabState) return false;
  const parsed = URL.parse(observation.url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return false;
  if (isLikelyWebmailUrl(observation.url)) return false;
  if (isLikelyEmailComposeObservation(observation)) return false;

  const allEntries = [...tabState.filled, ...tabState.reviewFilled.values()];
  // If any filled/observed entry on this unbound tab is an email compose header
  // (e.g. Subject / To / Message body), treat the tab as webmail, not an ATS.
  if (allEntries.some((entry) => isEmailComposeLabel(entry.label))) {
    return false;
  }

  const hasApplicantSignal = (
    entry: ApplyAgentResult["filled"][number],
  ): boolean =>
    entry.questionKind !== "other" ||
    entry.answer.sourceId.startsWith("profile.") ||
    entry.answer.sourceId.startsWith("answerLibrary.") ||
    entry.answer.sourceId.startsWith("contactFacts.") ||
    entry.answer.sourceId.startsWith("phoneFacts.") ||
    entry.answer.sourceId.startsWith("postalAddress.") ||
    entry.answer.sourceId.startsWith("location.") ||
    entry.answer.sourceId.startsWith("preferences.") ||
    APPLICANT_IDENTITY_OR_ROLE_FIELD_RE.test(cleanLeafLabel(entry.label));

  if (allEntries.some(hasApplicantSignal)) return true;
  if (options?.hasUploadedAttachment) return true;
  return false;
}

export function isSessionSubStepUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return Boolean(parsed && SESSION_SUBSTEP_PATH_RE.test(parsed.pathname));
}

function addNonMailboxUrlAndOrigin(
  target: Set<string>,
  rawUrl: string | null | undefined,
): void {
  const cleaned = sanitizeRecordedUrl(rawUrl);
  if (!cleaned || isVerificationMailboxUrl(cleaned)) return;
  const parsed = URL.parse(cleaned);
  if (!parsed) return;
  target.add(parsed.origin);
  target.add(`${parsed.origin}${parsed.pathname}`);
}

export function collectObservedEmployerUrls(
  target: Set<string>,
  input: {
    observation?: ApplyFormObservation | null | undefined;
    urls?: readonly (string | null | undefined)[] | undefined;
    texts?: readonly (string | null | undefined)[] | undefined;
  },
): void {
  for (const raw of input.urls ?? []) {
    addNonMailboxUrlAndOrigin(target, raw);
  }
  const obs = input.observation;
  if (obs) {
    addNonMailboxUrlAndOrigin(target, obs.url);
    for (const link of obs.links) addNonMailboxUrlAndOrigin(target, link.href);
    for (const tab of obs.openedTabs)
      addNonMailboxUrlAndOrigin(target, tab.url);
    const body = obs.bodyTextForQuestions ?? obs.bodyTextExcerpt;
    if (body) {
      for (const match of body.match(/https?:\/\/[^\s"'<>\\`)\]]+/giu) ?? []) {
        addNonMailboxUrlAndOrigin(target, match);
      }
    }
  }
  for (const text of input.texts ?? []) {
    if (!text) continue;
    for (const match of text.match(/https?:\/\/[^\s"'<>\\`)\]]+/giu) ?? []) {
      addNonMailboxUrlAndOrigin(target, match);
    }
  }
}

export function isKnownEmployerUrl(
  observedUrls: ReadonlySet<string>,
  rawUrl: string | null | undefined,
): boolean {
  const cleaned = sanitizeRecordedUrl(rawUrl);
  if (!cleaned || isVerificationMailboxUrl(cleaned)) return false;
  const parsed = URL.parse(cleaned);
  if (!parsed) return false;
  return (
    observedUrls.has(parsed.origin) ||
    observedUrls.has(`${parsed.origin}${parsed.pathname}`)
  );
}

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

export function createReviewFormBucket(): ReviewFormBucket {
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

export function resetAuxiliaryTabFormForRouteChange(
  tabState: AuxiliaryTabFormState,
  next: ApplyFormObservation,
  lockedForSend: boolean,
): void {
  const nextOrigin = next.origin || URL.parse(next.url ?? "")?.origin || null;
  const sanitizedNextUrl = sanitizeRecordedUrl(next.url);
  const originChanged = Boolean(
    tabState.lastOrigin && nextOrigin && tabState.lastOrigin !== nextOrigin,
  );
  const postingRouteChanged = Boolean(
    !originChanged &&
    tabState.lastRouteUrl &&
    sanitizedNextUrl &&
    !isSameAuxiliaryApplicationRoute(tabState.lastRouteUrl, sanitizedNextUrl),
  );
  if (!lockedForSend && (originChanged || postingRouteChanged)) {
    tabState.reviewFilled.clear();
    tabState.reviewLabels.clear();
    tabState.observedFields.clear();
    tabState.siteRejectedFilled.clear();
    tabState.postSendClearedFieldKeys.clear();
    tabState.postSendClearedLabels.clear();
    tabState.fieldOwners.clear();
    tabState.filled.length = 0;
    tabState.preSendReviewSnapshot = null;
    tabState.postSendSupersededAttachmentKeys.clear();
    tabState.postSendSupersededControlLabels.clear();
    tabState.postSendSupersededDocumentIds.clear();
    tabState.fileInputObserved = false;
    tabState.fileInputRoutes?.clear();
    tabState.uploadsAttempted = 0;
    tabState.entryUrl = null;
    tabState.hasFormWork = false;
  }
  tabState.lastObservation = next;
  if (nextOrigin) {
    tabState.lastOrigin = nextOrigin;
  }
  if (sanitizedNextUrl) {
    tabState.lastRouteUrl = sanitizedNextUrl;
    if (!tabState.entryUrl && !isSessionSubStepUrl(sanitizedNextUrl)) {
      tabState.entryUrl = sanitizedNextUrl;
    }
  }
}

export function recordAuxiliaryPostSendAttachmentInvalidation(
  tabState: AuxiliaryTabFormState,
  input: {
    fieldKey?: string | undefined;
    controlLabel?: string | undefined;
    documentId?: string | undefined;
  },
): void {
  if (!tabState.preSendReviewSnapshot) return;
  if (input.fieldKey) {
    tabState.postSendSupersededAttachmentKeys.add(input.fieldKey);
  }
  const normalizedLabel = input.controlLabel
    ? normalizeFormQuestionPrompt(input.controlLabel)
    : "";
  if (normalizedLabel) {
    tabState.postSendSupersededControlLabels.add(normalizedLabel);
  }
  if (input.documentId) {
    tabState.postSendSupersededDocumentIds.add(input.documentId);
  }
}

export function supersedeAuxiliarySlotOnUpload(input: {
  tabState: AuxiliaryTabFormState;
  tabId: string;
  fieldKey: string;
  controlLabel: string;
  controlKey?: string | undefined;
  controlRef?: string | undefined;
  frame: string;
  previousDocumentId?: string | undefined;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, unknown>;
}): void {
  const {
    tabState,
    tabId,
    fieldKey,
    controlLabel,
    controlKey,
    controlRef,
    frame,
    previousDocumentId,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
  } = input;
  recordAuxiliaryPostSendAttachmentInvalidation(tabState, {
    fieldKey,
    controlLabel,
    documentId: previousDocumentId,
  });
  const uploadedLabel = normalizeFormQuestionPrompt(controlLabel);
  for (const [otherKey, other] of [...attemptedAttachments]) {
    if (otherKey === fieldKey || other.auxiliaryTabId !== tabId) continue;
    const sameControlSlot = Boolean(
      (controlKey && other.controlKey === controlKey) ||
      (controlRef && other.ref === controlRef && other.frame === frame) ||
      (uploadedLabel &&
        normalizeFormQuestionPrompt(
          other.nativeControlLabel ?? other.entry.controlLabel,
        ) === uploadedLabel),
    );
    if (!sameControlSlot) continue;
    recordAuxiliaryPostSendAttachmentInvalidation(tabState, {
      fieldKey: otherKey,
      controlLabel: other.nativeControlLabel ?? other.entry.controlLabel,
      documentId: other.entry.documentId,
    });
    attemptedAttachments.delete(otherKey);
    reviewAttachments.delete(otherKey);
    retainedAttachmentsSeen.delete(otherKey);
  }
}

function collapsedPanelField(page: ApplyFormObservation, c: ApplyFormControl) {
  return (
    (page.step.index !== null || page.step.label) &&
    !c.visible &&
    c.visibility?.cssHidden &&
    c.visibility.zeroSize
  );
}

function mountedControl(page: ApplyFormObservation, c: ApplyFormControl) {
  return JSON.stringify([
    page.url?.split(/[?#]/u)[0],
    c.frame,
    c.scopeKey ?? c.formIndex,
    c.kind,
    c.nativeIdentity,
    c.ref,
  ]);
}

export function reconcileReviewFormBucket(input: {
  bucket: ReviewFormBucket;
  next: ApplyFormObservation;
  sendingForm?: {
    url: string | undefined;
    formIndex: number | undefined;
    frame: string;
    scopeKey?: string | undefined;
  } | null;
  fieldKeyFor: (
    observation: ApplyFormObservation,
    control: ApplyFormControl,
  ) => string;
  reviewLabel: (control: ApplyFormControl) => string;
  missingChoiceQuestion: (control: ApplyFormControl) => boolean;
  isPrivateReviewValue: (
    value: string,
    fieldLabel?: string,
    isCodeField?: boolean,
  ) => boolean;
  safePageUrl: (url: string | null | undefined) => string | null;
  nowIso: () => string;
}): void {
  const {
    bucket,
    next,
    sendingForm,
    fieldKeyFor,
    reviewLabel,
    missingChoiceQuestion,
    isPrivateReviewValue,
    safePageUrl,
    nowIso,
  } = input;
  const backingRefs = new Set(
    next.controls
      .filter((control) => isBackingChoiceControl(control, next.controls))
      .map((control) => control.ref),
  );
  if (backingRefs.size) {
    const screen = `${screenKey(next)}|`;
    for (const [key, entry] of bucket.reviewFilled) {
      if (key.startsWith(screen) && backingRefs.has(entry.ref)) {
        bucket.reviewFilled.delete(key);
      }
    }
  }
  const recordsControl = (c: ApplyFormObservation["controls"][number]) =>
    isApplicantAnswerControl(c) &&
    !backingRefs.has(c.ref) &&
    (!sendingForm ||
      (next.url?.split(/[?#]/u)[0] === sendingForm.url &&
        (!sendingForm.scopeKey || c.scopeKey === sendingForm.scopeKey) &&
        (sendingForm.formIndex === undefined ||
          (c.formIndex === sendingForm.formIndex &&
            JSON.stringify(c.frame) === sendingForm.frame))));
  for (const c of next.controls) {
    if (c.kind !== "file" || !recordsControl(c)) continue;
    const fieldKey = fieldKeyFor(next, c);
    if (!bucket.fieldOwners.has(fieldKey)) {
      bucket.fieldOwners.set(fieldKey, {
        formIndex: c.formIndex,
        scopeKey: c.scopeKey,
        frame: JSON.stringify(c.frame),
        frameOrigin: c.frame?.origin ?? null,
        nativeIdentity: c.nativeIdentity,
        label: normalizeFormQuestionPrompt(questionPrompt(c)),
        kind: c.kind,
      });
    }
  }
  const controls = next.controls
    .filter(
      (control) =>
        recordsControl(control) &&
        !control.visibility?.ariaHidden &&
        (control.visible || !!questionLabel(control, "")),
    )
    .map((control) => ({ control, fieldKey: fieldKeyFor(next, control) }))
    .filter(({ control, fieldKey }) => {
      // A wizard can keep every panel mounted. A collapsed panel's values
      // belong to its own step. Keep readback for fields already seen here,
      // including controls the employer collapses after a choice.
      if (
        collapsedPanelField(next, control) &&
        !bucket.fieldOwners.has(fieldKey)
      )
        return false;
      return !!reviewLabel(control) || bucket.reviewLabels.has(fieldKey);
    });
  // A batch can reach a later panel before navigation. Move that write to
  // its displayed step, retaining its original source. Forget the association
  // on unmount so a later form reusing a ref gets a separate record.
  const early = bucket.collapsedWrites;
  if (early?.size) {
    const mounted = new Set(next.controls.map((c) => mountedControl(next, c)));
    for (const id of early.keys()) if (!mounted.has(id)) early.delete(id);
    for (const { control, fieldKey } of controls) {
      if (!control.visible) continue;
      const id = mountedControl(next, control);
      const from = early.get(id);
      if (!from) continue;
      early.delete(id);
      const write = bucket.reviewFilled.get(from);
      if (!write || from === fieldKey) continue;
      bucket.reviewFilled.delete(from);
      bucket.reviewFilled.set(fieldKey, { ...write, fieldKey });
    }
  }
  const currentScreenPrefix = `${screenKey(next)}|`;
  const currentFieldKeys = new Set(controls.map(({ fieldKey }) => fieldKey));
  const checkedFields = new Set(
    controls
      .filter(({ control }) => control.checked)
      .map(({ fieldKey }) => fieldKey),
  );
  const evictStaleSameScreenKeys = (activeFieldKey: string, label: string) => {
    const normalized = normalizeFormQuestionPrompt(label);
    if (!normalized) return;
    for (const [staleKey, staleEntry] of bucket.reviewFilled) {
      if (staleKey === activeFieldKey) continue;
      if (!staleKey.startsWith(currentScreenPrefix)) continue;
      if (currentFieldKeys.has(staleKey)) continue;
      if (normalizeFormQuestionPrompt(staleEntry.label) === normalized) {
        bucket.reviewFilled.delete(staleKey);
      }
    }
  };
  for (const { control: c, fieldKey } of controls) {
    bucket.fieldOwners.set(fieldKey, {
      formIndex: c.formIndex,
      scopeKey: c.scopeKey,
      frame: JSON.stringify(c.frame),
      frameOrigin: c.frame?.origin ?? null,
      nativeIdentity: c.nativeIdentity,
      label: normalizeFormQuestionPrompt(questionPrompt(c)),
      kind: c.kind,
    });
    bucket.observedFields.add(fieldKey);
  }
  for (const { control, fieldKey } of controls) {
    if (control.kind === "file") continue;
    if (
      reviewLabel(control) &&
      !(missingChoiceQuestion(control) && bucket.reviewLabels.has(fieldKey))
    ) {
      bucket.reviewLabels.set(fieldKey, questionPrompt(control));
    }
    if (control.kind === "checkbox" || control.kind === "radio") {
      if (!control.checked) {
        if (
          control.visible &&
          !checkedFields.has(fieldKey) &&
          bucket.reviewFilled.get(fieldKey)?.answer.value !== "No"
        ) {
          bucket.reviewFilled.delete(fieldKey);
        }
        continue;
      }
    } else if (
      !control.answered ||
      control.valueReadability === "opaque" ||
      control.valueReadability === "unreadable"
    ) {
      if (control.visible) bucket.reviewFilled.delete(fieldKey);
      continue;
    }
    const value = observedControlValue(control, next.controls);
    const label = bucket.reviewLabels.get(fieldKey) ?? questionPrompt(control);
    if (
      isPrivateReviewValue(
        value,
        label,
        control.credentialRole === "one_time_code" ||
          control.credentialRole === "password",
      )
    ) {
      bucket.reviewFilled.delete(fieldKey);
      continue;
    }
    const existing = bucket.reviewFilled.get(fieldKey);
    evictStaleSameScreenKeys(fieldKey, label);
    if (existing?.answer.value === value) {
      bucket.reviewFilled.set(fieldKey, {
        ...existing,
        ref: control.ref,
        label,
      });
      continue;
    }
    bucket.reviewFilled.set(fieldKey, {
      fieldKey,
      ref: control.ref,
      label,
      control: control.kind,
      questionKind: control.questionKind,
      at: nowIso(),
      answer: {
        value,
        kind: control.questionKind,
        sourceId: `observed.${control.ref}`,
        sourceKind: "observed",
        provenanceLabel: "shown on the form",
        groundedIn: [],
      },
    });
  }
  const REVIEW_SUMMARY_STEP_RE =
    /\b(?:review(?:\s+(?:and|&)\s+submit|\s+your\s+application|\s+application)?|summary|confirm(?:ation)?)\b/iu;
  const allowNewSummaryEntries =
    (next.step.index ?? 0) >= 2 ||
    Boolean(next.step.label && REVIEW_SUMMARY_STEP_RE.test(next.step.label)) ||
    Boolean(next.title && REVIEW_SUMMARY_STEP_RE.test(next.title)) ||
    next.headings.some((heading) => REVIEW_SUMMARY_STEP_RE.test(heading.text));
  for (const [index, row] of (sendingForm || !allowNewSummaryEntries
    ? []
    : (next.summaryRows ?? [])
  ).entries()) {
    if (isPrivateReviewValue(row.value, row.label)) continue;
    const label = normalizeFormQuestionPrompt(row.label);
    const peers = [...bucket.reviewFilled.values()].filter(
      (entry) =>
        normalizeFormQuestionPrompt(entry.label) === label ||
        normalizeFormQuestionPrompt(entry.label.split(" — ").at(-1) ?? "") ===
          label,
    );
    const matched = peers.length === 1 ? peers[0] : undefined;
    if (matched?.answer.value === row.value) continue;
    const fieldKey =
      matched?.fieldKey ?? `${safePageUrl(next.url)}|summary:${label}`;
    bucket.reviewFilled.set(fieldKey, {
      fieldKey,
      ref: `summary_${index}`,
      label: row.label,
      questionKind: "other",
      at: nowIso(),
      answer: {
        value: row.value,
        kind: "other",
        sourceId: `observed.summary_${index}`,
        sourceKind: "observed",
        provenanceLabel: "shown in the form summary",
        groundedIn: [],
      },
    });
  }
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

export function selectOwnBrowserAuxiliaryTab(input: {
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
  if (!hasOwnBrowser && !input.activeHandoff) return null;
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
