import type { ApplicationAttachmentReceipt } from "@nestor/contracts";
import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import {
  countPositiveNonEditableFileMentionsBySurface,
  fileNameMatchesInText,
  textShowsFileNamePositively,
  type ObservedAttachmentLifecycle,
  type PositiveFileMentionCounts,
} from "./form-facts";
import type {
  ApplyAgentResult,
  ApplyFormControl,
  ApplyFormObservation,
} from "./types";

export interface AuxiliaryAttachmentReceiptMeta {
  fieldKey: string;
  controlLabel: string;
  receiptOrigin?: string | undefined;
  receiptPageUrl?: string | undefined;
  preserveControlLabel?: true;
}

export interface AuxiliaryTrackedAttachment {
  entry: ApplyAgentResult["attachments"][number];
  auxiliaryTabId?: string | undefined;
  controlKey?: string | undefined;
  baselineChipCount?: number | undefined;
  baselineChipCounts?: PositiveFileMentionCounts | undefined;
  sawVisibleEvidence?: boolean | undefined;
  nativeControlLabel?: string | undefined;
}

const POSTING_ID_QUERY_KEY_RE =
  /^(?:id|gh_jid|jid|job[_-]?id|job[_-]?listing(?:[_-]?id)?|listing[_-]?id|req(?:uisition)?(?:[_-]?id)?|posting(?:[_-]?id)?|position(?:[_-]?id)?|role(?:[_-]?id)?|opening(?:[_-]?id)?|vacancy(?:[_-]?id)?)$/iu;

const EXPLICIT_POSTING_ID_QUERY_KEY_RE =
  /^(?:gh_jid|jid|job[_-]?id|job[_-]?listing(?:[_-]?id)?|listing[_-]?id|req(?:uisition)?(?:[_-]?id)?|posting(?:[_-]?id)?|position(?:[_-]?id)?|role(?:[_-]?id)?|opening(?:[_-]?id)?|vacancy(?:[_-]?id)?)$/iu;

const WIZARD_STEP_SEGMENT_RE =
  /^(?:apply(?:[-_]?(?:methods?|manually))?|application(?:[-_]?(?:methods?|questions?))?|methods?|register|registration|sign[-_]?(?:up|in)|log[-_]?in|account|cv|resume|upload|parse|import|autofill|documents?|questions?|questionnaire|screening(?:[-_]?questions?)?|preliminary[-_]?questions?|additional[-_]?questions?|profile|candidate[-_]?profile|submit[-_]?profile|personal(?:[-_]?info(?:rmation)?)?|experience|work[-_]?history|background|education|review(?:[-_]?and[-_]?submit)?|summary|confirm(?:ation|ed)?|verify|submit(?:ted)?|complete(?:d)?|success|finish(?:ed)?|done|thank[-_]?you|thanks|step[-_]?\d*|new|form|start|details|additional|eeo|voluntary(?:[-_]?self[-_]?id(?:entification)?)?|self[-_]?id(?:entification)?|consent|disclosures?|acknowledg(?:e)?ments?|legal|privacy|attachments?)$/iu;

/**
 * Determine whether two URLs on an auxiliary tab belong to the same
 * application/posting route (allowing wizard step changes under the same
 * posting while rejecting moves to a different posting path or query ID).
 */
