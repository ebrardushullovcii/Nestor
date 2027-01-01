import { resolveFinalReviewAttachments } from "../auxiliary-tab-attachments";
import { mergeOwnBrowserFilled } from "../auxiliary-tab-handoff";
import type { ApplyAgentResult } from "../types";
import type { ApplyRun } from "../run/apply-run";
import {
  isSafeReviewEntry,
  safeReviewFilled,
} from "../form-state/review-answers";
import { parseHttpUrl } from "../tabs/helper-tabs";
import type { chooseResultForm } from "./run-outcome";

type ResultForm = ReturnType<typeof chooseResultForm>;

/** The answers the person reviews: as sent, as handed off, or as the form holds them now. */
export function finalReviewFilled(
  run: ApplyRun,
  form: ResultForm,
  ownBrowserHandoff: boolean,
): ApplyAgentResult["filled"] {
  const {
    useAuxiliaryHandoff,
    submittedAuxiliarySnapshot,
    submittedPrimarySnapshot,
  } = form;
  if (useAuxiliaryHandoff) {
    return run.handoffAuxiliaryTabSnapshot!.reviewFilled;
  }
  if (submittedAuxiliarySnapshot) {
    return submittedAuxiliarySnapshot.reviewFilled;
  }
  if (submittedPrimarySnapshot) {
    return submittedPrimarySnapshot.reviewFilled;
  }
  const current = safeReviewFilled(run);
  if (!ownBrowserHandoff || run.sendOutcome === "submitted") {
    return current;
  }
  return mergeOwnBrowserFilled({
    current,
    preSendSnapshotFilled: run.preSendReviewSnapshot?.filled,
    siteRejectedFilled: run.siteRejectedFilled,
    postSendClearedFieldKeys: run.postSendClearedFieldKeys,
    postSendClearedLabels: run.postSendClearedLabels,
    isSafeValue: (entry) => isSafeReviewEntry(run, entry),
    filterOrigin:
      (parseHttpUrl(run, run.primaryObservation?.url)
        ? run.primaryObservation?.origin
        : run.lastSafePrimaryObservation?.origin) ??
      run.primaryObservation?.origin ??
      null,
  });
}

/** The files the person reviews, chosen the same way. */
export function finalReviewAttachments(
  run: ApplyRun,
  form: ResultForm,
  ownBrowserHandoff: boolean,
) {
  const {
    useAuxiliaryHandoff,
    submittedAuxiliarySnapshot,
    submittedPrimarySnapshot,
  } = form;
  if (submittedAuxiliarySnapshot) {
    return [...submittedAuxiliarySnapshot.attachments];
  }
  if (submittedPrimarySnapshot) {
    return [...submittedPrimarySnapshot.attachments];
  }
  return resolveFinalReviewAttachments({
    sendOutcome: run.sendOutcome,
    ownBrowserHandoff: ownBrowserHandoff || useAuxiliaryHandoff,
    reviewAttachments: run.reviewAttachments,
    attemptedAttachments: run.attemptedAttachments,
    sendDecisions: run.sendDecisions,
    sendAttachmentSnapshots: run.sendAttachmentSnapshots,
    auxiliarySendCallIds: new Set(
      [...run.pressedSends.entries()]
        .filter(([, press]) => Boolean(press.tabId))
        .map(([id]) => id),
    ),
    preSendReviewSnapshot: run.preSendReviewSnapshot,
    ...(useAuxiliaryHandoff
      ? {
          ownBrowserAuxiliaryAttachments:
            run.handoffAuxiliaryTabSnapshot!.attachments,
        }
      : {}),
  });
}
