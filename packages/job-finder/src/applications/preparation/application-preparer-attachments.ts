import type { collectVerifiedUploadReceipts } from "../../applying/documents/collect-verified-upload-receipts";
import { isWaitingSendOutcome } from "../receipts/uncertain-send-settlement";
import { stripPreparedSnapshotCheckpoints } from "../../applying/preparation/prepared-application-snapshot";
import type { compactAfterPressObservations } from "@nestor/browser-agent";
import type { ExecuteApplicationFlowInput } from "@nestor/browser-runtime";
import type {
  ApplicationAttemptProgress,
  ApplicationReviewCard,
  ApplicationRow,
  CandidateProfile,
  JobFinderSettings,
  JobSearchPreferences,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createApplyFormPreparer } from "../../applying/preparation/agent-application-preparation";
import { buildApplyLetterDependencies } from "../../applying/preparation/agent-application-preparation";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type { readApplicationLinkedAnswers } from "./application-linked-answers";
import type { checkApplicationSiteQuota } from "../admission/application-admission-quota";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";

type BuildPreparationAttachmentInputInput = {
  earlySiteCooldown: NonNullable<
    ReturnType<typeof checkApplicationSiteQuota>
  >["earlySiteCooldown"];
  deps: ApplicationServiceDeps;
  facts: Omit<ExecuteApplicationFlowInput, "prepareApplicationForm">;
  profile: CandidateProfile;
  runSettings: JobFinderSettings;
  searchPreferences: JobSearchPreferences;
  initialAnswers: NonNullable<
    ReturnType<typeof readApplicationLinkedAnswers>
  >["initialAnswers"];
  confirmedUploadFields: (row: ApplicationRow) => string[];
  row: ApplicationRow;
  retainedReview: ApplicationReviewCard | null;
  verifiedUploadReceipts: ReturnType<typeof collectVerifiedUploadReceipts>;
  previous: NonNullable<
    Awaited<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  earlierAttemptProgress: ReturnType<
    ApplicationStore["earlierAttemptProgress"]
  >;
  uncertainSendIds: Set<string>;
  sendFacts: (
    snapshot: NonNullable<ApplicationAttemptProgress["sends"]>[number],
  ) => {
    sendCallId: string;
    observation: NonNullable<
      ApplicationAttemptProgress["sends"]
    >[number]["observation"];
    afterPress?: ReturnType<typeof compactAfterPressObservations>;
    filledValues: { field: string; value: string }[];
  };
  uncertainSendObservations: NonNullable<
    Parameters<typeof createApplyFormPreparer>[0]["uncertainSendObservations"]
  >;
  reportedNonDeliveries: {
    sendCallId: string;
    attemptedAt: string;
    reportedAt: string;
    actionIssued: boolean | null;
    destination: { origin: string; safePath: string };
  }[];
  earlierSend: SubmissionOutcomeRecord[];
  priorWaitingSend: Parameters<
    typeof createApplyFormPreparer
  >[0]["priorWaitingSend"];
};

export function buildPreparationAttachmentInput(
  state: BuildPreparationAttachmentInputInput,
) {
  const {
    earlySiteCooldown,
    deps,
    facts,
    profile,
    runSettings,
    searchPreferences,
    initialAnswers,
    confirmedUploadFields,
    row,
    retainedReview,
    verifiedUploadReceipts,
    previous,
    earlierAttemptProgress,
    uncertainSendIds,
    sendFacts,
    uncertainSendObservations,
    reportedNonDeliveries,
    earlierSend,
    priorWaitingSend,
  } = state;

  return {
    siteQuotaCooldown: earlySiteCooldown,
    letters: buildApplyLetterDependencies({
      aiClient: deps.aiClient,
      documentManager: deps.documentManager,
      job: facts.job,
      profile,
      settings: runSettings,
      searchPreferences,
      reusableAnswers: initialAnswers,
    }),
    uploadsConfirmedByPerson: confirmedUploadFields(row),
    earlierAttachments: retainedReview?.attachments ?? [],
    priorUploadReceipts: verifiedUploadReceipts,
    earlierActivity: stripPreparedSnapshotCheckpoints(
      previous?.execution.checkpoints,
    ),
    earlierAttemptProgress: earlierAttemptProgress.map(
      ({
        sends,
        usage: _usage,
        uploadReceipts: _uploadReceipts,
        invalidatedUploadReceipts: _invalidatedUploadReceipts,
        ...progress
      }) => {
        void _usage;
        void _uploadReceipts;
        void _invalidatedUploadReceipts;
        const settledSends = sends
          ?.filter(({ sendCallId }) => !uncertainSendIds.has(sendCallId))
          .map(sendFacts);
        return {
          ...progress,
          ...(settledSends?.length ? { sends: settledSends } : {}),
        };
      },
    ),
    uncertainSendObservations,
    reportedNonDeliveries,
    priorUncertainSendIds: earlierSend
      .filter((send) => !isWaitingSendOutcome(send))
      .map((send) => send.idempotencyKey),
    priorWaitingSend,
  } satisfies Partial<Parameters<typeof createApplyFormPreparer>[0]>;
}