export function isSameAuxiliaryApplicationRoute(
  firstUrl: string | null | undefined,
  secondUrl: string | null | undefined,
): boolean {
  const a = URL.parse(firstUrl ?? "");
  const b = URL.parse(secondUrl ?? "");
  if (!a || !b || a.origin !== b.origin) return false;
  const postingParams = (url: URL) => {
    const out = new Map<string, string>();
    for (const [key, value] of url.searchParams.entries()) {
      const normalized = key.trim().toLowerCase();
      if (POSTING_ID_QUERY_KEY_RE.test(normalized) && value.trim()) {
        out.set(normalized, value.trim());
      }
    }
    return out;
  };
  const paramsA = postingParams(a);
  const paramsB = postingParams(b);
  let sharedExplicitPostingId = false;
  for (const [key, valA] of paramsA) {
    const valB = paramsB.get(key);
    if (valB !== undefined && valB !== valA) return false;
    if (
      valB === valA &&
      EXPLICIT_POSTING_ID_QUERY_KEY_RE.test(key) &&
      /\d/u.test(valA)
    ) {
      sharedExplicitPostingId = true;
    }
  }
  const pathA = a.pathname.replace(/\/+$/u, "") || "/";
  const pathB = b.pathname.replace(/\/+$/u, "") || "/";
  if (pathA === pathB) {
    if (paramsA.size !== paramsB.size) {
      for (const [key, val] of paramsA) {
        if (paramsB.get(key) !== val) return false;
      }
      for (const [key, val] of paramsB) {
        if (paramsA.get(key) !== val) return false;
      }
    }
    return true;
  }
  const idsA: string[] = pathA.match(/\d{3,}/gu) ?? [];
  const idsB: string[] = pathB.match(/\d{3,}/gu) ?? [];
  if (
    idsA.length > 0 &&
    idsB.length > 0 &&
    !idsA.some((id) => idsB.includes(id))
  ) {
    return false;
  }
  if (sharedExplicitPostingId) {
    const parentOf = (pathname: string) =>
      pathname.toLowerCase().split("/").filter(Boolean).slice(0, -1).join("/");
    if (parentOf(pathA) === parentOf(pathB)) {
      return true;
    }
  }
  const postingBase = (pathname: string) => {
    const segments = pathname.split("/").filter(Boolean);
    while (segments.length > 0) {
      const last = segments[segments.length - 1] ?? "";
      if (WIZARD_STEP_SEGMENT_RE.test(last)) {
        segments.pop();
        continue;
      }
      if (
        /^\d+$/u.test(last) &&
        segments.length >= 2 &&
        /^(?:step|page)$/iu.test(segments[segments.length - 2] ?? "")
      ) {
        segments.pop();
        segments.pop();
        continue;
      }
      break;
    }
    return segments.join("/").toLowerCase();
  };
  return postingBase(pathA) === postingBase(pathB);
}

export function sanitizeUploadPageUrl(
  rawUrl: string | null | undefined,
): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return undefined;
  }
}

/**
 * Resolve tab-scoped privacy and durable receipt isolation for an auxiliary
 * tab. Known mailbox URLs and tabs previously marked private stay private
 * across redirects; auxiliary tabs whose origin differs from the primary
 * application URL also isolate durable receipts so unknown webmail hosts and
 * raw DOM labels cannot leak into persisted progress or upload receipts.
 */
export function resolveAuxiliaryTabPrivacy(input: {
  observation: ApplyFormObservation;
  tabId: string;
  privateAuxiliaryTabs: ReadonlySet<string>;
  primaryCandidateUrls: readonly (string | null | undefined)[];
}): {
  privateMailbox: boolean;
  primaryUrl: string | undefined;
  isolateReceipt: boolean;
} {
  const privateMailbox =
    isVerificationMailboxUrl(input.observation.url) ||
    input.privateAuxiliaryTabs.has(input.tabId);
  const primaryUrl = input.primaryCandidateUrls.find((url): url is string =>
    Boolean(url && !isVerificationMailboxUrl(url)),
  );
  const primaryOrigin = primaryUrl
    ? (URL.parse(primaryUrl)?.origin ?? null)
    : null;
  const isolateReceipt =
    privateMailbox ||
    !primaryOrigin ||
    input.observation.origin !== primaryOrigin;
  return { privateMailbox, primaryUrl, isolateReceipt };
}

/**
 * Build durable attachment metadata for an upload in an auxiliary tab.
 * Private mailbox tabs and auxiliary tabs whose origin differs from the
 * primary application keep auxiliary URLs and DOM labels out of durable
 * records by anchoring receipts to the primary application URL and a generic
 * control label. Every auxiliary upload gets a per-document/file slot suffix
 * so sequential uploads on a reused chooser stay tracked independently.
 */
