import { checkHelperTabUpload } from "./check-helper-tab";
import { checkMainTabUpload } from "./check-main-tab";
import {
  isLeftAlone,
  UploadCheck,
  type UploadCheckInput,
} from "./upload-check";
import { uploadsShownByChip } from "./visible-chips";

/**
 * Reconcile attempted attachments against the latest page observation.
 *
 * Confirmed attachments stay in `reviewAttachments` while still present in the
 * control during transient in-flight network states (such as Workday's
 * `Save and Continue` re-posting resume attachments) and across later wizard
 * steps where the file input unmounts. They are removed on explicit rejection
 * (including post-unmount HTTP 4xx/5xx rejections), replacement by another
 * file, or confirmed removal/reset.
 */
export function reconcileTrackedAttachments(input: UploadCheckInput): void {
  const { activeTabId, attemptedAttachments, screenUploadStatuses } = input;
  const check = new UploadCheck(input);
  const shownByChip = uploadsShownByChip(check);
  for (const [key, attempt] of [...attemptedAttachments]) {
    if (attempt.auxiliaryTabId !== activeTabId || isLeftAlone(check, key)) {
      continue;
    }
    if (activeTabId !== undefined) {
      checkHelperTabUpload(check, activeTabId, key, attempt);
    } else {
      checkMainTabUpload(check, shownByChip, key, attempt);
    }
  }
  if (activeTabId) return;
  if (check.liveStatuses.length) {
    screenUploadStatuses.set(check.screen, check.liveStatuses);
  } else {
    screenUploadStatuses.delete(check.screen);
  }
}
