import { randomUUID } from "node:crypto";

import {
  ApplicationAuthorityReadinessSchema,
  SubmissionEvidenceDestinationSchema,
  type ApplicationAuthorityReadiness,
} from "@nestor/contracts";
import { readSavedApplicationAnswers } from "@nestor/db/applications";
import { readProfileWithRevision, type SendGuards } from "@nestor/db/job-store";
import { applicationIdentity } from "@nestor/job-finder/application-identity";
import { getJobStore } from "../job-store";
import { getSendGuards } from "../send-guards";
import { getApplicationStore } from "./application-store";

import { getEmbeddedBrowser } from "../browser/embedded-browser";
import {
  JobFinderApplicationAuthorityError,
  type JobFinderApplicationAuthorityService,
  type AuthorityRecords,
  type CreateJobFinderApplicationAuthorityServiceOptions,
} from "./authority/authority-contract";
import {
  buildAnswerSummary,
  summarizeApprovedSnapshot,
} from "./authority/authority-answer-policy";
import {
  parseClockValue,
  create,
  update,
  replaceUsed,
  revoke,
} from "./authority/authority-grants";
import {
  getReadiness,
  approveCurrentAnswers,
  list,
  get,
} from "./authority/authority-answers";
import { resolveSubmissionOutcome } from "./authority/authority-submission-outcomes";

/** The records over the open job store. */
export function readAuthorityRecords(
  guards: SendGuards = getSendGuards(),
): AuthorityRecords {
  return {
    ...guards,
    getProfileWithRevision: () =>
      Promise.resolve().then(() => readProfileWithRevision(getJobStore())),
  };
}

/**
 * Creates the management-only authority slice. It deliberately owns no
 * preflight, grant, arm, navigation, or final-submit operation.
 */
