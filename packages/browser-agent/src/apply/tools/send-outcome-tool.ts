import {
  traceApplyLifecycle,
  sanitizeDurableMailboxEvidence,
} from "@nestor/core/run-trace";
import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import { ApplySendOutcomeDecisionSchema } from "@nestor/contracts";
import type { EmployerAuxiliaryPrePressResult } from "../sends/employer-auxiliary-send";
import type { PrimaryOutOfBandPrePress } from "../sends/pre-action-snapshots";
import type { ApplyRun } from "../run/apply-run";
import { auxiliaryTab, isTrackedEmployerAuxTab } from "../tabs/helper-tabs";
import { currentScreenResets } from "../attachments/run-attachments";
import { verificationFormForReport } from "../sends/verification-form";
import { ledgerIdFor } from "../sends/open-send";
import { settleSendWatch } from "../sends/late-requests";
import {
  unresolvedSendsFact,
  sendOutcomeBuckets,
  attemptSendSummaryFact,
  failedSendFact,
} from "../sends/send-facts";
import { updateSendOutcome } from "../sends/update-outcome";
import { safeSendReportPageUrl } from "../sends/report-page";
import {
  canBindAuxiliarySnapshotToSend,
  resolveOutOfBandAuxSnapshot,
  resolveOutOfBandPrimarySnapshot,
} from "../sends/pre-press-snapshots";
import { note } from "../run/run-records";
import { RECEIPT_CHECK_PARAMETER } from "./finish-tool";