export function buildAuxiliaryAttachmentReceiptMeta(input: {
  isolateReceipt: boolean;
  privateMailbox: boolean;
  primaryUrl: string | null | undefined;
  fallbackFieldKey: string;
  fallbackControlLabel: string;
  controlRef: string | undefined;
  documentId?: string | undefined;
  fileName?: string | undefined;
  tabOrigin: string | null;
  tabUrl: string | null | undefined;
}): AuxiliaryAttachmentReceiptMeta {
  const itemSuffix =
    input.documentId || input.fileName
      ? `:${input.documentId ?? input.fileName}`
      : "";
  if (!input.isolateReceipt) {
    const receiptPageUrl = sanitizeUploadPageUrl(input.tabUrl);
    const parts = input.fallbackFieldKey.split("|");
    const fieldKey =
      itemSuffix && parts.length >= 4
        ? `${parts.slice(0, 3).join("|")}${itemSuffix}|${parts.slice(3).join("|")}`
        : `${input.fallbackFieldKey}${itemSuffix}`;
    return {
      fieldKey,
      controlLabel: input.fallbackControlLabel,
      ...(input.tabOrigin ? { receiptOrigin: input.tabOrigin } : {}),
      ...(receiptPageUrl ? { receiptPageUrl } : {}),
    };
  }
  const receiptPageUrl = sanitizeUploadPageUrl(input.primaryUrl);
  const receiptOrigin = receiptPageUrl
    ? (URL.parse(receiptPageUrl)?.origin ?? undefined)
    : undefined;
  const controlLabel = input.privateMailbox
    ? "Email attachment"
    : "Auxiliary tab attachment";
  const scope = receiptPageUrl ?? "auxiliary-tab";
  const baseSlot = input.controlRef ? `file:${input.controlRef}` : "file:0";
  return {
    fieldKey: `${scope}||auxiliary-attachment:${baseSlot}${itemSuffix}|${controlLabel}`,
    controlLabel,
    ...(receiptOrigin ? { receiptOrigin } : {}),
    ...(receiptPageUrl ? { receiptPageUrl } : {}),
    preserveControlLabel: true,
  };
}

/**
 * Build a privacy-safe pre-send snapshot when submitting from an auxiliary tab
 * (such as webmail compose) so verified PDF attachments are persisted before
 * dispatch without leaking auxiliary/mailbox URLs, headings, or email body fields.
 */
export function buildAuxiliarySendPrePressSnapshot(input: {
  isolateReceipt: boolean;
  prePressUrl: string | null | undefined;
  primaryCandidateUrls: readonly (string | null | undefined)[];
  attachments: ApplyAgentResult["attachments"];
  attachmentReceipt?: ApplicationAttachmentReceipt | undefined;
}):
  | {
      observation: {
        pageUrl: string;
        headings: string[];
        step: { label: null; index: null; total: null };
        answeredFields: string[];
        missingRequiredFields: string[];
        invalidFields: string[];
      };
      review: {
        reviewFilled: ApplyAgentResult["filled"];
        reviewAttachments: ApplyAgentResult["attachments"];
        reviewObservedFieldKeys: string[];
        attachmentReceipt?: ApplicationAttachmentReceipt;
      };
    }
  | undefined {
  if (!input.attachments.length) return undefined;
  const candidate = input.isolateReceipt
    ? input.primaryCandidateUrls.find(
        (url) => url && !isVerificationMailboxUrl(url),
      )
    : input.prePressUrl;
  const parsed = URL.parse(candidate ?? "");
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
    return undefined;
  }
  return {
    observation: {
      pageUrl: parsed.origin + parsed.pathname,
      headings: [],
      step: { label: null, index: null, total: null },
      answeredFields: [],
      missingRequiredFields: [],
      invalidFields: [],
    },
    review: {
      reviewFilled: [],
      reviewAttachments: input.attachments,
      reviewObservedFieldKeys: [],
      ...(input.attachmentReceipt
        ? { attachmentReceipt: input.attachmentReceipt }
        : {}),
    },
  };
}

/**
 * Evaluate live retention evidence for a single uploaded file inside an
 * auxiliary tab (such as webmail compose). Excludes editable message body text
 * and pre-existing inbox mentions via `baselineChipCount`, accepts visible
 * chips even when network upload state is `unconfirmed`, and stops trusting
 * historical `network === "accepted"` once previously visible evidence vanishes.
 */
