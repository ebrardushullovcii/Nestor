import type { SubmissionOutcomeRecord } from "@nestor/contracts";
import { applicationIdentity } from "../application-identity";
import type { resolveSendResume } from "../../applying/documents/verified-upload-receipts";
import { isWaitingSendOutcome } from "../receipts/uncertain-send-settlement";
import type { ApplyAgentResult } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  type ApplicationAuthorityEnvelope,
  type ApplicationResumeArtifact,
  type ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { withApplicationAuthorityGate } from "../../applying/preparation/application-authority-gate";
import type { runApplicationSubmissionRuntime } from "../../applying/sending/application-submission-runtime";
import { type ApplicationSubmissionRuntimeInput } from "../../applying/sending/application-submission-runtime";
import { submitPreparedApplication } from "../../applying/sending/apply-submission-handoff";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";

export type ReadyApplicationSend = {
  row: ApplicationRow;
  artifact: ApplicationResumeArtifact;
  original: ApplicationAuthorityEnvelope | null;
  profileDigest: string;
  signal: AbortSignal;
  personClicked?: boolean;
  decision?: NonNullable<ApplyAgentResult["readyToSend"]>;
  callId?: string;
};

type CreateApplicationReadySendInput = {
  deps: ApplicationServiceDeps;
  applications: ApplicationStore;
  resumeForPress: (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    version: ReturnType<typeof resolveSendResume>["version"];
    loadBytes: () => Promise<Uint8Array>;
  };
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  closePage: (id: number, attempt: number) => Promise<void>;
  browser: BrowserSessionRuntime;
  submitOnObservedForm: (
    input: ApplicationSubmissionRuntimeInput,
  ) => ReturnType<typeof runApplicationSubmissionRuntime>;
  offline: () => boolean;
  planLateReceiptCheck: (row: ApplicationRow) => void;
  waiting: Map<number, number>;
  leaveForPerson: (row: ApplicationRow, reason?: string) => Promise<void>;
};

export function createApplicationReadySend({
  deps,
  applications,
  resumeForPress,
  matchesCurrentApprovedAggressive,
  closePage,
  browser,
  submitOnObservedForm,
  offline,
  planLateReceiptCheck,
  waiting,
  leaveForPerson,
}: CreateApplicationReadySendInput) {
  async function send({
    row,
    artifact,
    original,
    profileDigest,
    signal,
    personClicked = false,
    decision,
    callId,
  }: ReadyApplicationSend): Promise<void> {
    const identity = applicationIdentity(row.id, row.attempt);
    const queuedAt = Date.now();
    const timing = (stage: string, startedAt: number) =>
      console.info(
        `[apply] timing application=${identity.resultId} stage=${stage} startedAt=${new Date(startedAt).toISOString()} completedAt=${new Date().toISOString()} durationMs=${Date.now() - startedAt}`,
      );
    const operation = () => {
      timing("send_queue", queuedAt);
      return withApplicationAuthorityGate(
        deps.authorityRepository,
        signal,
        async () => {
          void profileDigest;
          signal.throwIfAborted();
          const latest = applications.getApplication(row.id);
          function cannotStartCurrentSend() {
            return (
              !latest ||
              latest.attempt !== row.attempt ||
              signal.aborted ||
              ["stopped", "failed", "submitted"].includes(latest.state)
            );
          }
          if (cannotStartCurrentSend()) return;
          const outgoing = resumeForPress(
            row,
            artifact,
            applications.getWork(row.id)?.reviewCard?.attachments,
          );
          if (!matchesCurrentApprovedAggressive(row.jobId, outgoing.version)) {
            applications.finishPreparation({
              id: row.id,
              attempt: row.attempt,
              state: "stopped",
              error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
            });
            await closePage(row.id, row.attempt);
            return;
          }
          function readPreparedSendCallId() {
            return !!callId;
          }
          if (
            !applications.beginSubmission(row.id, row.attempt, {
              newSendDecision: readPreparedSendCallId(),
            })
          )
            return;
          const envelope = original;
          const runtime = {
            observeApplicationForm:
              browser.observeApplicationForm!.bind(browser),
            executeExactlyOneFinalAction:
              browser.executeExactlyOneFinalAction!.bind(browser),
          };
          const sendCallId = decision?.callId ?? callId;
          const outcome = await submitPreparedApplication({
            repository: deps.authorityRepository,
            browserRuntime: runtime,
            ...(decision ? { finalAction: decision } : {}),
            ...(sendCallId ? { callId: sendCallId } : {}),
            ...(personClicked ? { confirmedByPerson: true } : {}),
            source: "target_site",
            envelope,
            lineage: {
              ...identity,
              jobId: String(row.jobId),
              campaignId: null,
            },
            loadResumeBytes: outgoing.loadBytes,
            now: new Date().toISOString(),
            signal,
            runSubmission: submitOnObservedForm,
          });
          if ("outcome" in outcome && outcome.outcome) {
            applications.recordSubmission(row.id, row.attempt, outcome.outcome);
            function readUnsentReceiptReason(outcome: SubmissionOutcomeRecord) {
              return (
                outcome.browserAction?.detail ??
                outcome.browserAction?.reason ??
                "The send was recorded as not submitted."
              );
            }
            if (outcome.outcome.outcome === "submitted")
              await closePage(row.id, row.attempt);
            else if (outcome.outcome.outcome === "outcome_uncertain") {
              if (!isWaitingSendOutcome(outcome.outcome) && offline()) {
                applications.scheduleReceiptCheck(row.id, row.attempt);
              }
              if (!isWaitingSendOutcome(outcome.outcome))
                planLateReceiptCheck(row);
              waiting.delete(row.id);
              if (!isWaitingSendOutcome(outcome.outcome))
                await closePage(row.id, row.attempt);
            } else
              await leaveForPerson(
                row,
                readUnsentReceiptReason(outcome.outcome),
              );
          } else
            await leaveForPerson(
              row,
              "detail" in outcome
                ? outcome.detail
                : "The application was not sent.",
            );
        },
      );
    };
    if (browser.withApplicationPageExecution)
      await browser.withApplicationPageExecution(
        "target_site",
        identity.resultId,
        operation,
        signal,
      );
    else await operation();
  }
  return { send };
}
