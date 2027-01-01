import { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import type { ApplyFinishSendOutcome } from "@nestor/contracts";
import type { EmployerAuxiliaryPrePressResult } from "./employer-auxiliary-send";
import type { PrimaryOutOfBandPrePress } from "./pre-action-snapshots";
import type { ApplyRun } from "../run/apply-run";
import { verificationFormForReport } from "./verification-form";
import { ledgerIdFor } from "./open-send";
import { settleSendWatch } from "./late-requests";
import { updateSendOutcome } from "./update-outcome";
import { safeSendReportPageUrl } from "./report-page";
import { canBindAuxiliarySnapshotToSend } from "./pre-press-snapshots";
import { note } from "../run/run-records";
import type { ApplyFormObservation } from "../../page/page-types";

export async function reportFinishedSend(
  run: ApplyRun,
  report: ApplyFinishSendOutcome,
  callId: string,
  preCloseObservation: ApplyFormObservation | null,
  preCloseSafePageUrl: string | null,
  pendingAuxPrePress: EmployerAuxiliaryPrePressResult | null,
  pendingPrimaryPrePress: PrimaryOutOfBandPrePress | null,
): Promise<string | null> {
  const knownSendCallId = report.sendCallId
    ? ledgerIdFor(run, report.sendCallId)
    : [...run.sendDecisions.keys()].at(-1);
  const sendCallId = knownSendCallId ?? callId;
  if (!run.config.recordSendOutcome)
    return "The send ledger is unavailable in this run.";
  if (run.receiptOnly && report.outcome === "waiting")
    return "Verification-only check cannot arm or continue a waiting verification step. Record confirmed, failed, or uncertain based on employer site and mailbox evidence.";
  const attachAuxPrePress = Boolean(
    report.outcome === "confirmed" &&
    pendingAuxPrePress &&
    !run.employerAuxiliarySendSnapshots.has(sendCallId) &&
    canBindAuxiliarySnapshotToSend(
      run,
      sendCallId,
      pendingAuxPrePress.sendSnapshot.tabId,
    ),
  );
  const attachPrimaryPrePress = Boolean(
    !attachAuxPrePress &&
    report.outcome === "confirmed" &&
    pendingPrimaryPrePress &&
    !run.primarySendSnapshots.has(sendCallId) &&
    !run.employerAuxiliarySendSnapshots.has(sendCallId) &&
    !run.priorSendCallIds.has(sendCallId),
  );
  const sanitizedReceiptCheck = report.receiptCheck
    ? {
        checkAt: report.receiptCheck.checkAt,
        ...(report.receiptCheck.reason
          ? {
              reason: sanitizeDurableMailboxEvidence(
                report.receiptCheck.reason,
              ),
            }
          : {}),
      }
    : undefined;
  const result = await run.config.recordSendOutcome({
    outcome: report.outcome,
    evidence: sanitizeDurableMailboxEvidence(report.evidence),
    ...(sanitizedReceiptCheck ? { receiptCheck: sanitizedReceiptCheck } : {}),
    sendCallId,
    ...(knownSendCallId === undefined ? { inferSendCallId: true } : {}),
    // Use the recorded press destination, a non-private bound employer page,
    // or the primary application page — never a private/unbound mailbox URL.
    pageUrl: safeSendReportPageUrl(
      run,
      sendCallId,
      preCloseObservation,
      preCloseSafePageUrl,
    ),
    ...(attachAuxPrePress
      ? { prePressSnapshot: pendingAuxPrePress!.prePressSnapshot }
      : attachPrimaryPrePress
        ? { prePressSnapshot: pendingPrimaryPrePress!.prePressSnapshot }
        : {}),
    ...(report.outcome === "waiting"
      ? { verificationForm: verificationFormForReport(run, sendCallId) }
      : {}),
  });
  if (!result.recorded) return result.content;
  const recordedCallId = result.sendCallId ?? sendCallId;
  if (
    report.outcome === "confirmed" &&
    !result.priorAttempt &&
    pendingAuxPrePress &&
    !run.employerAuxiliarySendSnapshots.has(recordedCallId) &&
    canBindAuxiliarySnapshotToSend(
      run,
      recordedCallId,
      pendingAuxPrePress.sendSnapshot.tabId,
    )
  ) {
    run.employerAuxiliarySendSnapshots.set(
      recordedCallId,
      pendingAuxPrePress.sendSnapshot,
    );
    if (
      !run.sendAttachmentSnapshots.has(recordedCallId) &&
      pendingAuxPrePress.sendSnapshot.attachments.length > 0
    ) {
      run.sendAttachmentSnapshots.set(recordedCallId, [
        ...pendingAuxPrePress.sendSnapshot.attachments,
      ]);
    }
  } else if (
    report.outcome === "confirmed" &&
    !result.priorAttempt &&
    pendingPrimaryPrePress &&
    !run.primarySendSnapshots.has(recordedCallId) &&
    !run.employerAuxiliarySendSnapshots.has(recordedCallId)
  ) {
    run.primarySendSnapshots.set(
      recordedCallId,
      pendingPrimaryPrePress.sendSnapshot,
    );
    if (
      !run.sendAttachmentSnapshots.has(recordedCallId) &&
      pendingPrimaryPrePress.sendSnapshot.attachments.length > 0
    ) {
      run.sendAttachmentSnapshots.set(recordedCallId, [
        ...pendingPrimaryPrePress.sendSnapshot.attachments,
      ]);
    }
  }
  run.recordedSends.add(recordedCallId);
  updateSendOutcome(run, recordedCallId, report.outcome, report.evidence);
  if (report.outcome === "confirmed" || report.outcome === "failed")
    await settleSendWatch(run, recordedCallId);
  note(run, result.content);
  return null;
}
