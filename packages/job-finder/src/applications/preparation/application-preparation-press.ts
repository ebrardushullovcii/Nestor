import type { applicationIdentity } from "../application-identity";
import type { resolveSendResume } from "../../applying/documents/verified-upload-receipts";
import { isWaitingSendOutcome } from "../receipts/uncertain-send-settlement";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationAuthorityEnvelope,
  ApplicationResumeArtifact,
  ApplicationReviewCard,
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createApplyFormPreparer } from "../../applying/preparation/agent-application-preparation";
import type { runApplicationSubmissionRuntime } from "../../applying/sending/application-submission-runtime";
import { type ApplicationSubmissionRuntimeInput } from "../../applying/sending/application-submission-runtime";
import type { sendPressFacts } from "../send-evidence/send-attempt-facts";
import { explainSendReason } from "../send-evidence/send-attempt-facts";
import { submitPreparedApplication } from "../../applying/sending/apply-submission-handoff";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import { formatLocalClockWithOffset } from "../run/application-form-instructions";
import { AggressiveApprovalInvalidatedError } from "./application-resume-approval";

type CreateApplicationPreparationPressInput = {
  signal: AbortSignal;
  reviewForPress: (
    prePress: ApplyPrePressSnapshot,
    preparedAt: string,
  ) => ApplicationReviewCard;
  resumeForPress: (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    version: ReturnType<typeof resolveSendResume>["version"];
    loadBytes: () => Promise<Uint8Array>;
  };
  row: ApplicationRow;
  artifact: ApplicationResumeArtifact;
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  browser: BrowserSessionRuntime;
  deps: ApplicationServiceDeps;
  envelope: ApplicationAuthorityEnvelope | null;
  mode: "prepare_only" | "confirm_before_submit" | "autonomous_submit";
  identity: ReturnType<typeof applicationIdentity>;
  openPresses: Map<string, AbortController>;
  recordPrePressSnapshot: (
    sendCallId: string,
    prePress: ApplyPrePressSnapshot | undefined,
    preparedAt: string,
    review?: ApplicationReviewCard,
  ) => void;
  submitOnObservedForm: (
    input: ApplicationSubmissionRuntimeInput,
  ) => ReturnType<typeof runApplicationSubmissionRuntime>;
  recordSendPress: (
    sendCallId: string,
    result: Parameters<typeof sendPressFacts>[0],
  ) => void;
  offline: () => boolean;
  lostNetwork: Set<number>;
  applications: ApplicationStore;
  retainSend: (receipt: SubmissionOutcomeRecord) => void;
  persistConfirmedSubmissionDetails: (receipt: SubmissionOutcomeRecord) => void;
};

export function createApplicationPreparationPress(
  state: CreateApplicationPreparationPressInput,
): NonNullable<
  Parameters<typeof createApplyFormPreparer>[0]["submitApplication"]
