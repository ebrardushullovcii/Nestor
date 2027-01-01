import type { ApplicationUploadInvalidation } from "@nestor/contracts";
import type { ApplyAgentResult } from "../types";
import type {
  TrackedAttemptedAttachment,
  RetainedAttachmentSeen,
} from "./tracked-attachment";
import type { ApplyFormObservation } from "../../page/page-types";

export function flushDeferredPostSendInvalidations(params: {
  auxiliaryTabId?: string | undefined;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
  reviewAttachments: Map<string, ApplyAgentResult["attachments"][number]>;
  retainedAttachmentsSeen: Map<string, RetainedAttachmentSeen>;
  uploadResets: RetainedAttachmentSeen[];
  invalidatedUploads: Map<string, ApplicationUploadInvalidation>;
}): void {
  const {
    auxiliaryTabId,
    attemptedAttachments,
    reviewAttachments,
    retainedAttachmentsSeen,
    uploadResets,
    invalidatedUploads,
  } = params;
  for (const [key, attempt] of attemptedAttachments) {
    const matchesTab = auxiliaryTabId
      ? attempt.auxiliaryTabId === auxiliaryTabId
      : !attempt.auxiliaryTabId;
    if (!matchesTab || !attempt.deferredPostSendInvalidation) continue;
    const deferred = attempt.deferredPostSendInvalidation;
    attempt.deferredPostSendInvalidation = undefined;
    if (retainedAttachmentsSeen.has(key)) {
      const removed = retainedAttachmentsSeen.get(key)!;
      uploadResets.push({
        screen: removed.screen,
        field: removed.field || deferred.field || attempt.entry.controlLabel,
        fileName: removed.fileName,
      });
      retainedAttachmentsSeen.delete(key);
    }
    reviewAttachments.delete(key);
    recordInvalidation(invalidatedUploads, deferred);
  }
}

export function clearDeferredPostSendInvalidations(params: {
  auxiliaryTabId?: string | undefined;
  attemptedAttachments: Map<string, TrackedAttemptedAttachment>;
}): void {
  const { auxiliaryTabId, attemptedAttachments } = params;
  for (const attempt of attemptedAttachments.values()) {
    const matchesTab = auxiliaryTabId
      ? attempt.auxiliaryTabId === auxiliaryTabId
      : !attempt.auxiliaryTabId;
    if (matchesTab) {
      attempt.deferredPostSendInvalidation = undefined;
    }
  }
}

function invalidationKey(origin: string, fileName: string): string {
  return `${origin}|${fileName.toLowerCase()}`;
}

export function recordInvalidation(
  invalidatedUploads: Map<string, ApplicationUploadInvalidation> | undefined,
  entry: {
    origin: string | null | undefined;
    pageUrl?: string | undefined;
    field?: string | undefined;
    fileName: string;
    reason: ApplicationUploadInvalidation["reason"];
  },
): void {
  if (!invalidatedUploads || !entry.origin) return;
  const fileName = entry.fileName.trim();
  if (!fileName) return;
  const field = entry.field?.trim();
  invalidatedUploads.set(invalidationKey(entry.origin, fileName), {
    origin: entry.origin,
    ...(entry.pageUrl ? { pageUrl: entry.pageUrl } : {}),
    ...(field ? { field } : {}),
    fileName,
    reason: entry.reason,
  });
}

export function clearInvalidation(
  invalidatedUploads: Map<string, ApplicationUploadInvalidation> | undefined,
  origin: string | null | undefined,
  fileName: string,
): void {
  if (!invalidatedUploads || !origin) return;
  invalidatedUploads.delete(invalidationKey(origin, fileName));
}

export function isRejectedInObservationUploads(
  observation: ApplyFormObservation,
  fileName: string,
): boolean {
  const lower = fileName.toLowerCase();
  return (
    observation.uploads
      ?.filter((upload) => upload.fileName.toLowerCase() === lower)
      .at(-1)?.network === "rejected"
  );
}