export function observedAuxiliaryAttachmentLifecycle(
  observation: ApplyFormObservation,
  attempt: AuxiliaryTrackedAttachment,
  control: ApplyFormControl | undefined,
  otherOwnedControlKeys?: ReadonlySet<string>,
): ObservedAttachmentLifecycle {
  const fileName = attempt.entry.fileName;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const controlMatchesFile = (candidate: ApplyFormControl) =>
    candidate.kind === "file" &&
    (sameName(candidate.upload?.fileName) ||
      candidate.upload?.inputFiles?.some((file) => sameName(file.name)) ||
      sameName(candidate.upload?.selectedFileName));
  const fallbackCandidates =
    control || attempt.controlKey
      ? []
      : observation.controls.filter(
          (candidate) =>
            controlMatchesFile(candidate) &&
            !(
              candidate.fileControlKey &&
              otherOwnedControlKeys?.has(candidate.fileControlKey)
            ),
        );
  const effectiveControl =
    control ??
    (fallbackCandidates.length === 1 ? fallbackCandidates[0] : undefined);
  const upload = effectiveControl?.upload;
  const ambiguousSameNameInOtherControl = Boolean(
    !effectiveControl &&
    observation.controls.some(
      (candidate) =>
        controlMatchesFile(candidate) &&
        ((attempt.controlKey !== undefined &&
          candidate.fileControlKey !== attempt.controlKey) ||
          (candidate.fileControlKey !== undefined &&
            otherOwnedControlKeys?.has(candidate.fileControlKey))),
    ),
  );
  const networkForFile =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    (ambiguousSameNameInOtherControl
      ? undefined
      : observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
          ?.network);
  const errorTargetsOtherFile = Boolean(
    (upload?.selectedFileName && !sameName(upload.selectedFileName)) ||
    (upload?.fileName && !sameName(upload.fileName)),
  );
  const controlErrorForFile =
    Boolean(upload?.ariaInvalid || upload?.error) && !errorTargetsOtherFile;
  const validationErrorForFile = observation.validationErrors.some((error) =>
    fileNameMatchesInText(error, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
    }),
  );
  if (
    networkForFile === "rejected" ||
    controlErrorForFile ||
    validationErrorForFile
  ) {
    return {
      state: "rejected",
      presentInControl: false,
      uploadStatus: "rejected",
      ...(controlErrorForFile && upload?.error ? { error: upload.error } : {}),
    };
  }
  if (networkForFile === "pending") {
    return {
      state: "unconfirmed",
      presentInControl: true,
      uploadStatus: "pending",
    };
  }
  const inInput = Boolean(
    sameName(upload?.fileName) ||
    upload?.inputFiles?.some((file) => sameName(file.name)),
  );
  const inNearby = Boolean(
    upload &&
    textShowsFileNamePositively(
      `${upload.described}\n${upload.nearby}`,
      fileName,
      {
        excludeInProgress: true,
        allowTruncated: true,
        allowServerRenamed: true,
      },
    ),
  );
  const chipCounts = countPositiveNonEditableFileMentionsBySurface(
    observation,
    fileName,
    { allowTruncated: true, allowServerRenamed: true },
  );
  const baseline = attempt.baselineChipCounts;
  const chipVisible = baseline
    ? chipCounts.body > baseline.body ||
      chipCounts.actions > baseline.actions ||
      chipCounts.links > baseline.links ||
      chipCounts.clickables > baseline.clickables ||
      chipCounts.summaryRows > baseline.summaryRows
    : chipCounts.max > (attempt.baselineChipCount ?? 0);
  const replacedInInput =
    Boolean(upload?.fileName && !sameName(upload.fileName)) ||
    Boolean(
      upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)),
    );
  if (chipVisible || inNearby || inInput) {
    attempt.sawVisibleEvidence = true;
  }
  if (chipVisible || inNearby) {
    return {
      state: "retained",
      presentInControl: true,
      uploadStatus: null,
    };
  }
  if (inInput) {
    if (networkForFile === "unconfirmed") {
      return {
        state: "unconfirmed",
        presentInControl: true,
        uploadStatus: "unconfirmed",
      };
    }
    return {
      state: "retained",
      presentInControl: true,
      uploadStatus: null,
    };
  }
  if (
    networkForFile === "accepted" &&
    !attempt.sawVisibleEvidence &&
    !replacedInInput
  ) {
    return {
      state: "retained",
      presentInControl: true,
      uploadStatus: null,
    };
  }
  return {
    state: "unconfirmed",
    presentInControl: false,
    uploadStatus: null,
  };
}

/** Evict live tracked/review attachments belonging to one auxiliary tab. */
export function evictAuxiliaryTabAttachments<
  T extends AuxiliaryTrackedAttachment,
>(
  tabId: string,
  attemptedAttachments: Map<string, T>,
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>,
  retainedAttachmentsSeen: Map<string, unknown>,
): boolean {
  let removed = false;
  for (const [key, attempt] of [...attemptedAttachments]) {
    if (attempt.auxiliaryTabId !== tabId) continue;
    attemptedAttachments.delete(key);
    reviewAttachments.delete(key);
    retainedAttachmentsSeen.delete(key);
    removed = true;
  }
  return removed;
}

/**
 * Evict unsent auxiliary-tab attachments once their tab is no longer open,
 * and drop closed tab IDs from tab-scoped privacy tracking.
 */
export function evictClosedAuxiliaryTabAttachments<
  T extends AuxiliaryTrackedAttachment,
