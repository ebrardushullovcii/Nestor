import { redactVerificationData } from "@nestor/core/run-trace";
import { serializeProgressUploadedFiles } from "../attachments/attachment-facts";
import { buildAuxiliaryHandoffProgress } from "../tabs/own-browser-handoff";
import type { ApplyFormObservation } from "../types";
import type { ApplyRun } from "../run/apply-run";
import { safeReviewFilled } from "../form-state/review-answers";
import { auxiliaryTab, parseHttpUrl } from "../tabs/helper-tabs";
import { saveInvestigation } from "../sends/report-page";

export function saveProgress(
  run: ApplyRun,
  observation: ApplyFormObservation | null,
) {
  if (!run.input.saveAttemptProgress) return;
  if (observation && auxiliaryTab(run, observation))
    saveInvestigation(run, { channel: "auxiliary_tab", result: "visited" });
  if (run.handoffAuxiliaryTabSnapshot) {
    const progress = buildAuxiliaryHandoffProgress({
      snapshot: run.handoffAuxiliaryTabSnapshot,
      investigations: run.investigations,
      invalidatedUploads: run.invalidatedUploads,
    });
    if (!progress) return;
    const snapshot = JSON.stringify(progress);
    if (snapshot === run.lastSavedProgress) return;
    run.input.saveAttemptProgress(progress);
    run.lastSavedProgress = snapshot;
    return;
  }
  const primaryUrl = parseHttpUrl(run, run.primaryObservation?.url);
  const progressObservation = primaryUrl
    ? run.primaryObservation
    : run.lastSafePrimaryObservation;
  const url =
    primaryUrl ??
    parseHttpUrl(run, run.lastSafePrimaryObservation?.url) ??
    (run.investigations.length > 0
      ? parseHttpUrl(run, run.config.application.startingUrl)
      : null);
  if (!url) return;
  const values = safeReviewFilled(run).map(({ label, answer }) => ({
    field: label,
    value: answer.value,
  }));
  const currentPageUrl = url.origin + url.pathname;
  const progress = redactVerificationData({
    pageUrl: currentPageUrl,
    step: progressObservation?.step ?? {
      label: null,
      index: null,
      total: null,
    },
    filledFields: [...new Set(values.map(({ field }) => field))],
    filledValues: values,
    ...(run.investigations.length
      ? { investigations: [...run.investigations] }
      : {}),
    uploadedFiles: serializeProgressUploadedFiles({
      reviewAttachments: run.reviewAttachments,
      attemptedAttachments: run.attemptedAttachments,
      currentPageUrl,
    }),
    ...(run.invalidatedUploads.size
      ? { invalidatedUploadReceipts: [...run.invalidatedUploads.values()] }
      : {}),
  });
  const snapshot = JSON.stringify(progress);
  if (snapshot === run.lastSavedProgress) return;
  run.input.saveAttemptProgress(progress);
  run.lastSavedProgress = snapshot;
}