> {
  const {
    signal,
    reviewForPress,
    resumeForPress,
    row,
    artifact,
    matchesCurrentApprovedAggressive,
    browser,
    deps,
    mode,
    identity,
    openPresses,
    recordPrePressSnapshot,
    submitOnObservedForm,
    recordSendPress,
    offline,
    lostNetwork,
    applications,
    retainSend,
    persistConfirmedSubmissionDetails,
  } = state;

  return async (decision, prePress, onBrowserActionStarted) => {
    signal.throwIfAborted();
    const now = new Date().toISOString();
    const pressReview = prePress ? reviewForPress(prePress, now) : undefined;
    const outgoing = resumeForPress(row, artifact, pressReview?.attachments);
    if (!matchesCurrentApprovedAggressive(row.jobId, outgoing.version)) {
      if (outgoing.version !== artifact) {
        return {
          outcome: null,
          content:
            "The attached resume belongs to a previous approval. No press was issued. Replace it with the current approved version from the document catalog, check the form, then use a fresh call ID.",
        };
      }
      throw new AggressiveApprovalInvalidatedError();
    }
    const press = new AbortController();
    const executeExactlyOneFinalAction =
      browser.executeExactlyOneFinalAction!.bind(browser);
    const sent = await submitPreparedApplication({
      repository: deps.authorityRepository,
      browserRuntime: {
        observeApplicationForm: browser.observeApplicationForm!.bind(browser),
        executeExactlyOneFinalAction: (source, input) => {
          onBrowserActionStarted?.();
          return executeExactlyOneFinalAction(source, input);
        },
      },
      source: "target_site",
      envelope: state.envelope,
      mode,
      lineage: {
        ...identity,
        jobId: String(row.jobId),
        campaignId: null,
      },
      finalAction: decision,
      ...(decision.callId ? { callId: decision.callId } : {}),
      loadResumeBytes: outgoing.loadBytes,
      now,
      signal: AbortSignal.any([signal, press.signal]),
      runSubmission: (runtimeInput) => {
        const sendCallId = runtimeInput.idempotencyKey;
        openPresses.set(sendCallId, press);
        recordPrePressSnapshot(
          sendCallId,
          prePress,
          runtimeInput.now,
          pressReview,
        );
        return submitOnObservedForm(runtimeInput)
          .then((result) => {
            recordSendPress(sendCallId, result);
            return result;
          })
          .finally(() => openPresses.delete(sendCallId));
      },
    });
    function recordPreparationPressReceipt() {
      const receipt = "outcome" in sent ? sent.outcome : null;
      if (receipt) {
        if (
          receipt.outcome === "outcome_uncertain" &&
          !isWaitingSendOutcome(receipt) &&
          offline()
        ) {
          lostNetwork.add(row.id);
          applications.scheduleReceiptCheck(row.id, row.attempt);
        }
        retainSend(receipt);
        if (receipt.outcome === "submitted") {
          persistConfirmedSubmissionDetails(receipt);
        }
      }

      return receipt;
    }
    const receipt = recordPreparationPressReceipt();
    function describePreparationPressResult() {
      const requests = receipt?.browserAction?.requestsAfterClick;
      function describePressNetworkObservation() {
        return requests === undefined
          ? "No network observation was recorded for this press."
          : requests.length === 0 &&
              receipt?.browserAction?.requestsObservedDuringAction
            ? "The browser observed network activity. Private auxiliary-tab request details are omitted from the ledger."
            : `Network requests the harness observed during the press: ${JSON.stringify(requests)}. An empty list means only that the harness observed no requests during the press.`;
      }
      const networkObservation = describePressNetworkObservation();
      const actionExplained = explainSendReason(receipt?.browserAction?.reason);
      function describePressReceiptEvidence() {
        return receipt
          ? `Send ledger: sendCallId=${receipt.idempotencyKey}, ${receipt.attemptedAt} (local ${formatLocalClockWithOffset(new Date(receipt.attemptedAt))}), ${receipt.outcome}. Browser action: ${receipt.browserAction?.reason ?? "unknown"}${actionExplained ? ` (${actionExplained})` : ""}. ${receipt.browserAction?.actionIssued === false ? "No press was issued on the page for this call. " : ""}${receipt.browserAction?.detail ?? ""} ${networkObservation} Inspect the current page, then settle that sendCallId — when the outcome is clear and no further page action is needed, pass sendOutcome directly inside finish (or call record_send_outcome and finish together in this same turn) instead of taking an extra turn; otherwise call record_send_outcome with that sendCallId and your observed outcome (if the site reports a future scheduled release, Undo window, or delayed/pending acknowledgement with or without an explicit countdown, pass receiptCheck { checkAt, reason } on outcome 'uncertain' so Nestor checks automatically without resending). ${receipt.outcome === "outcome_uncertain" ? "This send call was not replayed. Check the site's applied list or confirmation before deciding whether to send again." : receipt.outcome === "submitted" ? "The employer confirmed receipt." : receipt.browserAction?.actionIssued === false ? "Nothing reached the employer, so this is not the employer's answer. Inspect the page and decide the next action." : "The site did not confirm a send. Inspect the page and decide the next action."}`
          : sent.status === "blocked"
            ? `${sent.detail} No press was issued for this call and nothing reached the employer; this is not the employer's answer.`
            : "detail" in sent
              ? sent.detail
              : "The send did not execute; observe again.";
      }
      return {
        ...(receipt ? { sendCallId: receipt.idempotencyKey } : {}),
        ...(requests === undefined ? {} : { requestsAfterClick: requests }),
        outcome: receipt?.outcome ?? null,
        content: describePressReceiptEvidence(),
      };
    }
    return describePreparationPressResult();
  };
}