>(input: {
  tabs: ApplyFormObservation["tabs"];
  liveSendTabIds: ReadonlySet<string>;
  privateAuxiliaryTabs: Set<string>;
  attemptedAttachments: Map<string, T>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, unknown>;
}): boolean {
  if (!input.tabs) return false;
  const openAuxTabIds = new Set(
    input.tabs.filter((tab) => !tab.primary).map((tab) => tab.id),
  );
  for (const tabId of [...input.privateAuxiliaryTabs]) {
    if (!openAuxTabIds.has(tabId)) input.privateAuxiliaryTabs.delete(tabId);
  }
  let removed = false;
  for (const [key, attempt] of [...input.attemptedAttachments]) {
    const tabId = attempt.auxiliaryTabId;
    if (!tabId || openAuxTabIds.has(tabId) || input.liveSendTabIds.has(tabId)) {
      continue;
    }
    input.attemptedAttachments.delete(key);
    input.reviewAttachments.delete(key);
    input.retainedAttachmentsSeen.delete(key);
    removed = true;
  }
  return removed;
}

/**
 * Resolve final `reviewAttachments` for the completed run, preferring the
 * immutable pre-send snapshot keyed by the settled/uncertain `sendCallId` and
 * excluding unsent auxiliary-tab drafts.
 */
export function resolveFinalReviewAttachments<
  T extends AuxiliaryTrackedAttachment,
>(input: {
  sendOutcome: "submitted" | "failed" | "uncertain" | "waiting" | null;
  ownBrowserHandoff: boolean;
  reviewAttachments: ReadonlyMap<
    string,
    ApplyAgentResult["attachments"][number]
  >;
  attemptedAttachments: ReadonlyMap<string, T>;
  sendDecisions: ReadonlyMap<
    string,
    "submitted" | "failed" | "uncertain" | "waiting"
  >;
  sendAttachmentSnapshots: ReadonlyMap<string, ApplyAgentResult["attachments"]>;
  auxiliarySendCallIds: ReadonlySet<string>;
  preSendReviewSnapshot?:
    | { attachments: ApplyAgentResult["attachments"] }
    | null
    | undefined;
  /** Verified attachments captured from a non-private auxiliary ATS tab for own_browser handoff. */
  ownBrowserAuxiliaryAttachments?: ApplyAgentResult["attachments"] | undefined;
}): ApplyAgentResult["attachments"] {
  const {
    sendOutcome,
    ownBrowserHandoff,
    reviewAttachments,
    attemptedAttachments,
    sendDecisions,
    sendAttachmentSnapshots,
    auxiliarySendCallIds,
    preSendReviewSnapshot,
    ownBrowserAuxiliaryAttachments,
  } = input;
  const primaryCurrent = [...reviewAttachments.entries()]
    .filter(([key]) => !attemptedAttachments.get(key)?.auxiliaryTabId)
    .map(([, entry]) => entry);
  const latestDecisionId = (
    target: "submitted" | "uncertain",
  ): string | undefined => {
    for (const [id, decision] of [...sendDecisions.entries()].reverse()) {
      if (decision === target) return id;
    }
    return undefined;
  };
  if (sendOutcome === "submitted") {
    const confirmedId = latestDecisionId("submitted");
    if (confirmedId && sendAttachmentSnapshots.has(confirmedId)) {
      return [...sendAttachmentSnapshots.get(confirmedId)!];
    }
    return primaryCurrent;
  }
  if (sendOutcome === "uncertain" && !ownBrowserHandoff) {
    const uncertainId = latestDecisionId("uncertain");
    if (
      uncertainId &&
      auxiliarySendCallIds.has(uncertainId) &&
      sendAttachmentSnapshots.has(uncertainId)
    ) {
      return [...sendAttachmentSnapshots.get(uncertainId)!];
    }
  }
  if (ownBrowserHandoff && ownBrowserAuxiliaryAttachments !== undefined) {
    return [...ownBrowserAuxiliaryAttachments];
  }
  if (!ownBrowserHandoff || !preSendReviewSnapshot) {
    return primaryCurrent;
  }
  const merged = new Map<string, ApplyAgentResult["attachments"][number]>();
  for (const entry of preSendReviewSnapshot.attachments) {
    merged.set(entry.fieldKey ?? entry.controlLabel, entry);
  }
  for (const entry of primaryCurrent) {
    merged.set(entry.fieldKey ?? entry.controlLabel, entry);
  }
  return [...merged.values()];
}
