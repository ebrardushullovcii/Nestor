import type {
  ApplicationUploadInvalidation,
  ApplySiteQuotaReached,
} from "@nestor/contracts";
import type { ApplyAttachedDocument } from "../types";
import type { TrackedAttemptedAttachment } from "./tracked-attachment";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

interface ScopedControlLike {
  scopeKey?: string | undefined;
}

export function scopeConflictsWithPress(
  code: ApplyFormControl,
  pressControl: ScopedControlLike | undefined,
): boolean {
  return Boolean(
    code.scopeKey &&
    pressControl?.scopeKey &&
    code.scopeKey !== pressControl.scopeKey,
  );
}

function resolveTrackedAttachment(
  entry: ApplyAttachedDocument,
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>,
  activeTabId: string | undefined,
): { key: string; tracked: TrackedAttemptedAttachment } | undefined {
  if (entry.fieldKey) {
    const direct = attemptedAttachments.get(entry.fieldKey);
    if (direct) return { key: entry.fieldKey, tracked: direct };
  }
  if (activeTabId) {
    const matches = [...attemptedAttachments.entries()].filter(
      ([, candidate]) =>
        candidate.auxiliaryTabId === activeTabId &&
        !candidate.privateMailbox &&
        candidate.entry.fileName.toLowerCase() ===
          entry.fileName.toLowerCase() &&
        (!entry.documentId ||
          candidate.entry.documentId === entry.documentId) &&
        (!entry.savedSha256 ||
          candidate.entry.savedSha256 === entry.savedSha256),
    );
    if (matches.length === 1) {
      const single = matches[0];
      if (single) return { key: single[0], tracked: single[1] };
    }
  }
  return undefined;
}

export function collectPreservedVerificationFieldKeys(input: {
  observation: ApplyFormObservation;
  observedCode: ApplyFormControl | undefined;
  activeTabId?: string | undefined;
  forNewSend: boolean;
  matchingWaitingSendId: string | undefined;
  sendingFormControl: ScopedControlLike | undefined;
  sendAttachmentSnapshots: ReadonlyMap<
    string,
    readonly ApplyAttachedDocument[]
  >;
  reviewAttachments: ReadonlyMap<string, ApplyAttachedDocument>;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
}): Set<string> {
  const preserved = new Set<string>();
  if (input.matchingWaitingSendId) {
    for (const entry of input.sendAttachmentSnapshots.get(
      input.matchingWaitingSendId,
    ) ?? []) {
      const resolved = resolveTrackedAttachment(
        entry,
        input.attemptedAttachments,
        input.activeTabId,
      );
      if (resolved) preserved.add(resolved.key);
      else if (entry.fieldKey) preserved.add(entry.fieldKey);
    }
  }
  const preserveActiveSendingVerification =
    Boolean(input.observedCode) &&
    !input.forNewSend &&
    (Boolean(input.matchingWaitingSendId) ||
      (Boolean(input.sendingFormControl) &&
        !scopeConflictsWithPress(
          input.observedCode!,
          input.sendingFormControl,
        )));
  if (preserveActiveSendingVerification) {
    for (const [key] of input.reviewAttachments) {
      const tracked = input.attemptedAttachments.get(key);
      const matchesTab = input.activeTabId
        ? tracked?.auxiliaryTabId === input.activeTabId &&
          !tracked?.privateMailbox
        : !tracked?.auxiliaryTabId;
      if (
        matchesTab &&
        (!input.observation.origin ||
          !tracked?.origin ||
          tracked.origin === input.observation.origin)
      ) {
        preserved.add(key);
      }
    }
  }
  return preserved;
}