/** The model's word on what became of a send, kept in the send ledger. */
export function createSendOutcomeTool(run: ApplyRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "record_send_outcome",
        description: run.receiptOnly
          ? "Report the outcome for an existing sendCallId. Use confirmed only with evidence the employer received this specific application. Use failed when evidence shows it did not go through. Use uncertain if delivery is unclear, including a pending delivery, missing confirmation or inaccessible source. If the site still shows a pending, scheduled, or delayed delivery (with an explicit future release time or still processing without a countdown) and prior automatic checks have not already stalled without progress, include receiptCheck { checkAt, reason } with outcome uncertain so Nestor checks again automatically; otherwise omit receiptCheck so the person is asked. A scheduled interview or employer reply about this application shows receipt. Give a concise reason without quoting private mail or codes. Finish without resending."
          : "Record a send you observed. Confirm only with evidence of submission or receipt for this role. If the result is “Application scheduled”, a future send, an Undo window, or a delayed/pending acknowledgement (with or without an explicit countdown), delivery is still pending even when the form disappears or an optional step appears. Record uncertain, quote the status, pass receiptCheck { checkAt, reason } using the site's observed release time when shown or a brief reasonable time after current local time when delayed without a countdown so Nestor automatically runs a verification-only receipt check, and finish without resending. Omit receiptCheck when no pending or delayed delivery was observed. A scheduled interview or review after an explicit receipt still counts as confirmed. Use waiting when the site asks for an emailed code after Send; retrieve the code in a second tab, return to type it, and click its verification control. If your press opened a CAPTCHA or other challenge on the still-open form and that press's request facts show no request reaching the employer's site (no finalSubmit and no POST/PUT/PATCH to the employer's host), the application is held behind the challenge and was not sent: record failed with that evidence, then solve the challenge when CAPTCHA is ON or finish needsPerson with onPage: captcha on the open form. If solving it sends the form, record confirmed on the same sendCallId; if the form stays unsent after it is solved, press Send again with submit_application. A request that reached the employer with an unclear result stays uncertain. Record failed on the sendCallId if the form shows an explicit error, a Turnstile/verification-blocked press, or if checking the employer's applied list and mailbox via record_send_investigation confirms this posting was not submitted. A company-wide duplicate refusal or HTTP 422/429 rejecting a new submission does not confirm an earlier uncertain send; require an employer-page or mailbox receipt identifying this posting. Write evidence notes in plain language for the person (never quote internal field names like finalSubmit or sendCallId). Quote page and response when they disagree, without codes or mailbox text. Never sends or retries. For other-tool sends, use that tool call ID.",
        parameters: {
          type: "object",
          properties: {
            sendCallId: { type: "string" },
            outcome: {
              type: "string",
              enum: ["confirmed", "failed", "uncertain", "waiting"],
            },
            evidence: { type: "string" },
            receiptCheck: RECEIPT_CHECK_PARAMETER,
          },
          required: ["sendCallId", "outcome", "evidence"],
          additionalProperties: false,
        },
      },
    },
    describeError: (error) =>
      `The send ledger could not record the outcome: ${error instanceof Error ? error.message : "Unknown storage error"}`,
    execute: async (raw) => {
      const parsed = ApplySendOutcomeDecisionSchema.safeParse(
        parseToolArguments(raw),
      );
      if (!parsed.success)
        return {
          kind: "ok",
          status: "failed",
          content: `record_send_outcome contract: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ")}`,
        };
      if (!run.config.recordSendOutcome)
        return {
          kind: "ok",
          status: "failed",
          content: "The send ledger is unavailable in this run.",
        };
      if (run.receiptOnly && parsed.data.outcome === "waiting")
        return {
          kind: "ok",
          status: "failed",
          content:
            "Verification-only check cannot arm or continue a waiting verification step. Record confirmed, failed, or uncertain based on employer site and mailbox evidence.",
        };
      const reportedId = ledgerIdFor(run, parsed.data.sendCallId);
      let outOfBandAuxPrePress: EmployerAuxiliaryPrePressResult | null = null;
      let outOfBandPrimaryPrePress: PrimaryOutOfBandPrePress | null = null;
      if (parsed.data.outcome === "confirmed") {
        outOfBandAuxPrePress = resolveOutOfBandAuxSnapshot(
          run,
          run.page,
          reportedId,
        );
        if (!outOfBandAuxPrePress) {
          outOfBandPrimaryPrePress = resolveOutOfBandPrimarySnapshot(
            run,
            run.page,
            reportedId,
          );
        }
      }
      const sanitizedReceiptCheck = parsed.data.receiptCheck
        ? {
            checkAt: parsed.data.receiptCheck.checkAt,
            ...(parsed.data.receiptCheck.reason
              ? {
                  reason: sanitizeDurableMailboxEvidence(
                    parsed.data.receiptCheck.reason,
                  ),
                }
              : {}),
          }
        : undefined;
      const result = await run.config.recordSendOutcome({
        ...parsed.data,
        ...(sanitizedReceiptCheck
          ? { receiptCheck: sanitizedReceiptCheck }
          : {}),
        sendCallId: reportedId,
        evidence: sanitizeDurableMailboxEvidence(parsed.data.evidence),
        pageUrl: safeSendReportPageUrl(run, reportedId, run.page),
        ...(outOfBandAuxPrePress
          ? { prePressSnapshot: outOfBandAuxPrePress.prePressSnapshot }
          : outOfBandPrimaryPrePress
            ? { prePressSnapshot: outOfBandPrimaryPrePress.prePressSnapshot }
            : {}),
        ...(parsed.data.outcome === "waiting"
          ? {
              verificationForm: verificationFormForReport(run, reportedId),
            }
          : {}),
      });
      let ledgerSummary = "";
      if (result.recorded) {
        const sendCallId = result.sendCallId ?? reportedId;
        run.recordedSends.add(sendCallId);
        updateSendOutcome(
          run,
          sendCallId,
          parsed.data.outcome,
          parsed.data.evidence,
        );
        const buckets = sendOutcomeBuckets(run);
        const sendPress = run.pressedSends.get(sendCallId);
        const privateSendUrl =
          Boolean(sendPress?.privateTab) ||
          (sendPress?.tabId && run.privateAuxiliaryTabs.has(sendPress.tabId)) ||
          Boolean(
            run.page &&
            auxiliaryTab(run, run.page) &&
            !isTrackedEmployerAuxTab(
              run,
              run.page,
              auxiliaryTab(run, run.page)!.id,
            ),
          );
        traceApplyLifecycle({
          event: "apply_send_outcome",
          url: privateSendUrl
            ? null
            : safeSendReportPageUrl(run, sendCallId, run.page),
          sendCallId,
          outcome: parsed.data.outcome,
          confirmedCount: buckets.confirmedIds.length,
          failedCount: buckets.failedIds.length,
          uncertainCount: buckets.uncertainIds.length,
          waitingCount: buckets.waitingIds.length,
          uploadResetCount: currentScreenResets(run).length,
        });
        if (
          parsed.data.outcome === "confirmed" &&
          !result.priorAttempt &&
          outOfBandAuxPrePress &&
          !run.employerAuxiliarySendSnapshots.has(sendCallId) &&
          canBindAuxiliarySnapshotToSend(
            run,
            sendCallId,
            outOfBandAuxPrePress.sendSnapshot.tabId,
          )
        ) {
          run.employerAuxiliarySendSnapshots.set(
            sendCallId,
            outOfBandAuxPrePress.sendSnapshot,
          );
          if (
            !run.sendAttachmentSnapshots.has(sendCallId) &&
            outOfBandAuxPrePress.sendSnapshot.attachments.length > 0
          ) {
            run.sendAttachmentSnapshots.set(sendCallId, [
              ...outOfBandAuxPrePress.sendSnapshot.attachments,
            ]);
          }
        } else if (
          parsed.data.outcome === "confirmed" &&
          !result.priorAttempt &&
          outOfBandPrimaryPrePress &&
          !run.primarySendSnapshots.has(sendCallId) &&
          !run.employerAuxiliarySendSnapshots.has(sendCallId)
        ) {
          run.primarySendSnapshots.set(
            sendCallId,
            outOfBandPrimaryPrePress.sendSnapshot,
          );
          if (
            !run.sendAttachmentSnapshots.has(sendCallId) &&
            outOfBandPrimaryPrePress.sendSnapshot.attachments.length > 0
          ) {
            run.sendAttachmentSnapshots.set(sendCallId, [
              ...outOfBandPrimaryPrePress.sendSnapshot.attachments,
            ]);
          }
        }
        ledgerSummary = [
          attemptSendSummaryFact(run),
          parsed.data.outcome === "failed"
            ? failedSendFact(run, sendCallId)
            : "",
          parsed.data.outcome === "failed" &&
          run.input.companion?.state === "active"
            ? "You are already in the paired browser. If verification still blocks this application, leave the form open and hand off with onPage: captcha. Do not repeat the rejected press."
            : parsed.data.outcome === "failed"
              ? "Previously filled answers and the selected resume remain preserved for an own_browser handoff; if server-side verification rejected this browser, call finish with needsPerson: true and onPage: own_browser right away without refilling wiped fields or re-uploading wiped files."
              : "",
          parsed.data.outcome === "failed" &&
          run.input.companion?.state === "available"
            ? "The paired browser is available. If the required verification step will not render or cannot be completed here, call finish with needsPerson: true, onPage: captcha and continueInCompanion: true; for a browser rejection use onPage: own_browser with continueInCompanion: true. Nestor continues in a fresh paired-browser tab without replaying anything. This send stays consumed; a send there is a fresh decision."
            : "",
          parsed.data.outcome === "confirmed" && !unresolvedSendsFact(run)
            ? "This submission is confirmed in the send ledger. Call finish now to complete the application and release the browser tab."
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        if (
          parsed.data.outcome === "confirmed" ||
          parsed.data.outcome === "failed"
        )
          await settleSendWatch(run, sendCallId);
        note(run, result.content);
      }
      return {
        kind: "ok",
        status: result.recorded ? "done" : "failed",
        content: [result.content, ledgerSummary].filter(Boolean).join("\n\n"),
      };
    },
  };
}
