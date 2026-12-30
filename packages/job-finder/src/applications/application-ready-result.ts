import type { ReadyApplicationSend } from "./application-ready-send";
import type { applicationIdentity } from "./application-identity";
import type { ApplyAgentResult } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLY_ENDED_WITHOUT_REASON,
  type ApplicationAuthorityEnvelope,
  type ApplicationResumeArtifact,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { formatSiteQuotaPauseReason } from "./pacing-and-quota";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { waitFor } from "./application-step-runner";
import type { createFormProgress } from "./application-attempt-state";

type FinishReadyApplicationResultInput = {
  recordedSiteQuotaCooldown: null;
  prepared: ApplyAgentResult | null;
  applications: ApplicationStore;
  row: ApplicationRow;
  closePage: (id: number, attempt: number) => Promise<void>;
  recordedSend: SubmissionOutcomeRecord | null;
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  artifact: ApplicationResumeArtifact;
  send: (input: ReadyApplicationSend) => Promise<void>;
  envelope: ApplicationAuthorityEnvelope | null;
  profileDigest: string;
  signal: AbortSignal;
  formProgress: ReturnType<typeof createFormProgress>;
  earlierSend: SubmissionOutcomeRecord[];
  sends: boolean;
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  leaveForPerson: (row: ApplicationRow, reason?: string) => Promise<void>;
  reviewRefill: boolean;
  browser: BrowserSessionRuntime;
  identity: ReturnType<typeof applicationIdentity>;
  onError: (error: unknown) => void;
};

export function* finishReadyApplicationResult(
  state: FinishReadyApplicationResultInput,
) {
  const {
    recordedSiteQuotaCooldown,
    prepared,
    applications,
    row,
    closePage,
    recordedSend,
    matchesCurrentApprovedAggressive,
    artifact,
    send,
    envelope,
    profileDigest,
    signal,
    earlierSend,
    sends,
    sanitizedResult,
    leaveForPerson,
    reviewRefill,
    browser,
    identity,
    onError,
  } = state;

  if (recordedSiteQuotaCooldown && !prepared?.readyToSend) {
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "stopped",
      error: formatSiteQuotaPauseReason(recordedSiteQuotaCooldown),
    });
    yield* waitFor(closePage(row.id, row.attempt));
    return;
  }
  if (!recordedSend && !matchesCurrentApprovedAggressive(row.jobId, artifact)) {
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "stopped",
      error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
    });
    yield* waitFor(closePage(row.id, row.attempt));
    return;
  }
  if (prepared?.readyToSend) {
    yield* waitFor(
      send({
        row,
        artifact,
        original: envelope,
        profileDigest,
        signal,
        personClicked: false,
        decision: prepared.readyToSend,
      }),
    );
  } else {
    function hasReviewableForm() {
      return Boolean(
        state.formProgress.review &&
        (state.formProgress.review.answers.length > 0 ||
          state.formProgress.review.attachments.length > 0 ||
          state.formProgress.review.letter !== null ||
          state.formProgress.review.intermediateSaved),
      );
    }
    const hasFilledForm = hasReviewableForm();
    if (
      !hasFilledForm &&
      !recordedSend &&
      earlierSend.length === 0 &&
      !applications.waitsOnFile(row.id) &&
      (sends || Boolean(prepared?.employerPageLocation))
    ) {
      function readUnsentPreparationReason() {
        return (
          sanitizedResult.detail?.trim() ||
          sanitizedResult.summary?.trim() ||
          APPLY_ENDED_WITHOUT_REASON
        );
      }
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: readUnsentPreparationReason(),
      });
      yield* waitFor(closePage(row.id, row.attempt));
      return;
    }
    // Fill in for me leaves the send to the person: its finish is the
    // run's summary, already saved with its execution, never an error. A
    // Send for me run that finished without sending keeps why it waits.
    yield* waitFor(
      leaveForPerson(
        row,
        sends
          ? `The model finished without sending: ${sanitizedResult.detail}`
          : undefined,
      ),
    );
    if (reviewRefill && applications.getApplication(row.id)?.state === "ready")
      yield* waitFor(
        browser
          .focusRetainedApplicationPage?.("target_site", identity.resultId)
          .catch(onError),
      );
  }
}