export function createJobFinderApplicationAuthorityService(
  options: CreateJobFinderApplicationAuthorityServiceOptions,
): JobFinderApplicationAuthorityService {
  const suppliedRepository = options.repository;
  const resolveRepository =
    options.resolveRepository ??
    (suppliedRepository
      ? () => Promise.resolve(suppliedRepository)
      : () =>
          Promise.reject(
            new JobFinderApplicationAuthorityError(
              "repository_unavailable",
              "The send records are unavailable.",
            ),
          ));
  const readSavedAnswers = options.readSavedAnswers ?? (() => []);
  const now = options.now ?? (() => new Date().toISOString());
  const idFactory = options.idFactory ?? randomUUID;

  // Serialize the list-then-CAS create check within this one main-process
  // service. Repository CAS still protects revisions and revocation.
  let mutationTail = Promise.resolve();
  function withMutationLock<TResult>(
    operation: () => Promise<TResult>,
  ): Promise<TResult> {
    const run = mutationTail.then(operation, operation);
    mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function deriveReadiness(
    repository: AuthorityRecords,
  ): Promise<ApplicationAuthorityReadiness> {
    const state = await repository.getProfileWithRevision();
    const [approvedSnapshot, activeAuthority] = await Promise.all([
      repository.getLatestApplicationAnswerSnapshot(state.profile.id),
      repository
        .listApplicationAuthorityEnvelopes({ status: "active" })
        .then((envelopes) => envelopes[0] ?? null),
    ]);
    const { current } = buildAnswerSummary(
      state.profile,
      state.revision,
      readSavedAnswers(),
    );
    const approvedSummary = summarizeApprovedSnapshot(approvedSnapshot);
    const answerApprovalStatus =
      current.entryCount === 0
        ? "missing_answers"
        : approvedSnapshot === null
          ? "not_approved"
          : approvedSnapshot.digest !== current.digest
            ? "stale"
            : "current";
    const blockers: ApplicationAuthorityReadiness["blockers"] = [];
    if (current.entryCount === 0) {
      blockers.push({ code: "no_reusable_answers", remediation: "profile" });
    } else if (current.missingRequiredKinds.length > 0) {
      blockers.push({
        code: "required_answer_missing",
        remediation: "profile",
      });
    }
    if (approvedSnapshot === null && current.entryCount > 0) {
      blockers.push({
        code: "no_approved_answer_snapshot",
        remediation: "settings",
      });
    } else if (answerApprovalStatus === "stale") {
      blockers.push({
        code: "approved_answer_snapshot_stale",
        remediation: "settings",
      });
    }
    blockers.push({
      code: "elevated_execution_unavailable",
      remediation: "unavailable",
    });
    return ApplicationAuthorityReadinessSchema.parse({
      generatedAt: parseClockValue(now()),
      executionCapability: "prepare_only",
      elevatedExecutionAvailable: false,
      answerApprovalStatus,
      currentAnswers: current,
      approvedSnapshot: approvedSummary,
      activeAuthority: activeAuthority
        ? {
            id: activeAuthority.id,
            revision: activeAuthority.revision,
            status: activeAuthority.status,
            mode: activeAuthority.mode,
          }
        : null,
      blockers,
    });
  }

  const context = {
    withMutationLock,
    resolveRepository,
    readSavedAnswers,
    deriveReadiness,
    now,
    idFactory,
    options,
  };
  const service: JobFinderApplicationAuthorityService = {
    getReadiness: () => getReadiness(context),
    approveCurrentAnswers: (input) => approveCurrentAnswers(context, input),
    list: (input) => list(context, input),
    get: (input) => get(context, input),
    create: (input) => create(context, input),
    update: (input) => update(context, input),
    replaceUsed: (input) => replaceUsed(context, input),
    revoke: (input) => revoke(context, input),
    resolveSubmissionOutcome: (input) =>
      resolveSubmissionOutcome(context, input),
  };

  return service;
}

/** The store names each send's application `application_<row id>`. */
function storeApplicationId(applicationRecordId: string): number | null {
  const id = Number(/^application_(\d+)$/u.exec(applicationRecordId)?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function evidenceDestination(pageUrl: string | null | undefined) {
  if (!pageUrl || !URL.canParse(pageUrl)) return null;
  const { origin, pathname } = new URL(pageUrl);
  const parsed = SubmissionEvidenceDestinationSchema.safeParse({
    origin,
    safePath: pathname,
  });
  return parsed.success ? parsed.data : null;
}

let defaultService: JobFinderApplicationAuthorityService | null = null;

export function getJobFinderApplicationAuthorityService(): JobFinderApplicationAuthorityService {
  defaultService ??= createJobFinderApplicationAuthorityService({
    readSavedAnswers: () => readSavedApplicationAnswers(getJobStore()),
    releaseApplicationPage: (resultId) =>
      getEmbeddedBrowser().releaseOwnedTabs(resultId, { finished: true }),
    applicationSends: {
      read: (applicationRecordId) => {
        const id = storeApplicationId(applicationRecordId);
        if (id === null) return null;
        const applications = getApplicationStore();
        const row = applications.getApplication(id);
        if (!row) return null;
        const receipt = applications.getSubmissionReceipt(id);
        const sendProgress = receipt
          ? applicationIdentity(id, row.attempt).resultId === receipt.resultId
            ? applications.getAttemptProgress(id, row.attempt)
            : applications
                .earlierAttemptProgress(id, row.attempt)
                .find(
                  ({ attempt }) =>
                    applicationIdentity(id, attempt).resultId ===
                    receipt.resultId,
                )
          : undefined;
        const sendReview = sendProgress?.sends?.find(
          ({ sendCallId }) => sendCallId === receipt?.idempotencyKey,
        )?.review;
        const destination =
          evidenceDestination(sendReview?.pageUrl) ??
          receipt?.evidence[0]?.destination ??
          evidenceDestination(applications.getWork(id)?.reviewCard?.pageUrl);
        if (destination) return { receipt, destination };

        // Legacy autonomous sends can have a receipt without a review card.
        const job = getJobStore().getJob(row.jobId);
        return {
          receipt,
          destination:
            evidenceDestination(job?.applyUrl) ?? evidenceDestination(job?.url),
        };
      },
      canResolve: (applicationRecordId, outcome) => {
        const id = storeApplicationId(applicationRecordId);
        return (
          id !== null &&
          getApplicationStore().canResolveUncertainSend(id, outcome)
        );
      },
      resolve: (applicationRecordId, outcome) => {
        const id = storeApplicationId(applicationRecordId);
        if (id !== null)
          getApplicationStore().resolveUncertainSend(id, outcome);
      },
    },
    resolveRepository: () =>
      Promise.resolve().then(() => readAuthorityRecords()),
  });
  return defaultService;
}

export {
  JobFinderApplicationAuthorityError,
  type CreateJobFinderApplicationAuthorityServiceOptions,
  type JobFinderApplicationAuthorityErrorCode,
  type JobFinderApplicationAuthorityService,
} from "./authority/authority-contract";
