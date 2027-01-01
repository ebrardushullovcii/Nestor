import {
  holdsOtherFile,
  isLeftAlone,
  primaryField,
  primaryLifecycle,
  uploadTextShowsFile,
  type UploadCheck,
} from "./upload-check";
import type { TrackedAttemptedAttachment } from "./tracked-attachment";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";
import { countPositiveNonEditableFileMentions } from "./files-on-page";

/**
 * Allocate page-wide visible attachment chips 1-to-1 per filename on the
 * current primary screen so one chip can never confirm multiple slots, and
 * ambiguous multi-slot single-chip cases stay unconfirmed.
 */
export function uploadsShownByChip(check: UploadCheck): Set<string> {
  const allowed = new Set<string>();
  if (check.input.activeTabId !== undefined) return allowed;
  for (const uploads of uploadsByFileName(check).values()) {
    const { atTheirField, alreadyVisible, newClaimants, total } = chipClaims(
      check,
      uploads,
    );
    const left = Math.max(0, total - atTheirField);
    const enoughForKnown = left >= alreadyVisible.length;
    if (enoughForKnown) for (const key of alreadyVisible) allowed.add(key);
    const leftForNew = enoughForKnown ? left - alreadyVisible.length : 0;
    if (newClaimants.length <= leftForNew) {
      for (const key of newClaimants) allowed.add(key);
    }
  }
  return allowed;
}

type Uploads = Array<{ key: string; attempt: TrackedAttemptedAttachment }>;

/** The main tab's uploads that this page could be showing, by file name. */
function uploadsByFileName(check: UploadCheck): Map<string, Uploads> {
  const { observation, attemptedAttachments } = check.input;
  const byFileName = new Map<string, Uploads>();
  for (const [key, attempt] of attemptedAttachments) {
    const uploadedAt = attempt.routeUrl ?? attempt.pageUrl;
    const samePosting =
      attempt.screen === check.screen ||
      Boolean(
        (attempt.routeUrl || attempt.pageUrl) &&
        isSameAuxiliaryApplicationRoute(uploadedAt, observation.url),
      );
    if (
      attempt.auxiliaryTabId !== undefined ||
      attempt.observedWithoutControl ||
      attempt.origin !== observation.origin ||
      !samePosting ||
      isLeftAlone(check, key)
    ) {
      continue;
    }
    const lower = attempt.entry.fileName.toLowerCase();
    const group = byFileName.get(lower) ?? [];
    group.push({ key, attempt });
    byFileName.set(lower, group);
  }
  return byFileName;
}

/** Who could own the places on the page that name this file. */
function chipClaims(check: UploadCheck, uploads: Uploads) {
  const [first] = uploads;
  const total = first
    ? countPositiveNonEditableFileMentions(
        check.input.observation,
        first.attempt.entry.fileName,
        { allowTruncated: true, allowServerRenamed: true },
      )
    : 0;
  let atTheirField = 0;
  const alreadyVisible: string[] = [];
  const newClaimants: string[] = [];
  for (const { key, attempt } of uploads) {
    const { fileName } = attempt.entry;
    const field = primaryField(check, key, attempt, true);
    const lifecycle = primaryLifecycle(check, attempt, field);
    if (lifecycle.state === "retained") {
      if (uploadTextShowsFile(field, fileName)) atTheirField += 1;
      continue;
    }
    if (
      lifecycle.state === "rejected" ||
      lifecycle.uploadStatus === "pending" ||
      holdsOtherFile(field, fileName) ||
      total <= (attempt.baselineChipCount ?? 0)
    ) {
      continue;
    }
    (attempt.sawVisibleEvidence ? alreadyVisible : newClaimants).push(key);
  }
  return { atTheirField, alreadyVisible, newClaimants, total };
}