export function carryForwardPostVerificationAttachments(input: {
  prePressUrl: string | null | undefined;
  sendOrigin: string | null | undefined;
  activeTabId?: string | undefined;
  verifyCode: ApplyFormControl;
  pressedSends: ReadonlyMap<
    string,
    {
      tabId?: string | undefined;
      url: string | null;
      control: ScopedControlLike;
      verificationForm?: {
        url: string | null;
        control: ScopedControlLike;
      };
    }
  >;
  sendDecisions: ReadonlyMap<string, string>;
  sendAttachmentSnapshots: ReadonlyMap<
    string,
    readonly ApplyAttachedDocument[]
  >;
  preSendReviewSnapshot:
    | {
        url?: string | null | undefined;
        attachments: readonly ApplyAttachedDocument[];
      }
    | null
    | undefined;
  lastPrimaryPreActionSnapshot:
    | {
        origin: string | null | undefined;
        sendSnapshot: {
          finalUrl?: string | null | undefined;
          attachments: readonly ApplyAttachedDocument[];
        };
      }
    | null
    | undefined;
  attemptedAttachments: ReadonlyMap<string, TrackedAttemptedAttachment>;
  invalidatedUploads: ReadonlyMap<string, ApplicationUploadInvalidation>;
  safePageUrl: (url: string | null | undefined) => string | null;
}): ApplyAttachedDocument[] {
  const currentUrl = input.safePageUrl(input.prePressUrl);
  if (!currentUrl) return [];

  const samePagePriorPresses = [...input.pressedSends.entries()]
    .reverse()
    .filter(([, press]) => {
      if ((press.tabId ?? undefined) !== input.activeTabId) return false;
      const expected = press.verificationForm ?? press;
      return (
        input.safePageUrl(expected.url) === currentUrl &&
        !scopeConflictsWithPress(input.verifyCode, expected.control)
      );
    });
  if (samePagePriorPresses.length === 0) return [];

  const priorWaitingWithAttachments = samePagePriorPresses.find(
    ([id]) =>
      input.sendDecisions.get(id) === "waiting" &&
      (input.sendAttachmentSnapshots.get(id)?.length ?? 0) > 0,
  )?.[0];
  const samePagePreSendAttachments =
    input.preSendReviewSnapshot?.attachments.length &&
    (!input.preSendReviewSnapshot.url ||
      input.safePageUrl(input.preSendReviewSnapshot.url) === currentUrl)
      ? input.preSendReviewSnapshot.attachments
      : undefined;
  const samePagePreActionAttachments =
    input.lastPrimaryPreActionSnapshot?.sendSnapshot.attachments.length &&
    input.safePageUrl(
      input.lastPrimaryPreActionSnapshot.sendSnapshot.finalUrl,
    ) === currentUrl
      ? input.lastPrimaryPreActionSnapshot.sendSnapshot.attachments
      : undefined;

  const carried =
    (priorWaitingWithAttachments
      ? input.sendAttachmentSnapshots.get(priorWaitingWithAttachments)
      : undefined) ??
    samePagePreSendAttachments ??
    samePagePreActionAttachments;
  if (!carried?.length) return [];

  const invalidatedList = [...input.invalidatedUploads.values()];

  const results: ApplyAttachedDocument[] = [];
  for (const entry of carried) {
    if (entry.fieldKey && input.invalidatedUploads.has(entry.fieldKey)) {
      continue;
    }
    const resolved = resolveTrackedAttachment(
      entry,
      input.attemptedAttachments,
      input.activeTabId,
    );
    const tracked = resolved?.tracked;
    if (entry.fieldKey && !tracked) continue;
    if (resolved && input.invalidatedUploads.has(resolved.key)) {
      continue;
    }
    const entryOrigin =
      tracked?.origin ??
      (entry.fieldKey
        ? (URL.parse(entry.fieldKey.split("|")[0] ?? "")?.origin ?? null)
        : null);
    if (input.sendOrigin && entryOrigin && entryOrigin !== input.sendOrigin) {
      continue;
    }
    const entryFileLower = entry.fileName.toLowerCase();
    const entryLabelLower = entry.controlLabel.trim().toLowerCase();
    const matchesInvalidation = invalidatedList.some(
      (inv) =>
        inv.fileName.toLowerCase() === entryFileLower &&
        (!entryOrigin || inv.origin === entryOrigin) &&
        (!inv.field ||
          !entryLabelLower ||
          inv.field.trim().toLowerCase() === entryLabelLower),
    );
    if (matchesInvalidation) continue;
    results.push(resolved ? { ...entry, fieldKey: resolved.key } : entry);
  }
  return results;
}

export function sanitizeSiteQuotaReached(input: {
  quota: ApplySiteQuotaReached | undefined;
  primaryOrigin: string | null | undefined;
  startingUrl: string;
  sanitizeText: (value: string) => string;
}): ApplySiteQuotaReached | undefined {
  const { quota, primaryOrigin, startingUrl, sanitizeText } = input;
  if (!quota) return undefined;
  return {
    ...quota,
    origin:
      URL.parse(quota.origin)?.origin ??
      primaryOrigin ??
      URL.parse(startingUrl)?.origin ??
      quota.origin,
    quote: sanitizeText(quota.quote),
    ...(quota.employer ? { employer: sanitizeText(quota.employer) } : {}),
    ...(quota.resetHint ? { resetHint: sanitizeText(quota.resetHint) } : {}),
  };
}
