import { isDeepStrictEqual } from "node:util";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import { recordEmployerPageLocation } from "../job-search/employer-page-location";
import {
  createModelUsageRecorder,
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderAccessMessage,
  parseUsageSiteId,
  withModelRequestWait,
  withModelUsageContext,
  type ModelRequestWait,
  withoutModelRequestYield,
} from "@nestor/ai-providers";
import { APP_AI_ACCESS, type AiAccessWatch } from "../shared/ai-access-watch";
import {
  applicationIdentity,
  applicationPostingKeys,
} from "./application-identity";
import { saveApplicationLetterEdit } from "./application-letter-edit";
import {
  buildConfirmedSubmissionDetails,
  parseReceiptAttemptNumber,
  resolveSafeSendDestinationUrl,
} from "./confirmed-submission-details";
import {
  buildAttemptUploadReceiptsFromProgress,
  buildAttemptUploadReceiptsFromReview,
  collectVerifiedUploadReceipts,
  filterInvalidatedReviewAttachments,
  filterInvalidatedUploadReceipts,
  resolveSendResume,
  reviewWithVerifiedUploads,
  selectReviewWithSendSnapshot,
} from "../applying/verified-upload-receipts";
import { personSendReportSummary } from "./person-send-report";
import {
  isWaitingSendOutcome,
  listUnsettledApplicationSends,
  partitionEffectiveApplicationSends,
  selectPreferredSendOutcome,
  settleAllUnsettledApplicationSends,
  supplementOwnBrowserIdentityAnswers,
} from "./uncertain-send-settlement";
import {
  buildPreparedApplicationSnapshot,
  buildPreparedSnapshotSendInstruction,
  embedPreparedApplicationSnapshotCheckpoint,
  probePreparedTabLiveness,
  readPreparedApplicationSnapshot,
  stripPreparedSnapshotCheckpoints,
  toFormReplayPreparedSnapshot,
  verifyPreparedResumeArtifact,
  type PreparedTabLivenessProbe,
} from "../applying/prepared-application-snapshot";
import {
  buildApplyFormObservation,
  compactAfterPressObservations,
  retainAfterPressObservations,
  compactResponseText,
  fileUploadProblems,
  isSameEmployer,
  questionPrompt,
  UPLOAD_REPAIR_QUESTION_ID,
  type ApplyAgentResult,
  type ApplyBlocker,
  type ApplyPrePressSnapshot,
} from "@nestor/browser-agent";
import {
  applicationPreparationConcurrency,
  createHttpPageReader,
  loadVerifiedResumeBytes,
  type BrowserSessionRuntime,
  type ExecuteApplicationFlowInput,
} from "@nestor/browser-runtime";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLY_ENDED_WITHOUT_REASON,
  AiBehaviorPreferenceSchema,
  ApplicationResumeArtifactSchema,
  applicationPageUrl,
  browserAgentPermissionsOf,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  eligibilityConflictConfirmKey,
  formatEligibilityConflictConfirmPrompt,
  intendedAccountEmail,
  isEligibilityConflictConfirmKey,
  isUploadRepairPrompt,
  isWebPageUrl,
  jobSiteTarget,
  siteHostKey,
  normalizeEmployerKey,
  normalizeFormQuestionPrompt,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  profileTargetFitsInput,
  resumeDocumentReference,
  SubmissionOutcomeRecordSchema,
  UPLOAD_ATTACHED_ANSWER,
  writesResumesOnShortlist,
  type ApplicationApplyMode,
  type ApplicationAttestationKind,
  type ApplicationAttemptProgress,
  type ApplicationAuthorityEnvelope,
  type ApplicationAutomationMode,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type ApplicationRow,
  type ApplicationStopCause,
  type ApplicationUploadReceipt,
  type ApplyExecutionResult,
  type CandidateApplicationHistory,
  type CandidateProfile,
  type CheckUncertainSendResult,
  type JobDetail,
  type JobFinderSettings,
  type JobSearchPreferences,
  type JobSite,
  type JobSiteProfileReport,
  type NeedsYouKind,
  type NeedsYouTask,
  type OpenApplicationResult,
  type ReadDiscoveryPostingPage,
  type SiteQuotaCooldown,
  type SourceInstructionArtifact,
  type SubmissionOutcomeRecord,
  ownSendReportKey,
} from "@nestor/contracts";
import {
  readFitCompanyApplicationHistory,
  readSameUrlSendLedgerMatches,
  readSavedApplicationAnswers,
  readSavedCountryOptionFallbacks,
  readSavedFitAnswers,
  type ApplicationStore,
} from "@nestor/db/applications";
import {
  createActivityControlStore,
  createActivityStore,
  createJobSitesStore,
  createReplyScheduleStore,
  createResumeStore,
  selectEffectiveSendOutcomes,
  submissionOutcomeOrder,
  type JobStore,
  type ResumeWriteLease,
  type SendGuards,
  type SendKeyPointerForSelection,
} from "@nestor/db/job-store";
import {
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
  sanitizeReopenUrl,
  snapshotObservedMailboxTexts,
  traceApplyLifecycle,
  traceEvent,
  withTraceScope,
} from "@nestor/core/run-trace";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { accumulateApplyUsage, stampApplyTimingAttempt } from "./apply-usage";
import {
  approvedJobResumeIdentity,
  loadApprovedJobResumeBytes,
  loadOriginalResumeBytes,
  originalResumeFileName,
  renderApplicationResume,
  renderReadyJobResume,
} from "../applying/resume-artifacts";

import {
  buildApplyLetterDependencies,
  buildApplyReviewCard,
  createApplyFormPreparer,
  mergeApplyReviewCards,
  originalProfileResume,
  resumeDocumentLabel,
  scopeReviewCardToSameOrigin,
} from "../applying/agent-application-preparation";
import { withApplicationAuthorityGate } from "../applying/application-authority-gate";
import {
  runApplicationSubmissionRuntime,
  type ApplicationSubmissionRuntimeInput,
} from "../applying/application-submission-runtime";
import {
  explainSendReason,
  sendPressFacts,
  unpressedSendNote,
} from "./send-attempt-facts";
import { recordReportedSend } from "../applying/record-reported-send";
import { openSavedApplicationForm } from "./open-saved-application-form";
import { REOPENED_FOR_CHECK_REASON } from "./reopen-confirmed-send";
import { decideFactsRecheck } from "./facts-recheck";
import { currentSendOutcomes } from "../applying/current-send-outcomes";
import { authorizeReviewedApplicationOrigin } from "../applying/apply-authority-resolution";
import {
  submitPreparedApplication,
  type SubmitPreparedApplicationRepository,
} from "../applying/apply-submission-handoff";
import { uniqueStrings } from "../shared/shared";
import { resolveApplicationAttachmentsForExecution } from "../applying/workspace-application-attachments";
import {
  buildInstructionGuidance,
  resolveActiveSourceInstructionArtifact,
} from "../job-sites/source-instruction-versions";
import type {
  CandidateAssetResolver,
  JobFinderDocumentManager,
} from "../shared/workspace-service-contracts";
import {
  resolveProfileResumeLevel,
  RESUME_WRITER_VERSION,
  toResumeJob,
  writeResume,
} from "../resumes/write-resume";
import {
  createResumeListingReader,
  PostingClosedError,
  PostingIneligibleError,
  PostingMismatchError,
} from "../resumes/read-resume-listing";
import { createBrowserPostingReader } from "../job-search/browser-listing-read";
import {
  applicationAnswerDependencies,
  profileFactsDigest,
} from "./answer-dependencies";
import {
  describeFormQuestion,
  eligibilityQuestionContext,
  toKnownFormAnswer,
  type FormQuestion,
} from "../applying/questions";

/** The file fields an upload item names, from its words. */
function uploadRepairFields(prompt: string): string[] {
  return prompt
    .replace(/ — upload (?:failed|not confirmed)$/u, "")
    .split(", ")
    .filter(Boolean);
}

function declarationDigest(
  kinds: readonly ApplicationAttestationKind[],
): string {
  return createHash("sha256")
    .update(JSON.stringify([...new Set(kinds)].sort()))
    .digest("hex");
}

export interface ApplicationServiceDeps {
  /** Whether the AI account lets calls through; the app's own by default. */
  aiAccess?: AiAccessWatch;
  /**
   * The platform's own network reading (Electron's `net.isOnline()` on
   * desktop, the same signal Chromium uses to fail page loads with
   * ERR_INTERNET_DISCONNECTED). While it reports no network the queue waits
   * instead of claiming, and an attempt that failed before any send while it
   * reported none goes back in the queue. Without it nothing waits.
   */
  connectivity?: { isOnline(): boolean };
  jobs: JobStore;
  applications: ApplicationStore;
  browser: BrowserSessionRuntime;
  aiClient: JobFinderAiClient;
  documentManager: JobFinderDocumentManager;
  candidateAssets?: CandidateAssetResolver;
  authorityRepository: SubmitPreparedApplicationRepository &
    Pick<
      SendGuards,
      | "listApplicationAuthorityEnvelopes"
      | "getApplicationAuthorityEnvelope"
      | "commitApplicationAuthorityEnvelope"
      | "replaceApplicationAuthorityEnvelope"
    > &
    Partial<Pick<SendGuards, "listSubmissionIdempotencyRecords">>;
  readInputs(): Promise<{
    profile: CandidateProfile;
    settings: JobFinderSettings;
    searchPreferences: JobSearchPreferences;
    sourceInstructionArtifacts?: readonly SourceInstructionArtifact[];
  }>;
  isPaused(): Promise<boolean>;
  isHoldingCurrent(): Promise<boolean>;
  /**
   * Waits for the browser host / CDP target to be ready before claiming the
   * first queued or resumed application after startup. Only called when
   * claimable work exists, so idle startup never opens the browser.
   */
  waitForBrowserReady?(): Promise<void>;
  /** Optional HTTP reader for direct structured ATS JSON verification (defaults to createHttpPageReader). */
  readHttpPage?: ReadDiscoveryPostingPage;
  authorizeSending(input: {
    application: ApplicationRow;
    artifact: ApplicationResumeArtifact;
    job: JobDetail;
    signal: AbortSignal;
    personClicked?: boolean;
  }): Promise<ApplicationAuthorityEnvelope | null>;
  concurrency?: number | (() => number);
  instructionMode?(input: {
    conversationId: string;
    jobId: number;
    mode: ApplicationAutomationMode;
  }): Promise<ApplicationAutomationMode | null>;
  /** Bind a retained handoff, or reopen its own page if the tab was lost. */
  presentAccessPage?(input: {
    application: ApplicationRow;
    pageKey: string;
    task: NeedsYouTask;
    reopenUrl?: string;
  }): void;
  claimReopenedAccessPage?(
    application: ApplicationRow,
    taskId: number,
    owner: string,
  ): Promise<boolean>;
  onError?: (error: unknown) => void;
  /**
   * The person's own Send went through and the site confirmed it. Called just
   * before the form's page (bound under `pageKey`) closes.
   */
  onPersonSent?(sent: {
    applicationId: number;
    jobId: number;
    company: string;
    title: string;
    pageKey: string;
  }): void;
}

/**
 * How often a page waiting on the person is read. A read pulls the whole form
 * across the browser connection; every waiting page every two seconds kept the
 * main process busy with ten waiting, and the app lagged. A page the person
 * just opened or checked is read every two seconds for two minutes.
 */
const WATCH_IDLE_MS = 30_000;
import {
  formatEmployerPacingPauseReason,
  formatSiteQuotaPauseReason,
  readEmployerPacingLimitFromSettings,
  resolvePacingAndCooldownExclusions,
} from "./pacing-and-quota";
import {
  createFormSendReservations,
  expectedApplicationSiteTarget,
  mergeDeferredApplicationIds,
  resolveSiteQueueExclusions,
} from "./site-queue-scheduling";

const WATCH_CLOSE_MS = 2_000;
const WATCH_CLOSE_FOR_MS = 120_000;
const APPLICATION_FACTS_QUIET_MS = 10_000;
/** How long after an uncertain send its mailbox-enabled receipt check runs. */
export const LATE_RECEIPT_CHECK_DELAY_MS = 20 * 60_000;

export { applicationIdentity };

function traceVerificationOutcome(
  receipt: SubmissionOutcomeRecord,
  previous?: SubmissionOutcomeRecord,
) {
  const waiting =
    receipt.browserAction?.reason === "awaiting_email_verification";
  const verification =
    receipt.browserAction?.verificationForm ??
    previous?.browserAction?.verificationForm;
  const url =
    verification?.origin ??
    (waiting
      ? receipt.evidence[0]?.destination.origin
      : previous?.evidence[0]?.destination.origin) ??
    null;
  const sendCallId = receipt.idempotencyKey;
  if (waiting) {
    traceApplyLifecycle({
      event: "verification_wait",
      url,
      sendCallId,
      outcome: "waiting",
    });
  } else if (
    (verification ||
      previous?.browserAction?.reason === "awaiting_email_verification") &&
    (receipt.outcome === "submitted" || receipt.outcome === "not_submitted")
  ) {
    traceApplyLifecycle({
      event: "verification_resolved",
      url,
      sendCallId,
      outcome: receipt.outcome === "submitted" ? "confirmed" : "failed",
    });
  }
}

export interface PriorSiteSendOutcome {
  outcome: SubmissionOutcomeRecord["outcome"];
  attemptedAt: string;
  evidence: string[];
  applicationId?: number;
  company?: string;
  title?: string;
  submittedAt?: string | null;
  postingUrl?: string;
  state?: string;
}

const MAX_PRIOR_SEND_EVIDENCE_CHARS = 300;

function filterClearedReviewAnswers(
  card: ApplicationReviewCard,
  clearedKeys: readonly string[] | undefined,
  clearedLabelList: readonly string[] | undefined,
): ApplicationReviewCard {
  const clearedFieldKeys = new Set(clearedKeys ?? []);
  const clearedLabels = new Set(clearedLabelList ?? []);
  if (!clearedFieldKeys.size && !clearedLabels.size) return card;
  const questionCounts = new Map<string, number>();
  for (const entry of card.answers) {
    const normalizedQuestion = normalizeFormQuestionPrompt(entry.question);
    questionCounts.set(
      normalizedQuestion,
      (questionCounts.get(normalizedQuestion) ?? 0) + 1,
    );
  }
  return {
    ...card,
    answers: card.answers.filter((entry) => {
      if (entry.fieldKey) {
        return !clearedFieldKeys.has(entry.fieldKey);
      }
      const normalizedQuestion = normalizeFormQuestionPrompt(entry.question);
      return !(
        clearedLabels.has(normalizedQuestion) &&
        questionCounts.get(normalizedQuestion) === 1
      );
    }),
  };
}

function compactPriorSendEvidence(value: string): string {
  const safe = compactResponseText(value) ?? value;
  const collapsed = safe.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_PRIOR_SEND_EVIDENCE_CHARS) return collapsed;
  const cutoff = MAX_PRIOR_SEND_EVIDENCE_CHARS - 1;
  const trimmed = collapsed
    .slice(0, cutoff)
    .replace(/\s+\S*$/u, "")
    .trimEnd();
  return `${trimmed || collapsed.slice(0, cutoff).trimEnd()}…`;
}

/** Pick a fresh entry for this posting, never a different application or
 * an expired step in a wizard. The live tab is always preferred to this URL. */
function handoffEntryUrl(
  target: string,
  candidates: Array<string | null | undefined>,
  listing: string,
): string | null {
  const safeTarget = sanitizeReopenUrl(target);
  const posting = URL.parse(safeTarget ?? "");
  const isPublicEntry = (url: string): boolean => {
    const candidate = URL.parse(url);

    if (!candidate || (candidate.pathname === "/" && !candidate.search))
      return false;
    if (
      posting?.search &&
      posting.origin === candidate.origin &&
      posting.pathname === candidate.pathname &&
      !candidate.search
    )
      return false;
    // A named step inside an apply flow (/<job>/apply/cv, /<job>/apply/additional-info,
    // /<job>/apply/step-2) or a verification endpoint depends on an in-flight tab
    // session and fails when opened in a fresh browser; prefer the posting's
    // public entry URL instead. This reads the address's shape rather than a
    // list of step names, so an unlisted step is never handed out, while a
    // root /apply/<posting-slug> or /apply/<id>/<title> entry stays intact.
    const segments = candidate.pathname.split("/").filter(Boolean);
    const apply = segments.findIndex(
      (segment) => segment.toLowerCase() === "apply",
    );
    const step = apply >= 0 ? segments[apply + 1] : undefined;
    if (
      (step !== undefined &&
        ((apply > 0 &&
          /^[a-z]+(?:[-_][a-z]+)*(?:[-_]?\d{1,2})?$/iu.test(step)) ||
          /^step[-_]?\d+$/iu.test(step))) ||
      segments.at(-1)?.toLowerCase() === "verify"
    ) {
      return false;
    }
    // When staying on the same origin as the posting URL, reject redirected
    // session/application paths whose numeric ID disagrees with the posting
    // ID (e.g. .../16934380/apply/cv vs posting .../16981876-...).
    if (posting && candidate.origin === posting.origin) {
      const postingIds: string[] = posting.pathname.match(/\d{4,}/gu) ?? [];
      const candidateIds: string[] = candidate.pathname.match(/\d{4,}/gu) ?? [];
      if (
        postingIds.length > 0 &&
        candidateIds.length > 0 &&
        !postingIds.some((id) => candidateIds.includes(id))
      ) {
        return false;
      }
    }
    return true;
  };
  for (const raw of candidates) {
    const url = sanitizeReopenUrl(raw);
    if (url && isPublicEntry(url)) return url;
  }
  return safeTarget ?? sanitizeReopenUrl(listing);
}

function accessEntryUrl(
  task: NeedsYouTask,
  work: ReturnType<ApplicationStore["getWork"]>,
  target: string,
  listing: string,
): string | null {
  const recorded = [
    task.blockedUrl,
    task.pageUrl,
    work?.reviewCard?.pageUrl,
    work?.execution.replay.lastUrl,
    work?.execution.blocker?.url,
  ];
  if (task.kind === "other") {
    // A manual page action can itself be on a specific wizard step.
    return (
      recorded.map(sanitizeReopenUrl).find(Boolean) ??
      sanitizeReopenUrl(target) ??
      sanitizeReopenUrl(listing)
    );
  }
  return handoffEntryUrl(
    target,
    task.kind === "captcha" ? recorded : [],
    listing,
  );
}

function isSpecificPriorSendUrl(url: string): boolean {
  const parsed = URL.parse(url);
  if (!parsed) return false;
  return (
    parsed.search.length > 1 ||
    parsed.pathname.split("/").filter(Boolean).length >= 2
  );
}

function isApiPathUrl(url: string): boolean {
  const parsed = URL.parse(url);
  if (!parsed) return false;
  const lower = parsed.pathname.toLowerCase();
  return lower.startsWith("/api/") || lower.includes("/api/v");
}

function pickAuthoritativePostingUrl(
  app: CandidateApplicationHistory["applications"][number],
  evidence: readonly { destination: { origin: string; safePath: string } }[],
  origin: string,
): string | undefined {
  const outcomeUrls = [...evidence]
    .reverse()
    .map((item) =>
      sanitizeRecordedUrl(
        `${item.destination.origin}${item.destination.safePath}`,
      ),
    )
    .filter((url): url is string =>
      Boolean(url && isSpecificPriorSendUrl(url)),
    );
  const outcomeMatch =
    outcomeUrls.find(
      (url) => URL.parse(url)?.origin === origin && !isApiPathUrl(url),
    ) ??
    outcomeUrls.find((url) => !isApiPathUrl(url)) ??
    outcomeUrls[0];
  if (outcomeMatch) return outcomeMatch;

  const safeApplyUrl = sanitizeRecordedUrl(app.applyUrl);
  if (safeApplyUrl && isSpecificPriorSendUrl(safeApplyUrl)) {
    return safeApplyUrl;
  }

  const recordedUrls = (app.recordedUrls ?? [])
    .map((url) => sanitizeRecordedUrl(url))
    .filter((url): url is string => Boolean(url));
  const recordedMatch =
    recordedUrls.find(
      (url) =>
        URL.parse(url)?.origin === origin &&
        isSpecificPriorSendUrl(url) &&
        !isApiPathUrl(url),
    ) ??
    recordedUrls.find(
      (url) => isSpecificPriorSendUrl(url) && !isApiPathUrl(url),
    ) ??
    recordedUrls[0];
  if (recordedMatch) return recordedMatch;

  return safeApplyUrl ?? sanitizeRecordedUrl(app.url) ?? undefined;
}

/**
 * Resolves the effective send outcome per idempotency key from the append-only
 * ledger using the same shared `selectEffectiveSendOutcomes` rule as Fit and
 * `sentPages`. Loads `send_keys` once via `listSubmissionIdempotencyRecords`
 * when available instead of reloading the full key table per historical key,
 * falling back to cached `getSubmissionIdempotencyRecord` calls only for
 * minimal test stubs.
 */
async function selectEffectivePriorOutcomes(
  repository: Partial<
    Pick<
      SendGuards,
      "listSubmissionIdempotencyRecords" | "getSubmissionIdempotencyRecord"
    >
  >,
  parsedOutcomes: readonly {
    record: SubmissionOutcomeRecord;
    rowOrder: number;
  }[],
): Promise<SubmissionOutcomeRecord[]> {
  if (parsedOutcomes.length === 0) return [];

  let keyPointers: SendKeyPointerForSelection[] = [];
  if (repository.listSubmissionIdempotencyRecords) {
    const records = await repository.listSubmissionIdempotencyRecords();
    keyPointers = records.map((record) => ({
      idempotencyKey: record.idempotencyKey,
      preflightId: record.preflightId,
      outcomeId: record.outcomeId,
      outcome: record.outcome,
    }));
  } else if (repository.getSubmissionIdempotencyRecord) {
    const distinctKeys = [
      ...new Set(
        parsedOutcomes
          .map(({ record }) => record.idempotencyKey.trim())
          .filter((key) => key.length > 0),
      ),
    ];
    const fetched = await Promise.all(
      distinctKeys.map((key) =>
        repository.getSubmissionIdempotencyRecord!(key),
      ),
    );
    keyPointers = fetched.flatMap((record) =>
      record
        ? [
            {
              idempotencyKey: record.idempotencyKey,
              preflightId: record.preflightId,
              outcomeId: record.outcomeId,
              outcome: record.outcome,
            },
          ]
        : [],
    );
  }

  return selectEffectiveSendOutcomes(
    parsedOutcomes.map(({ record, rowOrder }) => ({
      rowOrder,
      id: record.id,
      jobId: record.jobId,
      outcome: record.outcome,
      idempotencyKey: record.idempotencyKey,
      preflightId: record.preflightId,
      attemptedAt: record.attemptedAt,
      verifiedAt: record.verifiedAt,
      evidence: record.evidence,
      item: record,
    })),
    keyPointers,
  );
}

/** Recorded site evidence is supplied as facts, without interpreting the site's words. */
export async function readPriorSiteSendOutcomes(
  repository: Pick<
    SubmitPreparedApplicationRepository,
    "listSubmissionOutcomeRecords" | "getSubmissionPreflightRecord"
  > &
    Partial<
      Pick<
        SendGuards,
        "listSubmissionIdempotencyRecords" | "getSubmissionIdempotencyRecord"
      >
    >,
  origin: string,
  options?: {
    applications?: readonly CandidateApplicationHistory["applications"][number][];
    company?: string;
  },
): Promise<PriorSiteSendOutcome[]> {
  const outcomes = await repository.listSubmissionOutcomeRecords();
  const allParsedOutcomes = outcomes.flatMap((entry, index) => {
    const parsed = SubmissionOutcomeRecordSchema.safeParse(entry);
    return parsed.success
      ? [
          {
            record: parsed.data,
            rowOrder: submissionOutcomeOrder(entry) ?? index,
          },
        ]
      : [];
  });
  const parsedOutcomes = await selectEffectivePriorOutcomes(
    repository,
    allParsedOutcomes,
  );

  const preflightOriginById = new Map<string, Promise<string | null>>();
  const getPreflightOrigin = (preflightId: string): Promise<string | null> => {
    const existing = preflightOriginById.get(preflightId);
    if (existing) return existing;
    const origin = repository
      .getSubmissionPreflightRecord(preflightId)
      .then((record) => record?.origin ?? null);
    preflightOriginById.set(preflightId, origin);
    return origin;
  };

  return priorSiteSendFacts(
    origin,
    parsedOutcomes,
    getPreflightOrigin,
    options,
  );
}

/** Both views of a press come from one snapshot, including on receipt-only runs. */
export function createApplyHistoryReader(
  applications: ApplicationStore,
  company: string,
  { includeOpenQuestions = true } = {},
) {
  let cached:
    | {
        origin: string;
        history: CandidateApplicationHistory;
        priorSiteSendOutcomes: PriorSiteSendOutcome[];
        openNeedsYouQuestions?: ReturnType<
          ApplicationStore["needsYou"]["openQuestions"]
        >;
      }
    | undefined;
  return async (origin: string) => {
    const { history, outcomes, preflightOrigins } = applications.applyHistory();
    if (cached?.history === history && origin === cached.origin) return cached;
    // The history revision also tracks question edits and application links.
    // Read them before yielding so a turn never combines different revisions.
    const questions = includeOpenQuestions
      ? { openNeedsYouQuestions: applications.needsYou.openQuestions() }
      : {};
    const priorSiteSendOutcomes = await priorSiteSendFacts(
      origin,
      outcomes,
      (id) => Promise.resolve(preflightOrigins.get(id) ?? null),
      { applications: history.applications, company },
    );
    cached = { origin, history, priorSiteSendOutcomes, ...questions };
    return cached;
  };
}

async function priorSiteSendFacts(
  origin: string,
  parsedOutcomes: readonly SubmissionOutcomeRecord[],
  getPreflightOrigin: (id: string) => Promise<string | null>,
  options?: {
    applications?: readonly CandidateApplicationHistory["applications"][number][];
    company?: string;
  },
): Promise<PriorSiteSendOutcome[]> {
  const knownApplications = options?.applications ?? [];
  const byRecordId = new Map(
    knownApplications.map((app) => [`application_${app.id}`, app]),
  );
  const byJobId = new Map(
    knownApplications.map((app) => [String(app.jobId), app]),
  );
  // Pre-collect ALL employers observed on `origin` (target company, known
  // applications, and ledger records matching `origin`) and detect multiple
  // distinct employers pairwise so detection is strictly order-independent.
  const employersOnOrigin = new Set<string>();
  const addOriginEmployer = (company: string | undefined) => {
    const name = company?.trim();
    if (name) employersOnOrigin.add(name);
  };
  addOriginEmployer(options?.company);
  for (const app of knownApplications) {
    const appOrigins = [
      URL.parse(app.applyUrl ?? "")?.origin,
      URL.parse(app.url)?.origin,
      ...(app.recordedUrls?.map((url) => URL.parse(url)?.origin) ?? []),
      ...(app.submissionOutcome?.evidence.map(
        (item) => item.destination.origin,
      ) ?? []),
    ];
    if (!appOrigins.includes(origin)) continue;
    addOriginEmployer(app.company);
  }
  await Promise.all(
    parsedOutcomes.map(async (record) => {
      const app =
        byRecordId.get(record.applicationRecordId) ??
        byJobId.get(record.jobId) ??
        undefined;
      if (!app) return;
      const evidenceOnOrigin = record.evidence.some(
        (item) => item.destination.origin === origin,
      );
      if (evidenceOnOrigin) {
        addOriginEmployer(app.company);
        return;
      }
      if ((await getPreflightOrigin(record.preflightId)) === origin) {
        addOriginEmployer(app.company);
      }
    }),
  );
  const companies = [...employersOnOrigin];
  let multiEmployerOrigin = false;
  for (let i = 0; i < companies.length && !multiEmployerOrigin; i++) {
    for (let j = i + 1; j < companies.length; j++) {
      if (!isSameEmployer(companies[i], companies[j])) {
        multiEmployerOrigin = true;
        break;
      }
    }
  }
  const matchedApplicationIds = new Set<number>();

  const settledIdempotencyKeys = new Set<string>();
  const settledPreflightIds = new Set<string>();
  for (const record of parsedOutcomes) {
    if (record.outcome !== "outcome_uncertain") {
      if (record.idempotencyKey) {
        settledIdempotencyKeys.add(record.idempotencyKey);
      } else if (record.preflightId) {
        settledPreflightIds.add(record.preflightId);
      }
    }
  }

  const history = await Promise.all(
    parsedOutcomes.map(async (record): Promise<PriorSiteSendOutcome | null> => {
      const {
        preflightId,
        idempotencyKey,
        outcome,
        attemptedAt,
        verifiedAt,
        evidence,
        browserAction,
        applicationRecordId,
        jobId,
      } = record;
      if (
        outcome === "outcome_uncertain" &&
        ((idempotencyKey && settledIdempotencyKeys.has(idempotencyKey)) ||
          (!idempotencyKey && settledPreflightIds.has(preflightId)))
      ) {
        return null;
      }
      const app =
        byRecordId.get(applicationRecordId) ?? byJobId.get(jobId) ?? undefined;
      const matchesTargetCompany = Boolean(
        options?.company && app && isSameEmployer(app.company, options.company),
      );
      if (multiEmployerOrigin && options?.company && !matchesTargetCompany) {
        return null;
      }
      const sameOriginEvidence = evidence.filter(
        (item) => item.destination.origin === origin,
      );
      const summaries = sameOriginEvidence.map((item) =>
        compactPriorSendEvidence(item.summary),
      );
      let preflightMatchesOrigin = false;
      if (
        (browserAction?.detail ||
          (outcome === "submitted" && sameOriginEvidence.length === 0)) &&
        (await getPreflightOrigin(preflightId)) === origin
      ) {
        preflightMatchesOrigin = true;
        if (browserAction?.detail)
          summaries.push(compactPriorSendEvidence(browserAction.detail));
      }
      const sameOriginMatch =
        sameOriginEvidence.length > 0 || preflightMatchesOrigin;
      if (outcome === "submitted") {
        if (!sameOriginMatch && !matchesTargetCompany) return null;
        if (matchesTargetCompany && summaries.length === 0) {
          summaries.push(
            ...evidence.map((item) => compactPriorSendEvidence(item.summary)),
          );
          if (browserAction?.detail)
            summaries.push(compactPriorSendEvidence(browserAction.detail));
        }
      } else {
        if (!sameOriginMatch || summaries.length === 0) return null;
      }
      // A refused press does not stand for a send made another way: the
      // application's own receipt is added below unless this record is it.
      if (
        app &&
        (outcome !== "not_submitted" ||
          !app.submissionOutcome ||
          app.submissionOutcome.idempotencyKey === idempotencyKey)
      )
        matchedApplicationIds.add(app.id);
      const postingUrl = app
        ? pickAuthoritativePostingUrl(
            app,
            outcome === "submitted"
              ? evidence
              : (app.submissionOutcome?.evidence ?? []),
            origin,
          )
        : undefined;
      return {
        outcome,
        attemptedAt,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(preflightId ? { preflightId } : {}),
        evidence: uniqueStrings(summaries.filter(Boolean)),
        ...(app
          ? {
              applicationId: app.id,
              company: app.company,
              title: app.title,
              // The time of the send that went out, never beside a refusal.
              submittedAt:
                outcome === "not_submitted"
                  ? null
                  : (app.submittedAt ??
                    (outcome === "submitted"
                      ? (verifiedAt ?? attemptedAt)
                      : null)),
              ...(postingUrl ? { postingUrl } : {}),
              state: app.state,
            }
          : outcome === "submitted" && verifiedAt
            ? { submittedAt: verifiedAt }
            : {}),
      };
    }),
  );

  const results = history.filter(
    (entry): entry is PriorSiteSendOutcome => entry !== null,
  );

  // Also include confirmed submitted applications for the same employer (or
  // single-employer origin) not already represented by a ledger record above.
  for (const app of knownApplications) {
    if (matchedApplicationIds.has(app.id)) continue;
    const isSubmitted = app.submissionOutcome
      ? app.submissionOutcome.outcome === "submitted"
      : app.state === "submitted";
    if (!isSubmitted) continue;
    const matchesCompany = Boolean(
      options?.company && isSameEmployer(app.company, options.company),
    );
    const appOrigins = [
      URL.parse(app.applyUrl ?? "")?.origin,
      URL.parse(app.url)?.origin,
      ...(app.recordedUrls?.map((url) => URL.parse(url)?.origin) ?? []),
      ...(app.submissionOutcome?.evidence.map(
        (item) => item.destination.origin,
      ) ?? []),
    ];
    const matchesOrigin = !multiEmployerOrigin && appOrigins.includes(origin);
    if (!matchesCompany && !matchesOrigin) continue;
    const evidenceSummaries = uniqueStrings(
      (
        app.submissionOutcome?.evidence.map((item) =>
          compactPriorSendEvidence(item.summary),
        ) ?? []
      ).filter(Boolean),
    );
    const postingUrl = pickAuthoritativePostingUrl(
      app,
      app.submissionOutcome?.evidence ?? [],
      origin,
    );
    results.push({
      outcome: "submitted",
      attemptedAt:
        app.submissionOutcome?.attemptedAt ?? app.submittedAt ?? app.updatedAt,
      evidence: evidenceSummaries,
      applicationId: app.id,
      company: app.company,
      title: app.title,
      submittedAt:
        app.submittedAt ??
        app.submissionOutcome?.verifiedAt ??
        app.submissionOutcome?.attemptedAt ??
        null,
      ...(postingUrl ? { postingUrl } : {}),
      state: app.state,
    });
  }

  return results.sort((a, b) => a.attemptedAt.localeCompare(b.attemptedAt));
}

type SendLedger = Pick<SendGuards, "getSubmissionIdempotencyRecord"> & {
  listSubmissionOutcomeRecords(options?: {
    jobId?: string;
  }): Promise<readonly { id?: string; idempotencyKey?: string }[]>;
};

function compareSendResolutions(
  a: SubmissionOutcomeRecord,
  b: SubmissionOutcomeRecord,
): number {
  const resolvedFirst =
    Number(a.outcome === "outcome_uncertain") -
    Number(b.outcome === "outcome_uncertain");
  if (resolvedFirst || a.verifiedAt === b.verifiedAt) return resolvedFirst;
  if (!a.verifiedAt) return 1;
  if (!b.verifiedAt) return -1;
  return Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt);
}

function compareSendAttempts(
  a: SubmissionOutcomeRecord,
  b: SubmissionOutcomeRecord,
): number {
  return (
    Number(b.outcome === "submitted") - Number(a.outcome === "submitted") ||
    Date.parse(b.attemptedAt) - Date.parse(a.attemptedAt) ||
    compareSendResolutions(a, b)
  );
}

function matchesApplicationAttemptLineage(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: Pick<
    SubmissionOutcomeRecord,
    "jobId" | "applicationRecordId" | "runId" | "resultId"
  >,
): boolean {
  const identity = applicationIdentity(row.id, row.attempt);
  if (
    outcome.jobId !== String(row.jobId) ||
    outcome.applicationRecordId !== identity.applicationRecordId ||
    outcome.runId !== identity.runId
  ) {
    return false;
  }
  const match = /^application_(\d+)_attempt_(\d+)$/u.exec(outcome.resultId);
  if (!match) return false;
  const attempt = Number(match[2]);
  return (
    Number(match[1]) === row.id &&
    Number.isSafeInteger(attempt) &&
    attempt >= 0 &&
    attempt <= row.attempt
  );
}

/**
 * This application's highest-precedence active send as the send ledger holds
 * it now (from this attempt or any prior attempt): a confirmed send, or else
 * the latest unsettled uncertain one. Null when no active send is recorded.
 */
export async function recordedSend(
  ledger: SendLedger,
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  currentAttemptOnly = false,
): Promise<SubmissionOutcomeRecord | null> {
  const sends = (
    await currentSendOutcomes(
      ledger,
      await ledger.listSubmissionOutcomeRecords({ jobId: String(row.jobId) }),
    )
  )
    .map((outcome) => SubmissionOutcomeRecordSchema.parse(outcome))
    .filter(
      (outcome) =>
        matchesApplicationAttemptLineage(row, outcome) &&
        (!currentAttemptOnly ||
          outcome.resultId ===
            applicationIdentity(row.id, row.attempt).resultId) &&
        ["submitted", "outcome_uncertain"].includes(outcome.outcome),
    )
    .sort(compareSendAttempts);
  return selectPreferredSendOutcome(sends);
}

/**
 * Reconcile startup rows with the send ledger before preparation recovery runs.
 * Any failed, running, or queued row with an active confirmed or unsettled
 * uncertain send (from this attempt or any prior attempt, including armed sends
 * converted by recoverArmedSubmissionAttempts) settles truthfully to submitted
 * or uncertain so it is never automatically re-queued into a fresh Apply/Send
 * attempt (ADR 0079 Mechanic #4). A handoff (including blocked) stays
 * open unless this exact attempt has a confirmed receipt.
 */
export async function followRecordedSends(
  applications: Pick<ApplicationStore, "listWorkInState" | "followSendLedger"> &
    Partial<Pick<ApplicationStore, "scheduleReceiptCheck">>,
  ledger: SendLedger,
  options?: {
    scheduleInterruptedRunningChecks?: boolean;
    transaction?: <T>(write: () => T) => T;
  },
): Promise<number[]> {
  const runInTx = options?.transaction ?? (<T>(write: () => T) => write());
  const healed: number[] = [];
  for (const state of [
    "failed",
    "running",
    "queued",
    "stopped",
    "needs_you",
  ] as const) {
    // The send may belong to any row, including one outside the default page.
    for (const row of applications.listWorkInState(state, -1)) {
      if (!row.attempt) continue;
      const sent = await recordedSend(ledger, row, state === "needs_you");
      if (
        sent &&
        (sent.outcome === "submitted" ||
          (state !== "stopped" && state !== "needs_you"))
      ) {
        const followed = runInTx(() => {
          if (!applications.followSendLedger(row.id, row.attempt, sent))
            return false;
          if (
            options?.scheduleInterruptedRunningChecks &&
            state === "running" &&
            sent.outcome === "outcome_uncertain" &&
            !isWaitingSendOutcome(sent) &&
            sent.resultId === applicationIdentity(row.id, row.attempt).resultId
          ) {
            applications.scheduleReceiptCheck?.(row.id, row.attempt);
          }
          return true;
        });
        if (followed) healed.push(row.id);
      }
    }
  }
  return healed;
}

/** Shown on a form reopened in the paired browser without a site step. */
const REOPENED_IN_PAIRED_BROWSER =
  "Nestor reopened this application here because its filled page is no longer open. Finish and send it here, or use Refill for review in Nestor to fill it again.";

/** Store rows own admission and progress; the existing engine owns the form and send guards. */
/**
 * What the run started by the person's Send is told. Their press is the
 * instruction to send; the model finds the form's own send control on the
 * page as it is now, restoring what they reviewed if the page lost it.
 */
export const PERSON_SEND_INSTRUCTION =
  'The person reviewed this filled application in Job Finder and pressed Send. Send the exact form the person reviewed as it stands — DO NOT tick, untick, fill, or edit ANY field or optional checkbox unless the site reports a blocking validation error or requests a post-send verification code. The one exception is the person\'s own letter: when this run has an Approved application letter, it is their latest edit and part of what they are sending, so first put it in place of any letter text or earlier letter file still on the form (type "letter" or upload documentId "letter"), and touch nothing else. Send it now, once, with submit_application on the form\'s own final send control as it is on the page. If the page was reloaded, closed or lost answers, first restore only the exact answers and files from the earlier application state (they are what the person reviewed), with the approved letter instead of any earlier letter, then send. Read the send ledger facts first: a send to this posting that is already confirmed or uncertain is not sent again without checking the site.';

/**
 * Instructions for a verification-only AI check on an uncertain send (ADR 0079).
 * The model inspects the employer page/portal and signed-in mailbox (e.g. Gmail
 * in a second tab) and settles the existing sendCallId without re-submitting.
 */
export const UNCERTAIN_SEND_CHECK_INSTRUCTION =
  "Verification-only receipt check for an uncertain send. DO NOT fill out, submit, or re-send this application. Check the retained application page if open and the employer's portal or applied list. If that leaves delivery unclear, check for this posting in the person's signed-in mailbox in a separate tab (Gmail at https://mail.google.com/mail/u/0/). Call record_send_investigation on each source before leaving it. Use inconclusive when a page loads but delivery status is unclear, unavailable only when you cannot access the source. Never record mailbox queries, subjects, message text or verification codes. Then call record_send_outcome for the uncertain sendCallId: 'confirmed' only if you observe explicit proof on the employer site or in the mailbox that this specific posting was received; 'failed' if the employer site or mailbox confirms it was not submitted; or 'uncertain' if receipt still cannot be determined. A status that only says the application is scheduled or will be sent later means delivery was still pending when it was recorded; it confirms nothing until the site's applied list or a message shows this posting was sent or received, and an application the person or site undid or withdrew was not sent. A scheduled interview, assessment or review for this role, or a reply about it, shows the employer received the application. Finish with a concise summary of what you found.";

/**
 * An apply link that is not a web page, told to the run as a fact. No tab
 * opens a mailto: link, so the run starts on the listing; the address,
 * subject and text the link carries are the model's to apply with, from the
 * person's mail in a second tab or however it judges best.
 */
export function applyLinkInstruction(
  job: Pick<JobDetail, "url" | "applyUrl">,
): string | null {
  if (!job.applyUrl || isWebPageUrl(job.applyUrl)) return null;
  let link: URL | null = null;
  try {
    link = new URL(job.applyUrl);
  } catch {
    link = null;
  }
  if (link?.protocol !== "mailto:")
    return `This posting's apply link is ${JSON.stringify(job.applyUrl)}, which is not a web page, so this run opened on the listing at ${job.url}. Read the listing for how it asks applicants to apply.`;
  const params = link.searchParams;
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const to = [decode(link.pathname), ...params.getAll("to")]
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  const cc = params.getAll("cc").join(", ").trim();
  const subject = params.get("subject")?.trim();
  const body = params.get("body")?.trim();
  return [
    `This posting is applied to by email: its apply link is ${JSON.stringify(job.applyUrl)}, an email address rather than a web form, so this run opened on the listing at ${job.url}.`,
    `The application is an email to ${to.join(", ") || "the address the listing names"}`,
    cc ? `, copied to ${cc}` : "",
    subject ? `, with the subject ${JSON.stringify(subject)}` : "",
    body ? `, starting from this text: ${JSON.stringify(body)}` : "",
    ".",
    " Read the listing for anything it asks applicants to send or write. The person's signed-in mail is open to you in a second tab (Gmail composes at https://mail.google.com/mail/?view=cm&fs=1&to=<address>); attach the resume to that email and write its message from the person's facts. That mail client's Send is this application's send control.",
  ].join("");
}

/**
 * Stored fit judgment and any previously observed employer-page location
 * evidence for this posting, supplied as apply facts (ADR 0079) so the model
 * sees known location/eligibility context alongside the raw listing.
 */
export function jobFitFactsInstruction(
  job: Pick<JobDetail, "fitScore" | "fitSummary" | "fitShort" | "facts"> & {
    fit?: JobDetail["fit"];
  },
): string | null {
  const parts: string[] = [];
  if (job.fitScore !== null) parts.push(`fitScore=${job.fitScore}`);
  if (job.fitShort?.trim())
    parts.push(`fitShort=${JSON.stringify(job.fitShort.trim())}`);
  if (job.fitSummary?.trim())
    parts.push(`fitSummary=${JSON.stringify(job.fitSummary.trim())}`);
  if (job.fit?.eligibility)
    parts.push(`fitEligibility=${JSON.stringify(job.fit.eligibility)}`);
  const {
    listingLocation,
    listingCardText,
    employerPageLocation,
    employerPosting,
  } = job.facts ?? {};
  if (listingLocation || listingCardText)
    parts.push(
      `boardListing=${JSON.stringify({ listingLocation, listingCardText })}`,
    );
  if (employerPageLocation)
    parts.push(`employerPageLocation=${JSON.stringify(employerPageLocation)}`);
  if (employerPosting)
    parts.push(`employerPosting=${JSON.stringify(employerPosting)}`);
  if (parts.length === 0) return null;
  return `Stored job fit and location facts (data from a prior assessment, board and employer; verify against the live posting; a low fitScore is never itself an eligibility conflict). Distinguish workplace, hiring area and remote schedule. ${parts.join("; ")}.`;
}

function formatLocalClockWithOffset(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = pad(Math.floor(abs / 60));
  const minutes = pad(abs % 60);
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
  let zone: string | null = null;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && resolved.trim().length > 0) zone = resolved.trim();
  } catch {
    zone = null;
  }
  return zone ? `${local} (${zone})` : local;
}

export function createApplicationService(deps: ApplicationServiceDeps) {
  const { jobs, applications, browser } = deps;
  /**
   * Shows what Apply's AI request is waiting on while it fills in a form,
   * and nothing once the model answers, the run ends or it is stopped.
   */
  const observeModelWait = async <T>(
    row: { id: number; attempt: number },
    work: () => Promise<T>,
  ): Promise<T> => {
    let ended = false;
    const report = (wait: ModelRequestWait | null) => {
      try {
        applications.setModelWait(row.id, row.attempt, wait);
      } catch {
        // A status line cannot change the run.
      }
    };
    try {
      return await withModelRequestWait((wait) => {
        if (!ended) report(wait);
      }, work);
    } finally {
      ended = true;
      report(null);
    }
  };
  let sharedHttpPageReader: ReadDiscoveryPostingPage | null =
    deps.readHttpPage ?? null;
  const getHttpPageReader = (): ReadDiscoveryPostingPage => {
    sharedHttpPageReader ??= createHttpPageReader();
    return sharedHttpPageReader;
  };
  const listingDiscovery = (job: JobDetail) => {
    const first = [...job.sightings].sort((a, b) =>
      a.seenAt.localeCompare(b.seenAt),
    )[0];
    return {
      label: first?.sourceLabel ?? job.sourceLabel,
      // Site settings are editable; only the historical sighting is evidence.
      url: first?.url ?? job.url,
    };
  };
  const resumes = createResumeStore(jobs);
  const active = new Map<number, AbortController>();
  const reserveForm = createFormSendReservations();

  // Both send paths reserve the observed target before arming and release
  // it only after the submission runtime has written the ledger outcome.
  async function submitOnObservedForm(
    input: ApplicationSubmissionRuntimeInput,
  ) {
    const runtime = input.browserRuntime;
    let release: (() => void) | undefined;
    try {
      return await runApplicationSubmissionRuntime({
        ...input,
        browserRuntime: {
          ...runtime,
          observeApplicationForm: async (...args) => {
            const form = await runtime.observeApplicationForm(...args);
            release = await reserveForm(form, input.signal);
            return form;
          },
        },
      });
    } finally {
      release?.();
    }
  }

  const activeRunState = new Map<
    number,
    {
      jobId: number;
      attempt: number;
      artifact: ApplicationResumeArtifact | null;
      siteKey: string | null;
      postingKeys: string[];
      hasOpenPress: () => boolean;
      hasUnconfirmedSend: () => boolean;
    }
  >();
  const activeWriteLeases = new Map<number, ResumeWriteLease>();
  const personSends = new Map<number, Set<AbortController>>();
  const waiting = new Map<number, number>();
  // Chrome can show Continue before the run has persisted its Needs you item.
  const pendingAccessReturns = new Set<string>();
  function continueAccess(row: ApplicationRow) {
    if (row.state !== "needs_you") return;
    if (
      !applications.needsYou
        .accessForApplication(row.id)
        .some((task) => !task.blockedUrl)
    )
      return;
    watchClosely(row.id);
    applications.retryAccessForPerson(row.id, row.attempt);
  }
  const activityControl = createActivityControlStore(jobs);
  const activityListeners = new Set<(active: boolean) => void>();
  let lastKnownPaused = false;
  let lastReportedActive = false;
  /** When each waiting page is read next, and until when it is read closely. */
  const watchPlan = new Map<number, { next: number; closeUntil: number }>();
  const watchClosely = (id: number) =>
    watchPlan.set(id, { next: 0, closeUntil: Date.now() + WATCH_CLOSE_FOR_MS });
  const opening = new Map<string, Promise<OpenApplicationResult>>();
  const checkingUncertain = new Map<
    number,
    Promise<CheckUncertainSendResult>
  >();
  const checkingUncertainSiteKeys = new Map<number, string | null>();
  const uncertainCheckControllers = new Map<number, AbortController>();
  const workerCount = () => active.size + checkingUncertain.size;
  let siteCooldownWakeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearSiteCooldownWake = () => {
    if (siteCooldownWakeTimer) {
      clearTimeout(siteCooldownWakeTimer);
      siteCooldownWakeTimer = null;
    }
  };
  const scheduleSiteCooldownWake = (nextWakeAt: number | null) => {
    clearSiteCooldownWake();
    if (stopped || nextWakeAt === null) return;
    siteCooldownWakeTimer = setTimeout(
      () => {
        siteCooldownWakeTimer = null;
        wake();
      },
      Math.min(2_147_483_647, Math.max(1, nextWakeAt - Date.now())),
    );
    siteCooldownWakeTimer.unref?.();
  };
  let receiptCheckWakeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearReceiptCheckWake = () => {
    if (receiptCheckWakeTimer) {
      clearTimeout(receiptCheckWakeTimer);
      receiptCheckWakeTimer = null;
    }
  };
  const scheduleReceiptCheckWake = (nextCheckAt: number | null) => {
    clearReceiptCheckWake();
    if (stopped || nextCheckAt === null) return;
    receiptCheckWakeTimer = setTimeout(
      () => {
        receiptCheckWakeTimer = null;
        wake();
      },
      Math.min(2_147_483_647, Math.max(1, nextCheckAt - Date.now())),
    );
    receiptCheckWakeTimer.unref?.();
  };
  /**
   * With mailbox checks on, a send this run left uncertain and that has no
   * check planned gets the existing verification-only receipt check. The
   * scheduled mailbox check reads mail only for confirmed sends. The check
   * waits a little because receipts can arrive late: Wellfound's comes 10–15
   * minutes after the send while its upsell is open. The send is never replayed.
   */
  const planLateReceiptCheck = (row: ApplicationRow): void => {
    if (!createReplyScheduleStore(jobs, "mailbox").read().enabled) return;
    const latest = applications.getApplication(row.id);
    if (
      latest?.attempt !== row.attempt ||
      latest.state !== "uncertain" ||
      latest.receiptCheckPending ||
      latest.receiptCheckInterruption
    )
      return;
    applications.scheduleReceiptCheck(row.id, row.attempt, {
      checkAt: Date.now() + LATE_RECEIPT_CHECK_DELAY_MS,
    });
  };
  const occupiedSiteKeys = (): Set<string> => {
    const keys = new Set<string>();
    for (const state of activeRunState.values()) {
      if (state.siteKey) keys.add(state.siteKey);
    }
    for (const key of checkingUncertainSiteKeys.values()) {
      if (key) keys.add(key);
    }
    return keys;
  };
  const updateActiveSiteKey = (
    id: number,
    attempt: number,
    nextSiteKey: string | null,
  ) => {
    const tracker = activeRunState.get(id);
    if (!tracker || tracker.attempt !== attempt) return;
    if (tracker.siteKey === nextSiteKey) return;
    const previousSiteKey = tracker.siteKey;
    tracker.siteKey = nextSiteKey;
    if (previousSiteKey !== null) wake();
  };
  const updateUncertainCheckSiteKey = (
    id: number,
    nextSiteKey: string | null,
  ) => {
    if (!checkingUncertainSiteKeys.has(id)) return;
    const previousSiteKey = checkingUncertainSiteKeys.get(id) ?? null;
    if (previousSiteKey === nextSiteKey) return;
    checkingUncertainSiteKeys.set(id, nextSiteKey);
    if (previousSiteKey !== null) wake();
  };
  // Read at each pump, so a Speed change applies to the next application.
  const capacity = () =>
    applicationPreparationConcurrency(
      String(
        typeof deps.concurrency === "function"
          ? deps.concurrency()
          : (deps.concurrency ?? 4),
      ),
    );
  const onError =
    deps.onError ?? ((error: unknown) => console.error("[Apply]", error));
  // These requests cannot change until another start. Their rows stay queued.
  const rejectedRequests = new Set<number>();
  const parkRejectedRequest = (row: ApplicationRow) => {
    rejectedRequests.add(row.id);
    if (
      !applications.continuePreparation(
        row.id,
        row.attempt,
        NESTOR_REQUEST_REJECTED_MESSAGE,
      )
    )
      rejectedRequests.delete(row.id);
  };
  let stopped = true;
  let browserReady = !deps.waitForBrowserReady;
  let unsubscribe: (() => void) | null = null;
  let unsubscribePersonSend: (() => void) | null = null;
  let stopWatchingAccess: (() => void) | null = null;
  const access = () => deps.aiAccess ?? APP_AI_ACCESS;
  /** Claims the periodic check may make while the AI account refuses calls. */
  let checksAllowed = 0;
  let checkAccessOnStart = false;
  // The queue pump sees the durable edit once the profile and answers settle.
  const factsRecheck = () => ({
    settledBy: Date.now() - APPLICATION_FACTS_QUIET_MS,
    activeIds: [...active.keys()],
  });
  /**
   * Once the person's facts settle after a change, the model reviews every
   * waiting form against what changed and names the ones to reopen; only
   * those run again. A review that fails is reported and tried again.
   */
  let reviewingFacts = false;
  let factsReviewRetryAt = 0;
  const reviewWaitingForms = async (): Promise<void> => {
    if (stopped || reviewingFacts || Date.now() < factsReviewRetryAt) return;
    if (access().status() === "blocked") return;
    reviewingFacts = true;
    try {
      if (stopped || (await readPaused()) || access().status() === "blocked")
        return;
      const review = applications.factsRecheck.review(
        Date.now() - APPLICATION_FACTS_QUIET_MS,
      );
      if (!review) return;
      if (review.applications.length > 0 && offline()) return;
      const reopen = !review.applications.length
        ? []
        : deps.aiClient.chatWithTools
          ? (await decideFactsRecheck({ aiClient: deps.aiClient, review })).map(
              (entry) => entry.applicationId,
            )
          : // No model to judge: every form with something new reads it.
            review.applications.map((form) => form.applicationId);
      if (stopped) return;
      const reopened = applications.factsRecheck.record(
        review.revision,
        review.considered,
        reopen,
      );
      if (reopened.length && !(await readPaused())) wake();
    } catch (error) {
      factsReviewRetryAt = Date.now() + 60_000;
      if (!stopped) onError(error);
    } finally {
      reviewingFacts = false;
    }
  };
  const isActive = (): boolean => {
    if (active.size > 0 || personSends.size > 0 || checkingUncertain.size > 0) {
      return true;
    }
    if (stopped) return false;
    try {
      if (applications.hasActiveExecution()) {
        return true;
      }
      if (
        !lastKnownPaused &&
        !activityControl.read().paused &&
        access().status() !== "blocked" &&
        !offline() &&
        (applications.hasDueReceiptCheck() ||
          applications.hasClaimableWork(rejectedRequests, factsRecheck()))
      ) {
        return true;
      }
    } catch {
      // The underlying SQLite store may already be closed during teardown.
    }
    return false;
  };
  const notifyActivityChange = (): void => {
    const busy = isActive();
    if (busy === lastReportedActive) return;
    lastReportedActive = busy;
    for (const listener of [...activityListeners]) {
      try {
        listener(busy);
      } catch {
        /* An observer cannot interrupt Apply work. */
      }
    }
  };
  const readPaused = async (): Promise<boolean> => {
    const paused = await deps.isPaused();
    lastKnownPaused = paused;
    return paused;
  };
  class AggressiveApprovalInvalidatedError extends Error {
    constructor() {
      super(AGGRESSIVE_APPROVAL_REQUIRED_ERROR);
      this.name = "AggressiveApprovalInvalidatedError";
    }
  }
  const matchesCurrentApprovedAggressive = (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ): boolean => {
    const currentResume = resumes.get(jobId);
    const isAggressive =
      candidate?.level === "aggressive" ||
      currentResume?.level === "aggressive";
    if (!isAggressive) return true;
    if (
      !candidate ||
      currentResume?.level !== "aggressive" ||
      currentResume.state !== "ready" ||
      !currentResume.approvedAt ||
      candidate.approvedAt !== currentResume.approvedAt
    ) {
      return false;
    }
    if (currentResume.draft || currentResume.pdfPath) {
      if (!currentResume.pdfPath || !currentResume.pdfSha256) return false;
      if (
        candidate.exportArtifactId !== approvedJobResumeIdentity(currentResume)
      ) {
        return false;
      }
      if (
        candidate.filePath === currentResume.pdfPath &&
        candidate.sha256 &&
        candidate.sha256.toLowerCase() !== currentResume.pdfSha256.toLowerCase()
      ) {
        return false;
      }
    }
    return true;
  };
  const isResumeApplyReady = (jobId: number): boolean =>
    resumes.applyReadyIds([jobId]).has(jobId);
  const resumeForPress = (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    const { version, file } = resolveSendResume(
      artifact,
      attachments,
      (id, digest) =>
        applications.findResumeArtifact(row.id, id, row.attempt, digest),
    );
    return {
      version,
      loadBytes: () =>
        loadVerifiedResumeBytes({
          ...version,
          filePath: file.filePath,
          fileName: file.fileName,
          sha256: file.sha256,
        }),
    };
  };
  /**
   * Applications the AI account refused go back in the queue, through the
   * same path as Try again: all of them once calls go through again, or the
   * oldest as the check while it still refuses. Each is tried once per
   * recovery; the queue runs them at its normal pace.
   */
  const retryRefusedApplications = (only?: "oldest"): boolean => {
    if (stopped) return false;
    let queued = false;
    for (const row of applications.listWorkInState("failed", -1)) {
      if (!isAiProviderAccessMessage(row.error)) continue;
      if (!isResumeApplyReady(row.jobId)) continue;
      if (!queued && !deps.aiClient.getStatus("apply").ready) return false;
      if (
        applications.retryPreparation(row.id, row.attempt, { automatic: true })
      )
        queued = true;
      if (queued && only) break;
    }
    if (queued) wake();
    return queued;
  };
  /** The platform reports no network at all; without the signal, never. */
  const offline = (): boolean => deps.connectivity?.isOnline() === false;
  /** Running attempts during which the platform reported no network. */
  const lostNetwork = new Set<number>();
  /** Reads the platform's network state; while it is down, every running attempt saw it. */
  const noteConnectivity = (): boolean => {
    const down = offline();
    if (down) {
      for (const [id, run] of activeRunState) {
        lostNetwork.add(id);
        // During the press the ledger can already be armed while the row
        // still says Running. A quit now must not lose the need to check it.
        if (run.hasOpenPress() || run.hasUnconfirmedSend())
          applications.scheduleReceiptCheck(id, run.attempt);
      }
      // A second loss during automatic verification interrupts the read.
      // Keep the same work queued even if the network returns before the
      // browser finishes unwinding the failed request.
      for (const [id, controller] of uncertainCheckControllers) {
        if (
          !controller.signal.aborted &&
          applications.getApplication(id)?.receiptCheckPending
        )
          controller.abort();
      }
    }
    return down;
  };
  /**
   * An attempt that ended Failed while the computer had no network goes back
   * in the queue, through the same path as Try again, and the queue claims it
   * once the platform reports the network back. Only an attempt the ledger
   * shows no confirmed or possible send for: a send that may have reached the
   * employer is never prepared again by our code (ADR 0079 mechanic 4). A
   * Stop, a pause that stops current work, or another attempt keeps it.
   */
  async function requeueAfterNetworkLoss(
    row: ApplicationRow,
    signal: AbortSignal,
  ): Promise<boolean> {
    noteConnectivity();
    if (stopped || signal.aborted || !lostNetwork.has(row.id)) return false;
    // An AI-account refusal keeps its own recovery (retryRefusedApplications).
    const failed = () => {
      const latest = applications.getApplication(row.id);
      return (
        latest?.attempt === row.attempt &&
        latest.state === "failed" &&
        !isAiProviderAccessMessage(latest.error)
      );
    };
    if (!failed()) return false;
    const sent = await recordedSend(deps.authorityRepository, row).then(
      (receipt) => receipt !== null,
      (ledgerError: unknown) => (onError(ledgerError), true),
    );
    if (sent || stopped || signal.aborted || !failed()) return false;
    if (
      !applications.retryPreparation(row.id, row.attempt, { automatic: true })
    )
      return false;
    traceEvent("apply_requeued_after_network_loss", {
      applicationKey: applicationIdentity(row.id, row.attempt).resultId,
    });
    wake();
    return true;
  }
  /** The check while the account refuses: one waiting application, claimed now. */
  const checkWithOneApplication = (): boolean => {
    if (stopped || workerCount() > 0 || lastKnownPaused) return false;
    const waitingRow =
      applications.hasDueReceiptCheck() ||
      retryRefusedApplications("oldest") ||
      (applications.hasClaimableWork(rejectedRequests, factsRecheck()) &&
        deps.aiClient.getStatus("apply").ready);
    if (!waitingRow) return false;
    checksAllowed = access().status() === "blocked" ? 1 : 0;
    wake();
    return true;
  };
  let pumping: Promise<void> | null = null;
  let pumpAgain = false;
  let watching = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function current(row: ApplicationRow): boolean {
    const next = applications.getApplication(row.id);
    return (
      !!next &&
      next.attempt === row.attempt &&
      !["stopped", "failed", "closed", "submitted", "uncertain"].includes(
        next.state,
      )
    );
  }

  async function closePage(id: number, attempt: number): Promise<void> {
    waiting.delete(id);
    await browser.releaseApplicationPageBinding?.(
      "target_site",
      applicationIdentity(id, attempt).resultId,
    );
  }

  /**
   * Release the current attempt's binding and any live earlier attempt's
   * binding for this application (e.g. when a later attempt failed before
   * transferring the tab and the application is now stopped or submitted).
   */
  async function closeAllPages(id: number, maxAttempt: number): Promise<void> {
    await closePage(id, maxAttempt);
    if (maxAttempt <= 1 || !browser.hasApplicationPageBinding) return;
    for (let attempt = maxAttempt - 1; attempt >= 1; attempt -= 1) {
      const key = applicationIdentity(id, attempt).resultId;
      const live = await browser
        .hasApplicationPageBinding("target_site", key)
        .catch(() => false);
      if (live) {
        await browser
          .releaseApplicationPageBinding?.("target_site", key)
          .catch(() => undefined);
      }
    }
  }

  /**
   * Locate the live retained attempt binding for this application that has not
   * been superseded by newer non-failed work (e.g. when a later attempt failed
   * or crashed before transferring ownership of the retained tab).
   */
  async function findLiveRetainedAttempt(
    row: Pick<ApplicationRow, "id" | "attempt">,
    work: ReturnType<ApplicationStore["getWork"]>,
    maxAttempt = row.attempt,
  ): Promise<number | null> {
    if (maxAttempt < 1 || !browser.hasApplicationPageBinding) return null;
    for (let attempt = maxAttempt; attempt >= 1; attempt -= 1) {
      const live = await browser
        .hasApplicationPageBinding(
          "target_site",
          applicationIdentity(row.id, attempt).resultId,
        )
        .catch(() => false);
      if (!live) continue;
      const superseded =
        work !== null &&
        work.attempt > attempt &&
        !["failed", "unsupported"].includes(work.execution.state);
      return superseded ? null : attempt;
    }
    return null;
  }

  async function leaveForPerson(
    row: ApplicationRow,
    reason?: string,
  ): Promise<void> {
    if (!current(row)) return;
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "ready",
      ...(reason ? { error: reason } : {}),
    });
    if (reason || applications.getApplication(row.id)?.state === "submitting")
      applications.submissionRefused(
        row.id,
        row.attempt,
        reason ?? "The form is ready — review it and press Send.",
      );
    const state = applications.getApplication(row.id)?.state;
    // An open file item kept it in Needs you; the person's page stays watched.
    if (state === "needs_you") waiting.set(row.id, row.attempt);
    if (state !== "ready") return;
    const handoff = await browser.handApplicationPageToPerson?.(
      "target_site",
      applicationIdentity(row.id, row.attempt).resultId,
    );
    if (handoff && !handoff.ok) {
      applications.submissionRefused(row.id, row.attempt, handoff.error);
      return;
    }
    waiting.set(row.id, row.attempt);
  }

  async function showAccessPage(row: ApplicationRow): Promise<void> {
    const key = applicationIdentity(row.id, row.attempt).resultId;
    try {
      // Show the retained challenge itself. A missing page stays available
      // through Needs you's Open action; this never restores or navigates it.
      const shown = await browser.focusRetainedApplicationPage?.(
        "target_site",
        key,
      );
      if (!shown || !current(row)) return;
      const handoff = await browser.handApplicationPageToPerson?.(
        "target_site",
        key,
      );
      if (!current(row)) return;
      if (handoff && !handoff.ok) {
        applications.submissionRefused(row.id, row.attempt, handoff.error);
        return;
      }
      const task = applications.needsYou
        .accessForApplication(row.id)
        .find((item) => !item.blockedUrl);
      if (task)
        deps.presentAccessPage?.({ application: row, pageKey: key, task });
      watchClosely(row.id);
    } catch (error) {
      onError(error);
    }
  }

  /**
   * The file fields the person said are attached on the site, from the
   * upload item of the attempt just before this one. The word lasts one
   * attempt and covers only the fields that item named.
   */
  /**
   * The picker choices earlier runs tried and the form refused, minus the
   * questions the person answered in Needs you since the last run. Their
   * answer says the choice is there; the old refusal (often the fence's,
   * before a fix) must not refuse it again, nor make their own pick on the
   * page read as the run's leftover search.
   */
  function pickerAttemptsAfterAnswers(
    row: ApplicationRow,
    execution: ApplyExecutionResult,
  ): ApplyExecutionResult["pickerAttempts"] {
    const answered = new Set(
      execution.questions
        .filter(
          (question) =>
            applications.needsYou.fieldAnswer(row.id, question.id)?.attempt ===
            row.attempt - 1,
        )
        .map((question) => normalizeFormQuestionPrompt(question.prompt)),
    );
    return (execution.pickerAttempts ?? []).map((attempt) =>
      answered.has(attempt.question)
        ? { ...attempt, tried: [], notOffered: [] }
        : attempt,
    );
  }

  function confirmedUploadFields(row: ApplicationRow): string[] {
    const said = applications.needsYou.fieldAnswer(
      row.id,
      UPLOAD_REPAIR_QUESTION_ID,
    );
    if (
      said?.answer !== UPLOAD_ATTACHED_ANSWER ||
      said.attempt !== row.attempt - 1
    )
      return [];
    return uploadRepairFields(said.prompt);
  }

  /**
   * The upload item is done when this run attached a file to every field it
   * names. A run that settled a different field's file, or resumed past the
   * file's step, leaves it alone.
   */
  function uploadRepaired(
    row: ApplicationRow,
    result: ApplyExecutionResult,
    review: ApplicationReviewCard | null,
  ): boolean {
    if (
      result.questions.some(
        (question) =>
          question.id === UPLOAD_REPAIR_QUESTION_ID &&
          question.status === "detected",
      )
    )
      return false;
    const prompt = applications.needsYou.openPrompt(
      row.id,
      UPLOAD_REPAIR_QUESTION_ID,
    );
    if (!prompt) return false;
    const attached = new Set(
      (review?.attachments ?? []).map((attachment) => attachment.field),
    );
    const fields = uploadRepairFields(prompt);
    return fields.length > 0 && fields.every((field) => attached.has(field));
  }

  async function modeFor(
    row: ApplicationRow,
  ): Promise<ApplicationAutomationMode | null> {
    const instruction = applications.instructionFor(row.id);
    const requested = instruction
      ? await deps.instructionMode?.({ ...instruction, jobId: row.jobId })
      : row.mode;
    if (!requested) return null;
    if (requested !== "autonomous_submit") return requested;
    // A queued attempt may predate a change in Settings or a long resume write.
    const { settings } = await deps.readInputs();
    return row.mode === "autonomous_submit" &&
      settings.applicationAutomationMode === "autonomous_submit"
      ? "autonomous_submit"
      : "confirm_before_submit";
  }

  function sourceFor(job: JobDetail): JobSite | null {
    const target = job.applyUrl ?? job.url;
    const sighting =
      job.sightings.find((row) => (row.applyUrl ?? row.url) === target) ??
      job.sightings.find((row) => row.url === job.url);
    const siteId = parseUsageSiteId(sighting?.sourceId);
    return siteId ? createJobSitesStore(jobs).get(siteId) : null;
  }

  /** The saved source whose account and profile this application reuses:
   * the board the job was found on when the application happens there,
   * otherwise a saved site with a reported account on the application's
   * host (a job saved from an open page, or found on another board). */
  function accountSiteFor(
    job: JobDetail,
    sighted: JobSite | null,
  ): JobSite | null {
    const target = job.applyUrl ?? job.url;
    const host = siteHostKey(target);
    if (sighted && host && siteHostKey(sighted.url) === host) return sighted;
    return createJobSitesStore(jobs).findAccountSiteForUrl(target) ?? sighted;
  }

  function siteProfileFor(
    site: JobSite | null,
    artifact: ApplicationResumeArtifact,
    profile: CandidateProfile,
    signal: AbortSignal,
  ) {
    if (!site) return undefined;
    const original =
      artifact.source === "original_upload"
        ? undefined
        : originalProfileResume(profile.baseResume);
    return {
      label: site.label,
      url: site.url,
      original,
      save: (report: JobSiteProfileReport, uploadedDocumentId?: string) => {
        signal.throwIfAborted();
        const originalFileName =
          original && uploadedDocumentId === original.id
            ? original.fileName
            : artifact.source === "original_upload" &&
                (!uploadedDocumentId ||
                  uploadedDocumentId === `document_resume_${artifact.id}`)
              ? artifact.fileName
              : null;
        return Boolean(
          createJobSitesStore(jobs).recordSiteProfile(site.id, site.url, {
            during: "application",
            intendedEmail: intendedAccountEmail(profile),
            originalFileName,
            report,
          }),
        );
      },
    };
  }

  function instructionsFor(
    site: JobSite | null,
    sourceInstructionArtifacts: readonly SourceInstructionArtifact[],
    accountSite?: JobSite | null,
  ): string[] {
    const instructions = site
      ? uniqueStrings([
          site.customInstructions ?? "",
          ...buildInstructionGuidance(
            resolveActiveSourceInstructionArtifact(
              jobSiteTarget(site),
              sourceInstructionArtifacts,
            ),
          ),
        ])
      : [];
    const siteProfile = accountSite?.siteProfile;
    if (accountSite && siteProfile?.report) {
      instructions.push(
        "Earlier job-board profile report, for context only. Check which site, account, role and resume are actually shown. A saved profile does not establish a submission." +
          " " +
          JSON.stringify({
            site: accountSite.label,
            url: accountSite.url,
            reportedAt: siteProfile.reportedAt,
            previousIntendedEmail: siteProfile.intendedEmail,
            reviewedAt: siteProfile.reviewedAt,
            originalFileName: siteProfile.originalFileName,
            report: siteProfile.report,
          }),
      );
    }
    return instructions;
  }

  async function run(row: ApplicationRow, signal: AbortSignal): Promise<void> {
    let job = jobs.getJob(row.jobId);
    // The resume at the person's chosen level, approved or not: approval is
    // their own marker and is recorded with the file, never a condition.
    let resume = resumes.get(row.jobId);
    if (!job) throw new Error("This job is no longer saved.");
    const {
      profile: savedProfile,
      settings,
      searchPreferences,
      sourceInstructionArtifacts = [],
    } = await deps.readInputs();
    const recoverableReadRetry =
      resume?.state === "failed" && resume.recoverableRead === true;
    const onDemandAllowed =
      !writesResumesOnShortlist(settings) || recoverableReadRetry;
    const needsOnDemandResume =
      onDemandAllowed &&
      (!resume || resume.state === "queued" || recoverableReadRetry);
    if (!needsOnDemandResume && resume?.state !== "ready")
      throw new Error(
        "This job's resume is being written again. Apply again once it is ready.",
      );
    const profile = savedProfile;
    const behavior = AiBehaviorPreferenceSchema.parse(
      settings.aiBehavior ?? {},
    ).applying;
    const personSendEarly = applications.isPersonSend(row.id);
    const queuedInBulk = applications.isQueuedInBulk(row.id);
    const earlyTargetOrigin =
      URL.parse(applicationPageUrl(job))?.origin ?? null;
    const earlyCandidateOrigins = [
      ...(earlyTargetOrigin ? [earlyTargetOrigin] : []),
      ...applications.originsForApplications([row.id]),
    ];
    let earlySiteCooldown: SiteQuotaCooldown | null = null;
    for (const candidateOrigin of earlyCandidateOrigins) {
      const match = applications.getActiveSiteQuotaCooldown(candidateOrigin, {
        company: job.company,
      });
      if (match) {
        earlySiteCooldown = match;
        break;
      }
    }
    if (
      !personSendEarly &&
      earlySiteCooldown &&
      (queuedInBulk ||
        Date.parse(row.queuedAt) <= Date.parse(earlySiteCooldown.recordedAt))
    ) {
      applications.pauseRunningForSiteQuota(
        row.id,
        row.attempt,
        formatSiteQuotaPauseReason(earlySiteCooldown),
      );
      return;
    }
    const employerWeeklyLimit = behavior.maxApplicationsPerEmployerPerWeek;
    const earlyPacing = applications.countEmployerApplicationsInWindow(
      job.company,
      undefined,
      { excludeApplicationId: row.id },
    );
    if (
      !personSendEarly &&
      employerWeeklyLimit !== null &&
      (earlyPacing.submittedCount >= employerWeeklyLimit ||
        (queuedInBulk && earlyPacing.totalCount >= employerWeeklyLimit))
    ) {
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: formatEmployerPacingPauseReason(
          job.company,
          employerWeeklyLimit,
        ),
      });
      return;
    }
    const targetLevel =
      resume?.level ??
      resolveProfileResumeLevel({ searchPreferences, settings });
    if (
      targetLevel === "aggressive" &&
      (!resume || resume.state !== "ready" || !resume.approvedAt)
    ) {
      throw new AggressiveApprovalInvalidatedError();
    }
    if (needsOnDemandResume && targetLevel === "original") {
      if (recoverableReadRetry) resumes.requeueFailed(row.jobId);
      const originalLease = resumes.startWritingLease(row.jobId, "original");
      if (originalLease) {
        if (originalLease.level === "original") {
          resumes.finishWriting(row.jobId, null, originalLease);
        } else {
          resumes.requeue(row.jobId, originalLease);
        }
      }
      resume = resumes.get(row.jobId);
      if (!resume || resume.state !== "ready")
        throw new Error(
          "This job's resume is being written again. Apply again once it is ready.",
        );
    }
    // Verify live posting status (closed, waitlist/closed-intake,
    // region-ineligibility, employer cooldown) BEFORE invoking resume_writer,
    // both for on-demand resume generation and for retiring legacy drafts.
    // A person-confirmed Send on a Fill-in-for-me application reuses its
    // prepared/approved resume artifact directly and never re-tailors.
    const isDailyRun = applications.isDailyRunOwned(row.id);
    const conflictConfirmed = applications.isEligibilityConflictConfirmed(
      row.id,
    );
    const eligibilityConflictPolicy = isDailyRun
      ? ("skip" as const)
      : conflictConfirmed ||
          behavior.eligibilityConflictBehavior === "always_apply"
        ? ("always_apply" as const)
        : behavior.eligibilityConflictBehavior;
    const needsLegacyRewrite =
      !personSendEarly &&
      !needsOnDemandResume &&
      resume!.level !== "original" &&
      resume!.draft?.writerVersion !== RESUME_WRITER_VERSION;
    if (
      (needsOnDemandResume && targetLevel !== "original") ||
      needsLegacyRewrite
    ) {
      try {
        job = await createResumeListingReader({
          store: jobs,
          resumes,
          ...(browser.runAgentDiscovery
            ? {
                readPosting: createBrowserPostingReader({
                  browserRuntime: browser,
                  aiClient: deps.aiClient,
                  readInputs: () => deps.readInputs(),
                  readHttpPage: getHttpPageReader(),
                  readCompanyHistory: (company) =>
                    readFitCompanyApplicationHistory(jobs, [company]).get(
                      normalizeEmployerKey(company),
                    ),
                  readSameUrlSendLedgerMatches: (urls) =>
                    readSameUrlSendLedgerMatches(jobs, {
                      urls,
                      excludeApplicationId: row.id,
                    }),
                  readSavedAnswers: () => readSavedFitAnswers(jobs),
                  readCountryOptionFallbacks: (currentCountry) =>
                    readSavedCountryOptionFallbacks(jobs, currentCountry),
                  resolveEligibilityConflictPolicy: () =>
                    eligibilityConflictPolicy,
                  readPriorApplication: (jobId) => {
                    const prior = jobs
                      .sql(
                        `SELECT state, posting_closed, disposition, error FROM applications
                         WHERE job_id = ? AND id <> ? ORDER BY id DESC LIMIT 1`,
                      )
                      .get(jobId, row.id) as
                      | {
                          state: string;
                          posting_closed: number;
                          disposition: string | null;
                          error: string | null;
                        }
                      | undefined;
                    if (prior) {
                      return {
                        state: prior.state,
                        postingClosed: prior.posting_closed === 1,
                        disposition: prior.disposition,
                        error: prior.error,
                      };
                    }
                    // applyJobs / retryPreparation reuse the single applications row per
                    // job_id on retry (resetting error/disposition/posting_closed). Read the
                    // preserved prior_verdict_json first, then retained execution_json (using
                    // the real ApplyExecutionResult schema) or latest tracker note.
                    const retained = jobs
                      .sql(
                        `SELECT prior_verdict_json FROM applications WHERE id = ?`,
                      )
                      .get(row.id) as
                      | { prior_verdict_json: string | null }
                      | undefined;
                    if (retained?.prior_verdict_json) {
                      try {
                        const parsed = JSON.parse(
                          retained.prior_verdict_json,
                        ) as {
                          state?: string;
                          postingClosed?: boolean | number;
                          disposition?: string | null;
                          error?: string | null;
                        };
                        const postingClosed = Boolean(parsed.postingClosed);
                        const disposition = parsed.disposition ?? null;
                        return {
                          state: postingClosed
                            ? "closed"
                            : disposition === "skipped"
                              ? "skipped"
                              : (parsed.state ?? "stopped"),
                          postingClosed,
                          disposition,
                          error: parsed.error ?? null,
                        };
                      } catch {
                        // Malformed legacy JSON should not block live verification.
                      }
                    }
                    if (row.attempt > 1) {
                      const priorDetail = jobs
                        .sql(
                          `SELECT execution_json FROM application_details
                           WHERE application_id = ? AND attempt < ?
                           ORDER BY attempt DESC LIMIT 1`,
                        )
                        .get(row.id, row.attempt) as
                        | { execution_json: string | null }
                        | undefined;
                      if (priorDetail?.execution_json) {
                        try {
                          const parsed = JSON.parse(
                            priorDetail.execution_json,
                          ) as {
                            state?: string;
                            skipReason?: string | null;
                            blocker?: {
                              code?: string;
                              summary?: string;
                              detail?: string | null;
                            } | null;
                            summary?: string;
                            detail?: string;
                          };
                          const blockerObj =
                            parsed.blocker && typeof parsed.blocker === "object"
                              ? parsed.blocker
                              : null;
                          const skipReason =
                            typeof parsed.skipReason === "string" &&
                            parsed.skipReason.trim()
                              ? parsed.skipReason.trim()
                              : null;
                          const postingClosed =
                            blockerObj?.code === "application_closed";
                          const priorError =
                            skipReason ||
                            blockerObj?.detail?.trim() ||
                            blockerObj?.summary?.trim() ||
                            parsed.detail?.trim() ||
                            parsed.summary?.trim() ||
                            null;
                          return {
                            state: postingClosed
                              ? "closed"
                              : skipReason
                                ? "skipped"
                                : (parsed.state ?? "stopped"),
                            postingClosed,
                            disposition: skipReason
                              ? "skipped"
                              : blockerObj && !postingClosed
                                ? "blocked"
                                : null,
                            error: priorError,
                          };
                        } catch {
                          // Malformed legacy JSON should not block live verification.
                        }
                      }
                      const priorNote = jobs
                        .sql(
                          `SELECT title, body FROM tracker_events
                           WHERE job_id = ? ORDER BY at DESC, id DESC LIMIT 1`,
                        )
                        .get(jobId) as
                        | { title: string; body: string | null }
                        | undefined;
                      if (priorNote) {
                        const sanitizedTitle = sanitizeDurableMailboxEvidence(
                          priorNote.title,
                        );
                        const sanitizedBody = priorNote.body
                          ? sanitizeDurableMailboxEvidence(priorNote.body)
                          : null;
                        return {
                          state: "stopped",
                          postingClosed: false,
                          disposition: null,
                          error: sanitizedBody
                            ? `${sanitizedTitle}: ${sanitizedBody}`
                            : sanitizedTitle,
                        };
                      }
                    }
                    return undefined;
                  },
                }),
              }
            : {}),
        })(job, signal, {
          fallbackToSavedOnReadError: true,
        });
      } catch (error) {
        if (error instanceof PostingClosedError) {
          signal.throwIfAborted();
          if (!current(row)) return;
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "closed",
            error: error.message,
          });
          return;
        } else if (error instanceof PostingIneligibleError) {
          signal.throwIfAborted();
          if (!current(row)) return;
          const isConfirmableConflict =
            error.postingResult.category === "place" ||
            (error.postingResult.category === "person_exclusion" &&
              error.exclusionKind === "language");
          if (
            isConfirmableConflict &&
            !isDailyRun &&
            eligibilityConflictPolicy === "always_apply"
          ) {
            // The person already authorized applying with honest answers on
            // this selection; keep the saved listing so Apply can open the
            // live form rather than skipping on a pre-writer place/language
            // verdict.
          } else if (
            isConfirmableConflict &&
            !isDailyRun &&
            eligibilityConflictPolicy === "ask_once"
          ) {
            const confirmKey = eligibilityConflictConfirmKey(row.id);
            const rawOrigin =
              URL.parse(applicationPageUrl(job))?.origin ??
              URL.parse(job.url)?.origin ??
              "";
            const targetOrigin = rawOrigin === "null" ? "" : rawOrigin;
            applications.needsYou.request(
              {
                applicationId: row.id,
                attempt: row.attempt,
                fieldKey: confirmKey,
                kind: "question",
                key: confirmKey,
                scope: { siteOrigin: targetOrigin },
                prompt: formatEligibilityConflictConfirmPrompt({
                  requirement: error.postingResult.reason,
                }),
                input: "choice",
                options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
                reusePrompt: false,
                answerScope: "employer",
                askReason: {
                  kind: "no_source",
                  check: "eligibility_conflict_confirmation",
                  eligibilityConflict: {
                    kind:
                      error.exclusionKind === "language" ? "language" : "place",
                    requirement: error.postingResult.reason,
                  },
                  detail: error.message,
                },
              },
              { reuseAnswers: false, degradeOnConflict: true },
            );
            if (applications.getApplication(row.id)?.state === "needs_you") {
              waiting.set(row.id, row.attempt);
            }
            return;
          } else {
            if (
              !applications.skip(row.id, row.attempt, error.message) &&
              current(row)
            )
              applications.finishPreparation({
                id: row.id,
                attempt: row.attempt,
                state: "failed",
                error: error.message,
              });
            return;
          }
        } else if (error instanceof PostingMismatchError) {
          signal.throwIfAborted();
          if (!current(row)) return;
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "failed",
            error: error.message,
          });
          return;
        } else {
          throw error;
        }
      }
      const freshInputs = await deps.readInputs();
      signal.throwIfAborted();
      if (!current(row)) return;
      const writeProfile = freshInputs.profile;
      const writeSettings = freshInputs.settings;
      const writeSearchPreferences = freshInputs.searchPreferences;
      const freshTargetLevel = resolveProfileResumeLevel({
        settings: writeSettings,
        searchPreferences: writeSearchPreferences,
      });
      if (needsOnDemandResume) {
        if (recoverableReadRetry) resumes.requeueFailed(row.jobId);
        const lease = resumes.startWritingLease(row.jobId, freshTargetLevel);
        if (!lease) {
          const latest = resumes.get(row.jobId);
          if (latest?.state === "ready") {
            resume = latest;
          } else {
            throw new Error(
              "This job's resume is being written again. Apply again once it is ready.",
            );
          }
        } else {
          activeWriteLeases.set(row.jobId, lease);
          const writeController = new AbortController();
          const onParentAbort = () => writeController.abort(signal.reason);
          if (signal.aborted) writeController.abort(signal.reason);
          else signal.addEventListener("abort", onParentAbort, { once: true });
          let supersededByResumeChange = false;
          const stopWatchingLease = jobs.onChange((change) => {
            if (
              change.cause !== "resume" ||
              (change.ids !== null && !change.ids.includes(row.jobId))
            )
              return;
            const currentRow = jobs
              .sql(
                "SELECT level, state, updated_at FROM resumes WHERE job_id = ?",
              )
              .get(row.jobId) as
              | { level: string; state: string; updated_at: number }
              | undefined;
            if (
              !currentRow ||
              currentRow.state !== "writing" ||
              currentRow.level !== lease.level ||
              new Date(currentRow.updated_at).toISOString() !== lease.updatedAt
            ) {
              supersededByResumeChange = true;
              writeController.abort();
            }
          });
          let settled = false;
          try {
            if (lease.level === "original") {
              if (resumes.finishWriting(row.jobId, null, lease)) {
                settled = true;
              }
            } else {
              let draft: Awaited<ReturnType<typeof writeResume>>;
              try {
                draft = await writeResume(deps, {
                  profile: writeProfile,
                  settings: writeSettings,
                  searchPreferences: writeSearchPreferences,
                  job,
                  level: lease.level,
                  signal: writeController.signal,
                });
              } catch (writeError) {
                if (supersededByResumeChange && !signal.aborted) {
                  draft = null;
                } else {
                  throw writeError;
                }
              }
              signal.throwIfAborted();
              if (!current(row)) return;
              if (!supersededByResumeChange) {
                if (!draft) {
                  throw new Error(
                    "The resume writer returned no draft. Nothing was attached.",
                  );
                }
                if (resumes.finishWriting(row.jobId, draft, lease)) {
                  settled = true;
                }
              }
            }
          } finally {
            stopWatchingLease();
            signal.removeEventListener("abort", onParentAbort);
            if (activeWriteLeases.get(row.jobId) === lease) {
              activeWriteLeases.delete(row.jobId);
            }
            if (!settled) {
              resumes.requeue(row.jobId, lease);
            }
          }
          if (!settled) {
            const latest = resumes.get(row.jobId);
            if (latest?.state === "ready") {
              resume = latest;
            } else if (jobs.getJob(row.jobId)?.stage !== "shortlisted") {
              throw new Error(
                "This job left Shortlisted while its resume was being written.",
              );
            } else {
              throw new Error(
                "This job's resume is being written again. Apply again once it is ready.",
              );
            }
          } else {
            resume = resumes.get(row.jobId);
            if (!resume || resume.state !== "ready")
              throw new Error(
                "This job's resume is being written again. Apply again once it is ready.",
              );
          }
        }
      } else {
        const draft = await writeResume(deps, {
          profile: writeProfile,
          settings: writeSettings,
          searchPreferences: writeSearchPreferences,
          job,
          level: resume!.level,
          signal,
        });
        signal.throwIfAborted();
        if (!current(row)) return;
        if (!draft)
          throw new Error(
            "The resume writer returned no draft. Nothing was attached.",
          );
        resume = resumes.saveDraft(row.jobId, draft, resume!.updatedAt);
        if (resume.level === "aggressive") {
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "stopped",
            error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
          });
          return;
        }
      }
    }
    if (!resume)
      throw new Error(
        "This job's resume is being written again. Apply again once it is ready.",
      );
    let previous = applications.getWork(row.id);
    // The paired browser that holds this application's latest attempt. Kept
    // apart from `previous`, which a transferred older tab can clear, so
    // Ready, waiting and restarted forms keep running in that browser.
    const companionOwner = previous?.execution.companionBrowserId;
    const preparedSnapshot = personSendEarly
      ? readPreparedApplicationSnapshot(previous, job)
      : null;
    // An interrupted run can have a file on the employer's form before it
    // has saved any execution result. Reuse the recorded file independently.
    const existingArtifact =
      previous?.resumeArtifact ?? applications.getResumeArtifact(row.id);
    const preparedArtifactMatchesCurrentApproval = (
      candidate: ApplicationResumeArtifact,
    ): boolean => matchesCurrentApprovedAggressive(row.jobId, candidate);
    const verifiedPreparedArtifact =
      preparedSnapshot &&
      existingArtifact &&
      existingArtifact.id === preparedSnapshot.resumeArtifact.id &&
      [existingArtifact, existingArtifact.docx].some(
        (copy) =>
          copy?.filePath === preparedSnapshot.resumeArtifact.filePath &&
          copy.sha256?.toLowerCase() ===
            preparedSnapshot.resumeArtifact.sha256.toLowerCase(),
      ) &&
      preparedArtifactMatchesCurrentApproval(existingArtifact) &&
      (await verifyPreparedResumeArtifact(preparedSnapshot)).ok
        ? existingArtifact
        : null;
    if (
      resume.level === "aggressive" &&
      (resume.state !== "ready" ||
        !resume.approvedAt ||
        (resume.draft && (!resume.pdfPath || !resume.pdfSha256)))
    ) {
      throw new AggressiveApprovalInvalidatedError();
    }
    if (
      personSendEarly &&
      existingArtifact?.level === "aggressive" &&
      !verifiedPreparedArtifact
    ) {
      throw new AggressiveApprovalInvalidatedError();
    }
    let artifact: ApplicationResumeArtifact;
    if (verifiedPreparedArtifact) {
      artifact = verifiedPreparedArtifact;
    } else if (resume.draft && !resume.pdfPath) {
      // Written and not approved: rendered now, as approval would render it.
      artifact = await renderReadyJobResume({
        resume,
        profile,
        job: toResumeJob(job),
        settings,
        documentManager: deps.documentManager,
        existingArtifact,
        signal,
      });
    } else {
      // The PDF made at approval, or the imported file for Original.
      const filePath = resume.pdfPath ?? profile.baseResume.storagePath;
      if (!filePath)
        throw new Error(
          "Your resume file is unavailable. Import or export it again.",
        );
      const exportIdentity = resume.pdfPath
        ? approvedJobResumeIdentity(resume)
        : null;
      const bytes = exportIdentity
        ? await loadApprovedJobResumeBytes(
            resume,
            exportIdentity,
            resume.pdfSha256!.toLowerCase(),
          )
        : await loadOriginalResumeBytes(profile.baseResume);
      const digest = createHash("sha256").update(bytes).digest("hex");
      artifact = ApplicationResumeArtifactSchema.parse({
        id: `resume_${row.jobId}_${digest}`,
        jobId: String(row.jobId),
        source: resume.pdfPath === null ? "original_upload" : "tailored_export",
        sourceDocumentId:
          resume.pdfPath === null ? profile.baseResume.id : null,
        exportArtifactId: exportIdentity,
        fileName: resume.pdfPath
          ? basename(filePath)
          : originalResumeFileName(profile.baseResume),
        filePath,
        sha256: digest,
        approvedAt: resume.approvedAt,
        level: resume.level,
      });
    }
    const renderedResume = await renderApplicationResume({
      artifact,
      resume,
      profile,
      job: toResumeJob(job),
      settings,
      documentManager: deps.documentManager,
      existingArtifact,
      signal,
    });
    artifact = renderedResume.artifact;
    signal.throwIfAborted();
    if (!current(row)) return;
    if (!matchesCurrentApprovedAggressive(row.jobId, artifact)) {
      throw new AggressiveApprovalInvalidatedError();
    }
    const runTracker = activeRunState.get(row.id);
    if (runTracker && runTracker.attempt === row.attempt) {
      runTracker.artifact = artifact;
    }
    // Persist the declaration and apply-policy settings this attempt actually saw so an older
    // card gets revisited once, including after a restart.
    const profileDigest = `${profileFactsDigest(savedProfile)}:${declarationDigest(behavior.preApprovedDeclarations)}:${behavior.representMe ? "rep1" : "rep0"}:${eligibilityConflictPolicy}${behavior.workHistoryComplete ? ":cv1" : ""}`;
    const describeForRun = (question: FormQuestion) => {
      return describeFormQuestion(question, job, profile);
    };
    if (
      !applications.setResumeArtifact(
        row.id,
        row.attempt,
        artifact,
        profileDigest,
      )
    )
      return;
    // An email apply link has no site; the run starts on the listing.
    const target = applicationPageUrl(job);
    applications.recordOrigin(row.id, new URL(target).origin);
    applications.recordOrigin(row.id, new URL(job.url).origin);
    // A reviewed Send is a direct instruction for this retained form only.
    const personSend = applications.isPersonSend(row.id);
    const reviewRefill = applications.isReviewRefill(row.id);
    const requestedMode = personSend ? "autonomous_submit" : await modeFor(row);
    if (!requestedMode)
      throw new Error("The instruction for this application was withdrawn.");
    // Refill and any automatic retries wait for the person to send.
    const mode = reviewRefill ? "confirm_before_submit" : requestedMode;
    const sends = mode === "autonomous_submit";
    const runSettings: JobFinderSettings = {
      ...settings,
      applicationAutomationMode:
        mode === "prepare_only" ? "confirm_before_submit" : mode,
    };
    let envelope = sends
      ? await deps.authorizeSending({
          application: row,
          artifact,
          job,
          signal,
          ...(personSend ? { personClicked: true } : {}),
        })
      : null;
    const identity = applicationIdentity(row.id, row.attempt);
    const sourceSite = sourceFor(job);
    const accountSite = accountSiteFor(job, sourceSite);
    const instructions = instructionsFor(
      sourceSite,
      sourceInstructionArtifacts,
      accountSite,
    );
    const applyLink = applyLinkInstruction(job);
    if (applyLink) instructions.push(applyLink);
    const fitFacts = jobFitFactsInstruction(job);
    if (fitFacts) instructions.push(fitFacts);
    if (personSend) instructions.push(PERSON_SEND_INSTRUCTION);
    if (reviewRefill) {
      instructions.push(
        "The person chose Refill for review. Restore this unsent draft for them to inspect. Do not submit. Use the earlier attempt’s answers and attachment records, check what this page has kept, and put back the same answers and files where missing. Return to the previous step if possible. Leave missing personal facts for the person, keep their outstanding questions and finish with the form open for review.",
      );
    }
    const siteStep = previous?.accessRecheck
      ? applications.needsYou
          .accessForApplication(row.id)
          .find((task) => !task.blockedUrl)
      : undefined;
    // Without a bound tab, expired sign-in and MFA addresses are poor entry
    // points. Use the posting for a fresh visit, preserving recorded form steps.
    let startingUrl =
      siteStep && (siteStep.kind === "other" || siteStep.kind === "captcha")
        ? (accessEntryUrl(siteStep, previous, target, job.url) ?? undefined)
        : reviewRefill
          ? (sanitizeRecordedUrl(previous?.reviewCard?.pageUrl) ?? undefined)
          : undefined;
    let reopenFromAddress = false;
    // A continue keeps the page, and with it the files already attached.
    let keptPage = false;
    let reopenedAccessPage = false;
    let transferredPage: Awaited<
      ReturnType<
        NonNullable<BrowserSessionRuntime["readApplicationPageBinding"]>
      >
    > | null = null;
    let sourceAttempt: number | null = null;
    if (browser.hasApplicationPageBinding) {
      for (let attempt = row.attempt - 1; attempt >= 1; attempt -= 1) {
        if (
          await browser.hasApplicationPageBinding(
            "target_site",
            applicationIdentity(row.id, attempt).resultId,
          )
        ) {
          sourceAttempt = attempt;
          break;
        }
        if (!current(row) || signal.aborted) return;
      }
    } else if (
      row.attempt > 1 &&
      (!previous ||
        !["failed", "unsupported", "submitted"].includes(
          previous.execution.state,
        ))
    ) {
      // Non-native runtimes predating the binding query retain their old transfer path.
      sourceAttempt = previous?.attempt ?? row.attempt - 1;
    }
    if (!current(row) || signal.aborted) return;
    while (sourceAttempt !== null) {
      const sourceKey = applicationIdentity(row.id, sourceAttempt).resultId;
      const receipt = applications.getSubmissionReceipt(row.id);
      const supersededByNewerWork =
        previous !== null &&
        previous.attempt > sourceAttempt &&
        !["failed", "unsupported"].includes(previous.execution.state);
      if (
        receipt?.outcome === "submitted" ||
        previous?.execution.state === "submitted" ||
        supersededByNewerWork
      ) {
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error:
            "An earlier application page is still open and may have been sent. Check that page before continuing; Nestor has not opened or sent another application.",
        });
        return;
      }
      const transferred = await browser
        .transferApplicationPageBinding?.(
          "target_site",
          sourceKey,
          identity.resultId,
        )
        .catch(() => false);
      if (!current(row) || signal.aborted) return;
      const sourceStillLive =
        !transferred &&
        (await browser.hasApplicationPageBinding?.("target_site", sourceKey));
      if (!current(row) || signal.aborted) return;
      if (
        !transferred &&
        browser.hasApplicationPageBinding &&
        !sourceStillLive
      ) {
        // The selected tab closed during attachment. Look for an older live tab
        // before allowing a fresh page; a failed attachment is not a retry.
        let remaining: number | null = null;
        for (let attempt = sourceAttempt - 1; attempt >= 1; attempt -= 1) {
          const live = await browser.hasApplicationPageBinding(
            "target_site",
            applicationIdentity(row.id, attempt).resultId,
          );
          if (!current(row) || signal.aborted) return;
          if (live) {
            remaining = attempt;
            break;
          }
        }
        sourceAttempt = remaining;
        continue;
      }
      if (!transferred && sourceStillLive) {
        const sourcePageState = await browser
          .getApplicationPageState?.("target_site", sourceKey)
          .catch(() => null);
        if (sourcePageState?.state === "reopenable") {
          // A saved/hibernated snapshot with no live open tab cannot hold a
          // person's Send press. Release the failed snapshot and fall through
          // to fresh preparation or prepared-snapshot replay.
          await browser
            .releaseApplicationPageBinding?.("target_site", sourceKey)
            .catch(() => undefined);
          if (!current(row) || signal.aborted) return;
          let remaining: number | null = null;
          for (let attempt = sourceAttempt - 1; attempt >= 1; attempt -= 1) {
            const live = await browser.hasApplicationPageBinding?.(
              "target_site",
              applicationIdentity(row.id, attempt).resultId,
            );
            if (!current(row) || signal.aborted) return;
            if (live) {
              remaining = attempt;
              break;
            }
          }
          sourceAttempt = remaining;
          continue;
        }
        const adopted = await browser
          .adoptApplicationPageOwnership?.(
            "target_site",
            sourceKey,
            identity.resultId,
          )
          .catch(() => false);
        if (!current(row) || signal.aborted) return;
        if (!adopted) {
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "failed",
            error:
              "The earlier application page is still open and a send may have been pressed there. Check the site before continuing. Nestor has not opened or sent another application.",
          });
          return;
        }
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error:
            "Nestor could not attach automation to the retained application page. The page and recorded answers are kept. Retry when the connection is available.",
        });
        return;
      }
      if (!current(row) || signal.aborted) return;
      // A newer failed attempt ran on a different page. Its replay and attachment claims cannot describe this older live tab.
      if (transferred && previous && previous.attempt > sourceAttempt)
        previous = null;
      if (transferred) {
        transferredPage =
          (await browser
            .readApplicationPageBinding?.("target_site", identity.resultId)
            .catch(() => null)) ?? null;
        startingUrl = transferredPage?.url ?? startingUrl;
      }
      // The person may already have advanced past verification and edited
      // the form. A GET here would discard that document before observation.
      reopenedAccessPage = Boolean(
        transferred &&
        browser.isReopenedAccessPage?.("target_site", identity.resultId),
      );
      keptPage = Boolean(transferred) && !reopenedAccessPage;
      if (transferred && siteStep) startingUrl ??= target;
      break;
    }
    // The address recorded on a review card survives the browser process.
    // Only an actual binding transfer makes this a continuation of a live tab.
    if (reviewRefill && !keptPage && startingUrl) reopenFromAddress = true;
    if (siteStep && !keptPage && !personSend) {
      // A task reopened by the person can carry their completed challenge,
      // but never proves earlier files and answers survived. A recorded
      // address alone is a fresh visit and has no page binding to require.
      const claimed =
        reopenedAccessPage ||
        (await deps.claimReopenedAccessPage?.(
          row,
          siteStep.id,
          identity.resultId,
        ));
      if (!current(row) || signal.aborted) return;
      if (claimed) startingUrl ??= target;
      reopenFromAddress = !claimed && !!startingUrl;
      instructions.push(
        claimed
          ? "The person reopened this step and handed this tab back. Inspect the current page for their changes. Earlier answers and uploads may be missing."
          : "The earlier tab is gone. This is a fresh visit. Check what the page retained before continuing.",
      );
    }
    if (siteStep && keptPage && !personSend) {
      instructions.push(
        "Inspect this application’s current tab before navigating. The person may have completed the step here or signed in on another tab at this site. Preserve edits and uploads. If this tab still shows an old sign-in screen, check the session from this job’s own posting as needed.",
      );
    }
    let preparedSnapshotProbe: PreparedTabLivenessProbe | null = null;
    if (personSend && preparedSnapshot) {
      preparedSnapshotProbe = probePreparedTabLiveness({
        hasBinding: keptPage,
        page: keptPage ? transferredPage : null,
      });
      if (preparedSnapshotProbe.status !== "live_unchanged") {
        if (keptPage) {
          await browser
            .releaseApplicationPageBinding?.("target_site", identity.resultId)
            .catch(() => undefined);
        }
        keptPage = false;
        startingUrl = preparedSnapshot.jobUrl;
        reopenFromAddress = true;
      }
      instructions.push(
        buildPreparedSnapshotSendInstruction(
          preparedSnapshot,
          preparedSnapshotProbe,
        ),
      );
    }
    const earlierReview = previous?.reviewCard ?? null;
    const retainedReview =
      keptPage && previous && earlierReview
        ? {
            ...earlierReview,
            attachments: earlierReview.attachments.map((file) => {
              // Older cards recorded the catalog ID without a digest.
              const reference = resumeDocumentReference(file.documentId);
              const source =
                !file.savedSha256 && !file.retained && reference
                  ? applications.findResumeArtifact(
                      row.id,
                      reference.artifactId,
                      previous.attempt,
                    )
                  : null;
              const savedSha256 =
                file.savedSha256 ??
                (reference?.format === "docx"
                  ? source?.docx
                  : source
                )?.sha256?.toLowerCase();
              return {
                ...file,
                retained: true as const,
                ...(savedSha256 ? { savedSha256 } : {}),
              };
            }),
          }
        : null;
    const origin = new URL(target).origin;
    const allowedOrigins = new Set([
      origin,
      new URL(job.url).origin,
      ...(envelope?.allowedOrigins ?? []).map((value) => new URL(value).origin),
    ]);
    const attachmentArtifacts = await resolveApplicationAttachmentsForExecution(
      {
        jobId: String(job.id),
        resolver: deps.candidateAssets,
        questionRecords: [],
        answerRecords: [],
      },
    );
    if (renderedResume.docx?.ok) {
      const docx = renderedResume.docx;
      attachmentArtifacts.unshift({
        assetId: `${artifact.id}_docx`,
        questionId: null,
        sha256: docx.sha256,
        fileName: docx.fileName,
        mime: docx.mimeType,
        prompt: `${resumeDocumentLabel(artifact)} · Word version`,
        questionKind: "resume",
        assetKind: "resume",
        loadVerifiedBytes: async () => {
          const bytes = await readFile(docx.storagePath);
          if (createHash("sha256").update(bytes).digest("hex") !== docx.sha256)
            throw new Error("The resume's Word copy changed after rendering.");
          return new Uint8Array(bytes);
        },
      });
    }
    const savedAnswers = readSavedApplicationAnswers(jobs, undefined, origin);
    const answerDependencies = applicationAnswerDependencies(
      applications.needsYou,
      row.id,
      origin,
      savedAnswers,
    );
    const readSendHistory = async () =>
      currentSendOutcomes(
        deps.authorityRepository,
        await deps.authorityRepository.listSubmissionOutcomeRecords({
          jobId: String(row.jobId),
        }),
      );
    const previousSends = await readSendHistory();
    const ownSends = previousSends.flatMap((entry) => {
      const parsed = SubmissionOutcomeRecordSchema.safeParse(entry);
      return parsed.success &&
        parsed.data.applicationRecordId === identity.applicationRecordId
        ? [parsed.data]
        : [];
    });
    const reportedNonDeliveries = ownSends.flatMap((send) => {
      if (send.outcome !== "not_submitted") return [];
      const report = send.evidence.find(
        (entry) => entry.kind === "operator_confirmation",
      );
      if (!report) return [];
      return [
        {
          sendCallId: send.idempotencyKey,
          attemptedAt: send.attemptedAt,
          reportedAt: report.observedAt,
          actionIssued: send.browserAction?.actionIssued ?? null,
          destination: report.destination,
        },
      ];
    });
    const earlierAttemptProgress = applications.earlierAttemptProgress(
      row.id,
      row.attempt,
    );
    const findResumeArtifactForUpload = (
      artifactId: string,
      throughAttempt: number,
    ) => applications.findResumeArtifact(row.id, artifactId, throughAttempt);
    const verifiedUploadReceipts = collectVerifiedUploadReceipts({
      currentAttempt: row.attempt,
      earlierAttemptProgress,
      previousReview: earlierReview,
      previousAttempt: previous?.attempt,
      currentArtifact: artifact,
      attachmentArtifacts,
      findResumeArtifact: findResumeArtifactForUpload,
    });
    const earlierSend = ownSends
      .filter((send) => send.outcome === "outcome_uncertain")
      .sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
    const progressForSend = (id: string) =>
      earlierAttemptProgress.findLast(({ sends }) =>
        sends?.some(({ sendCallId }) => sendCallId === id),
      );
    const snapshotFor = (send: SubmissionOutcomeRecord) =>
      progressForSend(send.idempotencyKey)?.sends?.find(
        ({ sendCallId }) => sendCallId === send.idempotencyKey,
      );
    const waitingSends = earlierSend.filter(
      (send) => send.browserAction?.reason === "awaiting_email_verification",
    );
    const waitingSendIds = new Set(
      waitingSends.map((send) => send.idempotencyKey),
    );
    const priorWaitingReceipt = keptPage ? waitingSends[0] : undefined;
    const waitingProgress = priorWaitingReceipt
      ? progressForSend(priorWaitingReceipt.idempotencyKey)
      : undefined;
    const waitingDestination = priorWaitingReceipt?.evidence[0]?.destination;
    const legacyWaitingUrl =
      waitingProgress?.pageUrl ??
      (waitingDestination
        ? waitingDestination.origin + waitingDestination.safePath
        : undefined);
    const priorWaitingSend = priorWaitingReceipt
      ? {
          sendCallId: priorWaitingReceipt.idempotencyKey,
          pressedAt: priorWaitingReceipt.attemptedAt,
          ...(priorWaitingReceipt.browserAction?.verificationForm
            ? {
                verificationForm:
                  priorWaitingReceipt.browserAction.verificationForm,
              }
            : legacyWaitingUrl
              ? { pageUrl: legacyWaitingUrl }
              : {}),
        }
      : undefined;
    const sendFacts = ({
      review,
      afterPress,
      ...snapshot
    }: NonNullable<ApplicationAttemptProgress["sends"]>[number]) => ({
      ...snapshot,
      ...(afterPress
        ? { afterPress: compactAfterPressObservations(afterPress) }
        : {}),
      filledValues: review.answers.map(({ question, answer }) => ({
        field: question,
        value: answer,
      })),
    });
    const uncertainSendObservations = earlierSend.flatMap((send) => {
      const snapshot = snapshotFor(send);
      return snapshot ? [sendFacts(snapshot)] : [];
    });
    const uncertainSendIds = new Set(
      earlierSend.map((send) => send.idempotencyKey),
    );
    for (const previousSend of previousSends)
      instructions.push(
        waitingSendIds.has(previousSend.idempotencyKey)
          ? `Send ledger: sendCallId=${previousSend.idempotencyKey} is waiting for emailed verification. Continue on the retained verification form if it is still open, or check the employer site for what happened. Record the outcome on that sendCallId.`
          : `Send ledger: a send to this posting at ${previousSend.attemptedAt} is ${previousSend.outcome} (sendCallId=${previousSend.idempotencyKey}).${unpressedSendNote(previousSend)} This is recorded history, not permission to replay it. Check the site's applied list or confirmation before a new send decision. If you find the outcome of this call, use its sendCallId in record_send_outcome or finish.sendOutcome.`,
      );
    const facts: Omit<ExecuteApplicationFlowInput, "prepareApplicationForm"> = {
      ...(instructions.length ? { instructions } : {}),
      job: {
        ...toResumeJob(job),
        // A tab opens only a web page; an email link is in the instructions.
        applicationUrl: isWebPageUrl(job.applyUrl) ? job.applyUrl : null,
      },
      listingDiscovery: listingDiscovery(job),
      profile,
      settings: runSettings,
      resumeArtifact: artifact,
      applicationAttachments: attachmentArtifacts,
      mode: sends && envelope !== null ? "submit_when_ready" : "prepare_only",
      applyAutomationMode: mode,
      submitAuthorized: sends && envelope !== null,
      applicationPageBindingKey: identity.resultId,
      // The review card keeps what each run filled: a closed page comes back
      // from it only when durable recoverable state exists and no post-send
      // verification or uncertain send is active.
      restorableByRefill: !priorWaitingSend && earlierSend.length === 0,
      ...(companionOwner ? { companionBrowserId: companionOwner } : {}),
      idempotencyKey: identity.resultId,
      ...(startingUrl ? { startingUrl } : {}),
      ...(reopenFromAddress ? { reopenFromAddress: true } : {}),
      accountCreationAuthorized:
        browserAgentPermissionsOf(settings).createAccounts,
      readIntendedAccountEmail: async () =>
        intendedAccountEmail((await deps.readInputs()).profile),
      readBrowserPermissions: async () =>
        browserAgentPermissionsOf((await deps.readInputs()).settings),
      applyAllowedOrigins: [...allowedOrigins],
      representMe: behavior.representMe,
      eligibilityConflictPolicy,
      eligibilityConflictConfirmed: conflictConfirmed,
      preApprovedAttestationKinds: behavior.preApprovedDeclarations,
      salaryDisclosure: settings.salaryDisclosure ?? "pause_for_user",
      authorizeReviewedApplicationOrigin: async (nextOrigin) => {
        if (!current(row) || signal.aborted) return null;
        if (!envelope) {
          allowedOrigins.add(nextOrigin);
          applications.recordOrigin(row.id, nextOrigin);
          return true;
        }
        const next = await authorizeReviewedApplicationOrigin({
          repository: deps.authorityRepository,
          envelope,
          jobId: String(job.id),
          origin: nextOrigin,
          now: new Date().toISOString(),
        });
        if (next) {
          envelope = next;
          allowedOrigins.add(nextOrigin);
          applications.recordOrigin(row.id, nextOrigin);
        }
        return next;
      },
    };
    let sentDuringPreparation: SubmissionOutcomeRecord | null = null;
    const preparationSends = new Map<string, SubmissionOutcomeRecord>();
    const retainSend = (receipt: SubmissionOutcomeRecord) => {
      preparationSends.set(receipt.idempotencyKey, receipt);
      sentDuringPreparation = selectPreferredSendOutcome([
        ...preparationSends.values(),
      ]);
    };
    // Guarded sends whose press has not returned a receipt yet. One still
    // open when the run ends is stopped and recorded uncertain, so the row
    // follows the ledger instead of saying Failed with Apply again.
    const openPresses = new Map<string, AbortController>();
    const scheduledCheckSendIds = new Set<string>();
    const activeTracker = activeRunState.get(row.id);
    if (activeTracker && activeTracker.attempt === row.attempt) {
      activeTracker.hasOpenPress = () => openPresses.size > 0;
      activeTracker.hasUnconfirmedSend = () =>
        [...preparationSends.values()].some(
          (send) =>
            send.outcome === "outcome_uncertain" && !isWaitingSendOutcome(send),
        );
    }
    const settleOpenPresses = async () => {
      for (const [idempotencyKey, press] of openPresses) {
        press.abort();
        const recovered = await deps.authorityRepository
          .recoverArmedSubmissionAttempts({
            now: new Date().toISOString(),
            idempotencyKey,
          })
          .catch((error: unknown) => (onError(error), []));
        for (const receipt of recovered) retainSend(receipt);
      }
      openPresses.clear();
    };
    let agent: ApplyAgentResult | null = null;
    let review: ApplicationReviewCard | null = null;
    let currentReview: ApplicationReviewCard | null = null;
    let attemptProgress: ApplicationAttemptProgress | undefined;
    let attemptUploadReceipts: ApplicationUploadReceipt[] = [];
    // A partial review can replace attemptUploadReceipts before settlement.
    let liveUploadReceipts: ApplicationUploadReceipt[] = [];
    const sendSnapshots = new Map<
      string,
      NonNullable<ApplicationAttemptProgress["sends"]>[number]
    >();
    const usageRecorder = createModelUsageRecorder();
    let lastPersistedUsageCalls = 0;
    let confirmedReviewCard: ApplicationReviewCard | null = null;
    let persistedConfirmedReceipt: SubmissionOutcomeRecord | null = null;
    let pendingConfirmedReceipt: SubmissionOutcomeRecord | null = null;
    let persistedConfirmedUsageCalls = 0;
    type ConfirmedWorkCommit = {
      receipt: SubmissionOutcomeRecord;
      reviewCard: ApplicationReviewCard | null;
      calls: number;
    };
    const commitInMemoryProgressState = (outcome: {
      writtenUsageCalls: number | null;
      confirmedWork: ConfirmedWorkCommit | null;
      clearedPending: boolean;
    }) => {
      if (outcome.clearedPending) {
        pendingConfirmedReceipt = null;
      }
      if (
        outcome.writtenUsageCalls !== null &&
        outcome.writtenUsageCalls > lastPersistedUsageCalls
      ) {
        lastPersistedUsageCalls = outcome.writtenUsageCalls;
      }
      if (outcome.confirmedWork) {
        if (outcome.confirmedWork.reviewCard) {
          confirmedReviewCard = outcome.confirmedWork.reviewCard;
        }
        persistedConfirmedReceipt = outcome.confirmedWork.receipt;
        persistedConfirmedUsageCalls = outcome.confirmedWork.calls;
      }
    };
    const hasConfirmedReceipt = (): boolean =>
      persistedConfirmedReceipt !== null || pendingConfirmedReceipt !== null;
    const writeUsageProgressInTx = (
      allowSubmittedOrStopped: boolean,
    ): number | null => {
      const usage = usageRecorder.snapshot();
      if (usage.calls <= 0 || usage.calls <= lastPersistedUsageCalls)
        return null;
      const base: ApplicationAttemptProgress = attemptProgress ?? {
        pageUrl: startingUrl ?? target,
        step: { label: null, index: null, total: null },
        filledFields: [],
        uploadedFiles: [],
      };
      const wrote = applications.saveAttemptProgress(
        row.id,
        row.attempt,
        {
          ...base,
          ...(attemptUploadReceipts.length
            ? { uploadReceipts: attemptUploadReceipts }
            : {}),
          ...(sendSnapshots.size ? { sends: [...sendSnapshots.values()] } : {}),
          usage,
        },
        { allowSubmittedOrStopped },
      );
      return wrote ? usage.calls : null;
    };
    const saveProgress = (progress: ApplicationAttemptProgress) => {
      attemptProgress = progress;
      const usage = usageRecorder.snapshot();
      attemptUploadReceipts = buildAttemptUploadReceiptsFromProgress({
        progress,
        attempt: row.attempt,
        allowCurrentArtifactFilenameFallback: false,
        currentArtifact: artifact,
        attachmentArtifacts,
        findResumeArtifact: findResumeArtifactForUpload,
        priorReceipts: verifiedUploadReceipts,
      });
      liveUploadReceipts = attemptUploadReceipts;
      const committed = jobs.transaction(() => {
        const allowAfterConfirm = hasConfirmedReceipt();
        const wrote = applications.saveAttemptProgress(
          row.id,
          row.attempt,
          {
            ...progress,
            ...(attemptUploadReceipts.length
              ? { uploadReceipts: attemptUploadReceipts }
              : {}),
            ...(sendSnapshots.size
              ? { sends: [...sendSnapshots.values()] }
              : {}),
            ...(usage.calls > 0 ? { usage } : {}),
          },
          { allowSubmittedOrStopped: allowAfterConfirm },
        );
        const { confirmedWork, clearedPending } = syncConfirmedWorkInTx(
          usage.calls,
        );
        return {
          writtenUsageCalls: wrote && usage.calls > 0 ? usage.calls : null,
          confirmedWork,
          clearedPending,
        };
      });
      commitInMemoryProgressState(committed);
    };
    const handoffReview = (card: ApplicationReviewCard | null) =>
      card?.pageUrl
        ? { ...card, pageUrl: sanitizeReopenUrl(card.pageUrl) }
        : card;
    const persistReviewUploadReceipts = (
      card: ApplicationReviewCard | null,
    ) => {
      if (!card?.attachments.length) return;
      const receipts = filterInvalidatedUploadReceipts(
        buildAttemptUploadReceiptsFromReview({
          attachments: card.attachments,
          pageUrl: card.pageUrl ?? attemptProgress?.pageUrl,
          attempt: row.attempt,
          allowCurrentArtifactFilenameFallback: false,
          currentArtifact: artifact,
          attachmentArtifacts,
          findResumeArtifact: findResumeArtifactForUpload,
          priorReceipts: verifiedUploadReceipts,
        }),
        attemptProgress?.invalidatedUploadReceipts,
      );
      if (!receipts.length) return;
      attemptUploadReceipts = receipts;
      const usage = usageRecorder.snapshot();
      const base: ApplicationAttemptProgress = attemptProgress ?? {
        pageUrl: card.pageUrl ?? startingUrl ?? target,
        step: { label: null, index: null, total: null },
        filledFields: [],
        uploadedFiles: card.attachments.map(
          ({ field, fileName, documentId }) => ({
            field,
            fileName,
            ...(documentId ? { documentId } : {}),
          }),
        ),
      };
      const committed = jobs.transaction(() => {
        const allowAfterConfirm = hasConfirmedReceipt();
        const wrote = applications.saveAttemptProgress(
          row.id,
          row.attempt,
          {
            ...base,
            uploadReceipts: attemptUploadReceipts,
            ...(sendSnapshots.size
              ? { sends: [...sendSnapshots.values()] }
              : {}),
            ...(usage.calls > 0 ? { usage } : {}),
          },
          { allowSubmittedOrStopped: allowAfterConfirm },
        );
        const { confirmedWork, clearedPending } = syncConfirmedWorkInTx(
          usage.calls,
        );
        return {
          writtenUsageCalls: wrote && usage.calls > 0 ? usage.calls : null,
          confirmedWork,
          clearedPending,
        };
      });
      commitInMemoryProgressState(committed);
    };
    const shouldRetainFailedApplicationPage = (
      execution: ApplyExecutionResult,
    ): boolean => {
      const technical = agent;
      if (execution.state === "failed" && execution.companionCommandTimeout)
        return (
          current(row) &&
          !signal.aborted &&
          execution.blocker?.code !== "application_closed" &&
          !execution.submittedAt &&
          execution.outcome === null &&
          !["submitted", "outcome_uncertain"].includes(
            applications.getSubmissionReceipt(row.id)?.outcome ?? "",
          )
        );
      return (
        current(row) &&
        !signal.aborted &&
        (technical?.outcome === "stuck" || technical?.outcome === "paused") &&
        (technical.technicalFailure?.code ===
          "question_classification_unavailable" ||
          technical.technicalFailure?.code ===
            "answer_grounding_unavailable") &&
        technical.technicalFailure.retryable &&
        technical.technicalFailure.pageDisposition === "retain" &&
        !!technical.finalUrl &&
        technical.readyToSend === null &&
        technical.pauses.every(
          (pause) => pause.code === "question_needs_you" && !pause.blocker,
        ) &&
        ["failed", "paused"].includes(execution.state) &&
        !execution.submittedAt &&
        execution.outcome === null &&
        !["submitted", "outcome_uncertain"].includes(
          applications.getSubmissionReceipt(row.id)?.outcome ?? "",
        )
      );
    };
    const hasLiveSiteBlocker = (
      blocker: ApplyExecutionResult["blocker"],
    ): boolean =>
      blocker !== null && blocker.code !== "missing_candidate_answer";
    const canReclaimWaitingPage = (
      executionResult: ApplyExecutionResult,
    ): boolean => {
      // Never reclaim a tab holding a post-send verification step, an
      // uncertain/submitted send, or a live site blocker / upload repair.
      // A question-only pause can be refilled on resume unless doing so
      // would lose a later step in a wizard.
      if (
        sentDuringPreparation !== null ||
        preparationSends.size > 0 ||
        priorWaitingSend !== undefined ||
        earlierSend.length > 0 ||
        executionResult.outcome !== null ||
        hasLiveSiteBlocker(executionResult.blocker)
      ) {
        return false;
      }
      const liveRow = applications.getApplication(row.id);
      if (!liveRow || liveRow.attempt !== row.attempt) return false;
      if (liveRow.state !== "ready" && liveRow.state !== "needs_you") {
        return false;
      }
      const liveReceipt = applications.getSubmissionReceipt(row.id);
      if (
        liveReceipt &&
        (liveReceipt.outcome === "outcome_uncertain" ||
          liveReceipt.outcome === "submitted" ||
          liveReceipt.browserAction?.reason === "awaiting_email_verification")
      ) {
        return false;
      }
      if (
        applications.needsYou.accessForApplication(row.id).length > 0 ||
        applications.waitsOnFile(row.id)
      ) {
        return false;
      }
      // Require committed durable work for this exact attempt before allowing
      // waiting-form memory to close the tab.
      const savedWork = applications.getWork(row.id);
      if (!savedWork || savedWork.attempt !== row.attempt) return false;
      if (hasLiveSiteBlocker(savedWork.execution.blocker)) return false;
      // Keep a local wizard open past its first step. The saved answers
      // can be refilled, but its in-memory position cannot be recreated.
      const progress = applications.getAttemptProgress(row.id, row.attempt);
      const position =
        progress?.step.index ??
        savedWork.execution.stepReceipts?.findLast(
          (receipt) => receipt.kind === "final",
        )?.stepIndex;
      if (position && position > 1) return false;
      if (liveRow.state === "ready") {
        return Boolean(
          savedWork.reviewCard ||
          readPreparedApplicationSnapshot(savedWork, job),
        );
      }
      const card = savedWork.reviewCard;
      if (!card) return false;
      return (
        card.answers.length > 0 ||
        card.attachments.length > 0 ||
        card.letter !== null ||
        Boolean(card.pageUrl)
      );
    };
    const openQuestions = applications.needsYou.openFactQuestions(row.id);
    const previousQuestions = new Map(
      previous?.execution.questions.map((question) => [question.id, question]),
    );
    const readLinkedAnswers = () => {
      const localAnswers = [];
      const earlierQuestionAnswers = [];
      for (const field of applications.needsYou.answeredFields(row.id)) {
        if (isEligibilityConflictConfirmKey(field.fieldKey)) continue;
        const question = previousQuestions.get(field.fieldKey);
        const { prompt, answer, options, siteOrigin, country, savedAt } = field;
        if (field.withdrawnAt !== undefined) {
          // The person withdrew it from later forms. Keep it as dated
          // history so the model knows it was given and withdrawn.
          earlierQuestionAnswers.push({
            prompt,
            answer,
            options,
            siteOrigin,
            country,
            savedAt,
            withdrawnAt: field.withdrawnAt,
          });
          continue;
        }
        if (!field.scoped && !question && !field.eligibilityKind) {
          // A later attempt can lose the field. Preserve the dated response
          // as history without inventing a binding, site or jurisdiction.
          earlierQuestionAnswers.push({
            prompt,
            answer,
            options,
            siteOrigin,
            country,
            savedAt,
            ...(field.correctedAt !== undefined
              ? { correctedAt: field.correctedAt }
              : {}),
          });
          continue;
        }
        localAnswers.push({
          ...toKnownFormAnswer(
            {
              id: `${row.id}_${field.fieldKey}`,
              prompt,
              answer,
              local: true,
            },
            question ?? { kind: field.eligibilityKind ?? "other" },
            job.location,
            row.id,
          ),
          context: {
            options: question?.answerOptions ?? options,
            ...(question?.description
              ? { formContext: question.description }
              : {}),
            siteOrigin,
            country,
            savedAt: field.correctedAt ?? savedAt,
            company: job.company,
            givenBy: "person",
          },
        });
      }
      return { localAnswers, earlierQuestionAnswers };
    };
    // Apply and its document writer start with the same application-local
    // facts. The live reader below refreshes them from the durable links.
    const { localAnswers, earlierQuestionAnswers } = readLinkedAnswers();
    const initialAnswers = [...savedAnswers, ...localAnswers];
    const executeApplicationFlow: BrowserSessionRuntime["executeApplicationFlow"] =
      (...args) =>
        withModelUsageContext(
          {
            applicationId: row.id,
            jobId: job.id,
            siteId: parseUsageSiteId(job.sightings[0]?.sourceId),
          },
          () =>
            withTraceScope({ runId: identity.resultId }, () =>
              usageRecorder.run(() =>
                observeModelWait(row, () =>
                  browser.executeApplicationFlow(...args),
                ),
              ),
            ),
        );
    const earlierStep = previous?.execution.stepReceipts?.findLast(
      (receipt) => receipt.kind === "final",
    );
    const observedMailboxTexts = new Set<string>();
    const captureMailboxProvenance = () => {
      for (const chunk of snapshotObservedMailboxTexts()) {
        observedMailboxTexts.add(chunk);
      }
    };
    const durableEvidenceOptions = () =>
      observedMailboxTexts.size > 0
        ? { observedMailboxTexts: [...observedMailboxTexts] }
        : undefined;
    const reviewForPress = (
      prePress: ApplyPrePressSnapshot,
      preparedAt: string,
    ) => {
      const recorded = buildApplyReviewCard({
        result: {
          ...prePress.review,
          filled: [],
          attachments: [],
          pauses: [],
          finalUrl: prePress.observation.pageUrl,
        },
        siteLabel: job.company,
        intendedEmail: intendedAccountEmail(profile),
        preparedAt,
      });
      const scopedRetained = retainedReview
        ? scopeReviewCardToSameOrigin(retainedReview, recorded)
        : null;
      const currentPageBase =
        prePress.observation.pageUrl.split(/[?#]/u)[0] ?? "";
      const currentStepLabel =
        prePress.observation.step.label ??
        (prePress.observation.step.index !== null &&
        prePress.observation.step.total !== null
          ? `Step ${prePress.observation.step.index} of ${prePress.observation.step.total}`
          : "");
      const currentScreenKeys = new Set<string>([
        `${currentPageBase}|${currentStepLabel}`,
      ]);
      for (const key of recorded.observedFieldKeys ?? []) {
        const parts = key.split("|");
        if (parts.length >= 4 && parts[0]) {
          currentScreenKeys.add(
            `${parts[0].split(/[?#]/u)[0] ?? ""}|${parts[1] ?? ""}`,
          );
        }
      }
      // On a keptPage continuation, the send snapshot's reviewAttachments are
      // already scoped to the sending form on the current screen. Keep retained
      // attachments only from earlier steps/routes so an explicit [] on the
      // current screen is never refilled from retainedReview.
      const retainedForSend = scopedRetained
        ? {
            ...scopedRetained,
            attachments: scopedRetained.attachments.filter((entry) => {
              const parts = entry.fieldKey?.split("|");
              if (parts && parts.length >= 4 && parts[0]) {
                const entryScreen = `${parts[0].split(/[?#]/u)[0] ?? ""}|${parts[1] ?? ""}`;
                return !currentScreenKeys.has(entryScreen);
              }
              const retainedPageBase =
                scopedRetained.pageUrl?.split(/[?#]/u)[0] ?? "";
              return retainedPageBase !== currentPageBase;
            }),
          }
        : null;
      // Filter earlier-attempt `retainedForSend` against prior invalidations
      // before merging, NEVER stripping `recorded.attachments` (which already
      // holds the exact attachments captured on the form BEFORE the press —
      // including pre-click attachments recovered after an out-of-band click
      // cleared the file input in place).
      const filteredRetainedForSend = retainedForSend
        ? (filterInvalidatedReviewAttachments(
            retainedForSend,
            attemptProgress?.invalidatedUploadReceipts,
            prePress.observation.pageUrl,
          ) ?? retainedForSend)
        : null;
      return filteredRetainedForSend
        ? (mergeApplyReviewCards(filteredRetainedForSend, recorded) ?? recorded)
        : recorded;
    };
    const recordPrePressSnapshot = (
      sendCallId: string,
      prePress: ApplyPrePressSnapshot | undefined,
      preparedAt: string,
      review?: ApplicationReviewCard,
    ) => {
      if (!prePress || sendSnapshots.has(sendCallId)) return;
      const filteredRecorded = review ?? reviewForPress(prePress, preparedAt);
      sendSnapshots.set(sendCallId, {
        sendCallId,
        ...(eligibilityConflictPolicy === "always_apply"
          ? {
              eligibilityInstruction: conflictConfirmed
                ? ("confirmed_for_job" as const)
                : ("always_apply" as const),
            }
          : {}),
        observation: prePress.observation,
        review: filteredRecorded,
      });
      const recordedUploads = filteredRecorded.attachments.map(
        ({ field, fileName, documentId }) => ({
          field,
          fileName,
          ...(documentId ? { documentId } : {}),
        }),
      );
      saveProgress(
        attemptProgress
          ? attemptProgress.uploadedFiles.length === 0 &&
            recordedUploads.length > 0
            ? {
                ...attemptProgress,
                uploadedFiles: recordedUploads,
              }
            : attemptProgress
          : {
              pageUrl: prePress.observation.pageUrl,
              step: prePress.observation.step,
              filledFields: prePress.observation.answeredFields,
              uploadedFiles: recordedUploads,
            },
      );
      persistReviewUploadReceipts(filteredRecorded);
    };
    // Each send call's snapshot says whether a press was issued and what the
    // ledger recorded, so a refusal before any press never reads as a send.
    const recordSendPress = (
      sendCallId: string,
      result: Parameters<typeof sendPressFacts>[0],
    ) => {
      const snapshot = sendSnapshots.get(sendCallId);
      const press = sendPressFacts(result);
      if (!snapshot || !press) return;
      sendSnapshots.set(sendCallId, { ...snapshot, press });
      if (attemptProgress) saveProgress(attemptProgress);
    };
    const writeConfirmedSubmissionWorkInTx = (
      receipt: SubmissionOutcomeRecord,
    ): ConfirmedWorkCommit | null => {
      if (receipt.outcome !== "submitted") return null;
      const parsedReceiptAttempt = parseReceiptAttemptNumber(
        row.id,
        receipt.resultId,
      );
      const isPriorAttempt =
        parsedReceiptAttempt !== null && parsedReceiptAttempt < row.attempt;
      const receiptAttempt = isPriorAttempt
        ? parsedReceiptAttempt
        : row.attempt;
      const priorProgress = isPriorAttempt
        ? earlierAttemptProgress.find(
            (entry) => entry.attempt === receiptAttempt,
          )
        : undefined;
      const receiptResume = isPriorAttempt
        ? applications.getResumeArtifact(row.id, receiptAttempt)
        : artifact;
      // Never substitute a newer attempt's draft PDF onto a prior attempt.
      if (!receiptResume) return null;
      const receiptUsage = usageRecorder.snapshot();
      const { execution, reviewCard } = buildConfirmedSubmissionDetails({
        jobId: row.jobId,
        company: job.company,
        targetUrl: target,
        receipt,
        sendSnapshot: isPriorAttempt
          ? snapshotFor(receipt)
          : (sendSnapshots.get(receipt.idempotencyKey) ?? snapshotFor(receipt)),
        review: isPriorAttempt
          ? previous?.attempt === receiptAttempt
            ? previous.reviewCard
            : null
          : review,
        currentReview: isPriorAttempt ? null : currentReview,
        attemptProgress: isPriorAttempt ? priorProgress : attemptProgress,
        attemptUploadReceipts: isPriorAttempt
          ? (priorProgress?.uploadReceipts ?? [])
          : attemptUploadReceipts,
        previousPickerAttempts: previous?.execution.pickerAttempts,
        applyUsageTotals: accumulateApplyUsage(
          previous?.execution,
          receiptUsage,
          earlierAttemptProgress
            .filter(
              (entry) =>
                entry.attempt > (previous?.attempt ?? 0) &&
                entry.usage &&
                entry.usage.calls > 0,
            )
            .map((entry) => entry.usage!),
        ),
        answerDependencies: answerDependencies.snapshot(),
        durableEvidenceOptions: durableEvidenceOptions(),
      });
      const saved = applications.saveConfirmedSubmissionWork(row.id, {
        currentAttempt: row.attempt,
        attempt: receiptAttempt,
        resumeArtifact: receiptResume,
        execution,
        reviewCard,
        authorityEnvelopeId: isPriorAttempt
          ? (receipt.authorityEnvelopeId ?? null)
          : (envelope?.id ?? null),
        profileDigest,
      });
      if (!saved) return null;
      return { receipt, reviewCard, calls: receiptUsage.calls };
    };
    const syncConfirmedWorkInTx = (
      calls: number,
      explicitReceipt?: SubmissionOutcomeRecord,
    ): {
      confirmedWork: ConfirmedWorkCommit | null;
      clearedPending: boolean;
    } => {
      const candidate = explicitReceipt ?? pendingConfirmedReceipt;
      let confirmedWork = candidate
        ? writeConfirmedSubmissionWorkInTx(candidate)
        : null;
      const clearedPending = candidate !== null;
      // If a pending/older receipt was cleanly declined by the DB (or none was
      // pending), still refresh the already-committed receipt in the same tx.
      if (
        !confirmedWork &&
        persistedConfirmedReceipt &&
        calls > persistedConfirmedUsageCalls
      ) {
        confirmedWork = writeConfirmedSubmissionWorkInTx(
          persistedConfirmedReceipt,
        );
      }
      return { confirmedWork, clearedPending };
    };
    const persistConfirmedSubmissionDetails = (
      receipt: SubmissionOutcomeRecord,
    ) => {
      if (receipt.outcome !== "submitted") return;
      // Track the pending receipt separately from `persistedConfirmedReceipt`
      // so a rolled-back first write retries cleanly AND a rolled-back older
      // receipt never loses the already-committed newer receipt.
      pendingConfirmedReceipt = receipt;
      const committed = jobs.transaction(() => {
        const writtenUsageCalls = writeUsageProgressInTx(true);
        const { confirmedWork, clearedPending } = syncConfirmedWorkInTx(
          usageRecorder.snapshot().calls,
          receipt,
        );
        return { writtenUsageCalls, confirmedWork, clearedPending };
      });
      commitInMemoryProgressState(committed);
    };
    const persistProgressAndConfirmedUsage = () => {
      const committed = jobs.transaction(() => {
        const allowAfterConfirm = hasConfirmedReceipt();
        const writtenUsageCalls = writeUsageProgressInTx(allowAfterConfirm);
        const { confirmedWork, clearedPending } = syncConfirmedWorkInTx(
          usageRecorder.snapshot().calls,
        );
        return { writtenUsageCalls, confirmedWork, clearedPending };
      });
      commitInMemoryProgressState(committed);
    };
    let result: ApplyExecutionResult;
    try {
      result = await executeApplicationFlow(
        "target_site",
        {
          ...facts,
          onApplicationSiteKeyChange: (nextSiteKey) => {
            updateActiveSiteKey(row.id, row.attempt, nextSiteKey);
          },
          shouldRetainFailedApplicationPage,
          canReclaimWaitingPage,
          prepareApplicationForm: createApplyFormPreparer({
            siteProfile: siteProfileFor(accountSite, artifact, profile, signal),
            readApplicationHistory: createApplyHistoryReader(
              applications,
              job.company,
            ),
            relatedPostings: job.relatedPostings,
            onProgress: () => {
              captureMailboxProvenance();
              persistProgressAndConfirmedUsage();
            },
            reusableAnswers: initialAnswers,
            openNeedsYouQuestions: applications.needsYou.openQuestions(),
            earlierQuestionAnswers: [
              ...applications.needsYou.earlierEmployerAnswers(row.id, origin),
              ...applications.needsYou.priorOneRoleAnswers(row.id, origin),
              ...earlierQuestionAnswers,
            ],
            pendingQuestions: openQuestions.map(({ fieldKey, task }) => {
              // A shared card can use different wording, choices and even a
              // different origin from this application's previous field.
              const field = previousQuestions.get(fieldKey);
              const page = field?.currentFieldBinding?.pageUrl;
              return {
                id: task.id,
                prompt: task.prompt,
                input: task.input,
                options: task.options,
                askReason: task.askReason,
                openedAt: task.openedAt,
                scope: task.scope,
                description: field?.description ?? null,
                ...(field
                  ? {
                      previousField: {
                        prompt: field.prompt,
                        kind: field.kind,
                        isRequired: field.isRequired,
                        answerControlType: field.answerControlType,
                        answerOptions: field.answerOptions.length
                          ? field.answerOptions
                          : null,
                        inputConstraints: field.inputConstraints,
                        ...(page && isWebPageUrl(page)
                          ? { siteOrigin: new URL(page).origin }
                          : {}),
                      },
                    }
                  : {}),
              };
            }),
            initialUnansweredPickerQuestions:
              previous?.execution.questions
                .filter(
                  (question) =>
                    question.status === "detected" &&
                    !question.submittedAnswer &&
                    !applications.needsYou.answersForQuestions(
                      row.id,
                      [
                        {
                          ...describeForRun(question),
                          prompt: question.prompt,
                        },
                      ],
                      origin,
                    ).length,
                )
                .map((question) => ({
                  prompt: question.prompt,
                  options: question.answerOptions,
                })) ?? [],
            ...(previous?.execution.questionContexts
              ? { initialQuestionContexts: previous.execution.questionContexts }
              : {}),
            ...(previous?.execution.pickerAttempts?.length
              ? {
                  initialPickerAttempts: pickerAttemptsAfterAnswers(
                    row,
                    previous.execution,
                  ),
                }
              : {}),
            executionInput: facts,
            applicationRecordId: identity.applicationRecordId,
            searchPreferences,
            aiClient: deps.aiClient,
            envelope,
            siteLabel: job.company,
            employerPacing: {
              company: job.company,
              maxApplicationsPerEmployerPerWeek: employerWeeklyLimit,
              submittedLast7Days: earlyPacing.totalCount,
              recentSubmissions: earlyPacing.recentSubmissions.map(
                ({ applicationId, title, submittedAt, state }) => ({
                  applicationId,
                  title,
                  submittedAt,
                  state,
                }),
              ),
              sameWaveActiveCount: earlyPacing.activeWaveCount,
            },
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
                  ?.filter(
                    ({ sendCallId }) => !uncertainSendIds.has(sendCallId),
                  )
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
            saveAttemptProgress: saveProgress,
            saveSendObservation: (sendCallId, observation) => {
              const previousSnapshot =
                priorWaitingReceipt?.idempotencyKey === sendCallId
                  ? snapshotFor(priorWaitingReceipt)
                  : undefined;
              const snapshot =
                sendSnapshots.get(sendCallId) ??
                (previousSnapshot ? { ...previousSnapshot } : undefined);
              if (!snapshot || !attemptProgress) return;
              snapshot.afterPress = retainAfterPressObservations([
                ...(snapshot.afterPress ?? []),
                observation,
              ]);
              sendSnapshots.set(sendCallId, snapshot);
              saveProgress(attemptProgress);
            },
            // Earlier recorded answers, files and path are facts for the model.
            // Only its explicit tool calls may restore anything to the page.
            ...(preparedSnapshot ||
            (previous &&
              (previous.reviewCard || previous.execution.replay.lastUrl))
              ? {
                  replay: {
                    answers:
                      previous?.reviewCard?.answers ??
                      (preparedSnapshot?.answers ?? []).map((entry) => ({
                        ...entry,
                        written: false,
                        groundedIn: [],
                      })),
                    attachments: keptPage
                      ? []
                      : (previous?.reviewCard?.attachments ??
                        preparedSnapshot?.attachmentReceipts ??
                        []),
                    path: previous?.execution.formPath ?? [],
                    formUrl:
                      previous?.reviewCard?.pageUrl ??
                      previous?.execution.replay.lastUrl ??
                      preparedSnapshot?.formUrl ??
                      undefined,
                    ...(earlierStep
                      ? {
                          formStep: {
                            label: earlierStep.stepLabel,
                            index: earlierStep.stepIndex,
                            total: earlierStep.stepTotal,
                          },
                        }
                      : {}),
                    ...(preparedSnapshot && preparedSnapshotProbe
                      ? {
                          preparedSnapshot: toFormReplayPreparedSnapshot(
                            preparedSnapshot,
                            preparedSnapshotProbe,
                          ),
                        }
                      : {}),
                  },
                  // The letter that replay recorded; a letter the person
                  // approved since replaces it (replayWithApprovedLetter).
                  earlierLetterText:
                    previous?.reviewCard?.letter?.text ??
                    preparedSnapshot?.letterText ??
                    null,
                }
              : {}),
            readReusableAnswers: () =>
              Promise.resolve([
                ...answerDependencies.includeContext(
                  readSavedApplicationAnswers(jobs, undefined, origin),
                ),
                ...readLinkedAnswers().localAnswers,
              ]),
            submitApplication: async (
              decision,
              prePress,
              onBrowserActionStarted,
            ) => {
              signal.throwIfAborted();
              const now = new Date().toISOString();
              const pressReview = prePress
                ? reviewForPress(prePress, now)
                : undefined;
              const outgoing = resumeForPress(
                row,
                artifact,
                pressReview?.attachments,
              );
              if (
                !matchesCurrentApprovedAggressive(row.jobId, outgoing.version)
              ) {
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
                  observeApplicationForm:
                    browser.observeApplicationForm!.bind(browser),
                  executeExactlyOneFinalAction: (source, input) => {
                    onBrowserActionStarted?.();
                    return executeExactlyOneFinalAction(source, input);
                  },
                },
                source: "target_site",
                envelope,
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
              const requests = receipt?.browserAction?.requestsAfterClick;
              const networkObservation =
                requests === undefined
                  ? "No network observation was recorded for this press."
                  : requests.length === 0 &&
                      receipt?.browserAction?.requestsObservedDuringAction
                    ? "The browser observed network activity. Private auxiliary-tab request details are omitted from the ledger."
                    : `Network requests the harness observed during the press: ${JSON.stringify(requests)}. An empty list means only that the harness observed no requests during the press.`;
              const actionExplained = explainSendReason(
                receipt?.browserAction?.reason,
              );
              return {
                ...(receipt ? { sendCallId: receipt.idempotencyKey } : {}),
                ...(requests === undefined
                  ? {}
                  : { requestsAfterClick: requests }),
                outcome: receipt?.outcome ?? null,
                content: receipt
                  ? `Send ledger: sendCallId=${receipt.idempotencyKey}, ${receipt.attemptedAt} (local ${formatLocalClockWithOffset(new Date(receipt.attemptedAt))}), ${receipt.outcome}. Browser action: ${receipt.browserAction?.reason ?? "unknown"}${actionExplained ? ` (${actionExplained})` : ""}. ${receipt.browserAction?.actionIssued === false ? "No press was issued on the page for this call. " : ""}${receipt.browserAction?.detail ?? ""} ${networkObservation} Inspect the current page, then settle that sendCallId — when the outcome is clear and no further page action is needed, pass sendOutcome directly inside finish (or call record_send_outcome and finish together in this same turn) instead of taking an extra turn; otherwise call record_send_outcome with that sendCallId and your observed outcome (if the site reports a future scheduled release, Undo window, or delayed/pending acknowledgement with or without an explicit countdown, pass receiptCheck { checkAt, reason } on outcome 'uncertain' so Nestor checks automatically without resending). ${receipt.outcome === "outcome_uncertain" ? "This send call was not replayed. Check the site's applied list or confirmation before deciding whether to send again." : receipt.outcome === "submitted" ? "The employer confirmed receipt." : receipt.browserAction?.actionIssued === false ? "Nothing reached the employer, so this is not the employer's answer. Inspect the page and decide the next action." : "The site did not confirm a send. Inspect the page and decide the next action."}`
                  : sent.status === "blocked"
                    ? `${sent.detail} No press was issued for this call and nothing reached the employer; this is not the employer's answer.`
                    : "detail" in sent
                      ? sent.detail
                      : "The send did not execute; observe again.",
              };
            },
            recordSendOutcome: async (decision) => {
              signal.throwIfAborted();
              captureMailboxProvenance();
              const sanitizedEvidence = sanitizeDurableMailboxEvidence(
                decision.evidence,
                durableEvidenceOptions(),
              );
              const requestedReceiptCheckAt =
                decision.outcome === "uncertain" && decision.receiptCheck
                  ? Date.parse(decision.receiptCheck.checkAt)
                  : Number.NaN;
              const applyScheduledReceiptCheck = (
                receipt: SubmissionOutcomeRecord,
              ): string => {
                if (
                  decision.outcome === "uncertain" &&
                  receipt.outcome === "outcome_uncertain" &&
                  !isWaitingSendOutcome(receipt) &&
                  Number.isFinite(requestedReceiptCheckAt)
                ) {
                  applications.scheduleReceiptCheck(row.id, row.attempt, {
                    checkAt: requestedReceiptCheckAt,
                  });
                  scheduledCheckSendIds.add(receipt.idempotencyKey);
                  return ` Scheduled an automatic verification-only receipt check for ${new Date(requestedReceiptCheckAt).toISOString()} (local ${formatLocalClockWithOffset(new Date(requestedReceiptCheckAt))}); this send will never be replayed.`;
                }
                if (
                  (decision.outcome === "confirmed" ||
                    decision.outcome === "failed") &&
                  scheduledCheckSendIds.delete(receipt.idempotencyKey) &&
                  scheduledCheckSendIds.size === 0 &&
                  !offline()
                ) {
                  applications.finishReceiptCheck(row.id, row.attempt);
                }
                return "";
              };
              const reportedKey = `model_report_${identity.applicationRecordId}_${decision.sendCallId}`;
              const repository = deps.authorityRepository;
              const reportOutcomeId = `resolution_${reportedKey}`;
              let ledger =
                (await repository.getSubmissionIdempotencyRecord(
                  decision.sendCallId,
                )) ??
                (await repository.getSubmissionIdempotencyRecord(reportedKey));
              let inferredSend = false;
              let repeatedReport = false;
              if (!ledger && decision.inferSendCallId) {
                // A retry of this finish still refers to the same send after
                // the first report has resolved its uncertainty.
                const priorReport =
                  await repository.getSubmissionOutcomeRecord(reportOutcomeId);
                let sendCallId = priorReport?.idempotencyKey;
                repeatedReport = priorReport !== null;
                if (!sendCallId) {
                  const history = await readSendHistory();
                  const unsettled = history.filter(
                    (send) =>
                      send.runId === identity.runId &&
                      send.outcome === "outcome_uncertain",
                  );
                  if (unsettled.length === 1) {
                    sendCallId = unsettled[0]!.idempotencyKey;
                  } else if (decision.outcome === "confirmed") {
                    const alreadySubmitted = history.find(
                      (send) =>
                        send.runId === identity.runId &&
                        send.outcome === "submitted",
                    );
                    if (alreadySubmitted) {
                      sendCallId = alreadySubmitted.idempotencyKey;
                    }
                  }
                }
                if (sendCallId) {
                  ledger =
                    await repository.getSubmissionIdempotencyRecord(sendCallId);
                  inferredSend = true;
                }
              }
              if (!ledger && decision.outcome === "confirmed") {
                const alreadySubmitted = (await readSendHistory()).find(
                  (send) =>
                    send.runId === identity.runId &&
                    send.outcome === "submitted",
                );
                if (alreadySubmitted) {
                  ledger = await repository.getSubmissionIdempotencyRecord(
                    alreadySubmitted.idempotencyKey,
                  );
                }
              }
              const previous = ledger?.outcomeId
                ? await repository.getSubmissionOutcomeRecord(ledger.outcomeId)
                : null;
              if (!ledger) {
                const reportAt = new Date().toISOString();
                // Persist an out-of-band auxiliary snapshot BEFORE the send
                // ledger commits so crash recovery and send-guards' atomic
                // projection always see the snapshot with the confirmed send.
                if (
                  decision.outcome === "confirmed" &&
                  decision.prePressSnapshot
                ) {
                  recordPrePressSnapshot(
                    reportedKey,
                    decision.prePressSnapshot,
                    reportAt,
                  );
                }
                const recorded = await recordReportedSend({
                  repository,
                  lineage: {
                    ...identity,
                    jobId: String(row.jobId),
                    campaignId: null,
                  },
                  envelope,
                  mode,
                  resumeBytes: await resumeForPress(
                    row,
                    artifact,
                    decision.prePressSnapshot
                      ? reviewForPress(decision.prePressSnapshot, reportAt)
                          .attachments
                      : undefined,
                  ).loadBytes(),
                  decision: {
                    ...decision,
                    evidence: sanitizedEvidence,
                    sendCallId: reportedKey,
                    pageUrl: resolveSafeSendDestinationUrl(
                      decision.pageUrl,
                      target,
                      [job.url],
                    ).toString(),
                  },
                  now: reportAt,
                });
                const receipt = "outcome" in recorded ? recorded.outcome : null;
                if (!receipt)
                  return {
                    recorded: false,
                    content:
                      "detail" in recorded
                        ? recorded.detail
                        : "The model report could not be recorded.",
                  };
                retainSend(receipt);
                if (receipt.outcome === "submitted") {
                  if (
                    decision.prePressSnapshot &&
                    receipt.resultId === identity.resultId
                  ) {
                    recordPrePressSnapshot(
                      receipt.idempotencyKey,
                      decision.prePressSnapshot,
                      receipt.verifiedAt ?? receipt.attemptedAt,
                    );
                  }
                  persistConfirmedSubmissionDetails(receipt);
                }
                if (decision.outcome === "waiting") {
                  applications.recordUnsettledSend(
                    row.id,
                    row.attempt,
                    receipt,
                  );
                  traceVerificationOutcome(receipt);
                }
                const scheduledNote = applyScheduledReceiptCheck(receipt);
                return {
                  recorded: true,
                  sendCallId: receipt.idempotencyKey,
                  ...(receipt.resultId !== identity.resultId
                    ? { priorAttempt: true }
                    : {}),
                  content: `Recorded ${decision.outcome}: ${sanitizedEvidence}. No browser action was issued; the original send had no prior intent.${scheduledNote}`,
                };
              }
              if (
                !previous ||
                previous.applicationRecordId !== identity.applicationRecordId ||
                previous.jobId !== String(row.jobId)
              )
                return {
                  recorded: false,
                  content:
                    "No send with that call ID belongs to this application. Read the send ledger and the result of submit_application.",
                };
              const outcome =
                decision.outcome === "confirmed"
                  ? "submitted"
                  : decision.outcome === "failed"
                    ? "not_submitted"
                    : "outcome_uncertain";
              const reason =
                decision.outcome === "waiting"
                  ? "awaiting_email_verification"
                  : "model_observed_outcome";
              // One send call has one recorded outcome: confirming an already
              // submitted call (e.g. after browser receipt confirmation or on
              // finish) or repeating the same report adds no second row.
              if (
                repeatedReport ||
                (previous.outcome === "submitted" && outcome === "submitted") ||
                (!inferredSend &&
                  previous.outcome === outcome &&
                  (previous.browserAction?.reason === reason ||
                    previous.browserAction?.reason ===
                      "model_reported_send_without_prior_intent") &&
                  (!decision.verificationForm ||
                    (previous.browserAction?.verificationForm?.origin ===
                      decision.verificationForm.origin &&
                      previous.browserAction.verificationForm.pathDigest ===
                        decision.verificationForm.pathDigest)))
              ) {
                retainSend(previous);
                if (previous.outcome === "submitted") {
                  if (
                    decision.prePressSnapshot &&
                    previous.resultId === identity.resultId
                  ) {
                    recordPrePressSnapshot(
                      previous.idempotencyKey,
                      decision.prePressSnapshot,
                      previous.verifiedAt ?? previous.attemptedAt,
                    );
                  }
                  persistConfirmedSubmissionDetails(previous);
                }
                const scheduledNote = applyScheduledReceiptCheck(previous);
                return {
                  recorded: true,
                  sendCallId: previous.idempotencyKey,
                  ...(previous.resultId !== identity.resultId
                    ? { priorAttempt: true }
                    : {}),
                  content: `sendCallId=${previous.idempotencyKey} already has this ${decision.outcome} outcome recorded; nothing new was written. This call ID remains consumed and will never be replayed.${scheduledNote}`,
                };
              }
              const at = new Date().toISOString();
              const isPriorAttemptOutcome =
                previous.resultId !== identity.resultId;
              // A fresh Apply can discover a receipt from an earlier attempt.
              // Link its check to that call, never to the new submission.
              const checkedSources = isPriorAttemptOutcome
                ? attemptProgress?.investigations?.filter(
                    (entry) => entry.channel !== "auxiliary_tab",
                  )
                : undefined;
              // Persist a current-attempt auxiliary snapshot BEFORE the send
              // ledger resolves so crash recovery and send-guards' atomic
              // projection always see the snapshot with the confirmed send.
              if (
                decision.outcome === "confirmed" &&
                decision.prePressSnapshot &&
                !isPriorAttemptOutcome
              ) {
                recordPrePressSnapshot(
                  previous.idempotencyKey,
                  decision.prePressSnapshot,
                  at,
                );
              }
              const priorEvidenceUrls = previous.evidence
                .map((entry) =>
                  entry.destination
                    ? `${entry.destination.origin}${entry.destination.safePath}`
                    : null,
                )
                .filter((url): url is string => Boolean(url));
              const destination = isPriorAttemptOutcome
                ? resolveSafeSendDestinationUrl(
                    snapshotFor(previous)?.observation.pageUrl,
                    priorEvidenceUrls[0] ?? target,
                    [...priorEvidenceUrls.slice(1), target, job.url],
                  )
                : resolveSafeSendDestinationUrl(
                    decision.pageUrl,
                    sendSnapshots.get(previous.idempotencyKey)?.observation
                      .pageUrl ??
                      snapshotFor(previous)?.observation.pageUrl ??
                      target,
                    [target, job.url],
                  );
              const baseOutcomeId = previous.id.replace(
                /(?:_model_[0-9a-f-]+)+$/iu,
                "",
              );
              const receipt = SubmissionOutcomeRecordSchema.parse({
                ...previous,
                id: inferredSend
                  ? reportOutcomeId
                  : `${baseOutcomeId || previous.id}_model_${randomUUID()}`,
                outcome,
                verifiedAt:
                  decision.outcome === "uncertain" ||
                  decision.outcome === "waiting"
                    ? null
                    : at,
                evidence: [
                  {
                    id: `model_${randomUUID()}`,
                    kind: "employer_site_state",
                    observedAt: at,
                    destination: {
                      origin: destination.origin,
                      safePath: destination.pathname,
                    },
                    ...(checkedSources?.length
                      ? {
                          receiptCheck: {
                            automatic: false,
                            investigations: checkedSources,
                          },
                        }
                      : {}),
                    artifactRefId: null,
                    summary: sanitizedEvidence,
                  },
                ],
                retry: {
                  eligible: false,
                  blockReason:
                    decision.outcome === "confirmed"
                      ? "submission_confirmed"
                      : decision.outcome === "failed"
                        ? "policy_decision"
                        : "outcome_uncertain",
                },
                browserAction: {
                  ...previous.browserAction,
                  reason,
                  ...(decision.verificationForm
                    ? { verificationForm: decision.verificationForm }
                    : {}),
                },
              });
              const recorded = await repository.resolveSubmissionOutcome({
                expectedOutcomeId: previous.id,
                expectedIdempotencyRevision: ledger.revision,
                revisedAt: at,
                outcome: receipt,
              });
              if (
                recorded.status !== "recorded" &&
                recorded.status !== "duplicate"
              )
                return {
                  recorded: false,
                  content: `The ledger update returned ${recorded.status}; read its current state before deciding again.`,
                };
              retainSend(receipt);
              if (receipt.outcome === "submitted") {
                if (
                  decision.prePressSnapshot &&
                  receipt.resultId === identity.resultId
                ) {
                  recordPrePressSnapshot(
                    receipt.idempotencyKey,
                    decision.prePressSnapshot,
                    receipt.verifiedAt ?? receipt.attemptedAt,
                  );
                }
                persistConfirmedSubmissionDetails(receipt);
              }
              if (decision.outcome === "waiting")
                applications.recordUnsettledSend(row.id, row.attempt, receipt);
              if (recorded.status === "recorded")
                traceVerificationOutcome(receipt, previous);
              const scheduledNote = applyScheduledReceiptCheck(receipt);
              return {
                recorded: true,
                sendCallId: receipt.idempotencyKey,
                ...(receipt.resultId !== identity.resultId
                  ? { priorAttempt: true }
                  : {}),
                content:
                  decision.outcome === "confirmed"
                    ? `Recorded confirmed for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. The submission is confirmed; this call ID remains consumed and will never be replayed.`
                    : `Recorded ${decision.outcome} for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. The form remains bound. This call ID remains consumed and will never be replayed.${scheduledNote}`,
              };
            },
            onPrepared: (outcome) => {
              captureMailboxProvenance();
              agent = outcome.result;
              currentReview = outcome.reviewCard;
              const earlierBase = retainedReview ?? earlierReview;
              const filteredEarlierBase = earlierBase
                ? filterClearedReviewAnswers(
                    earlierBase,
                    outcome.result.postSendClearedFieldKeys,
                    outcome.result.postSendClearedLabels,
                  )
                : earlierBase;
              const filteredRetainedReview = retainedReview
                ? filterClearedReviewAnswers(
                    retainedReview,
                    outcome.result.postSendClearedFieldKeys,
                    outcome.result.postSendClearedLabels,
                  )
                : null;
              const ownBrowserPause = outcome.result.pauses.some(
                (pause) => pause.blocker?.code === "browser_blocked",
              );
              const scopedEarlierBase = ownBrowserPause
                ? scopeReviewCardToSameOrigin(
                    filteredEarlierBase,
                    outcome.reviewCard,
                  )
                : filteredEarlierBase;
              const mergedPreparedReview =
                outcome.result.readyToSend ||
                ["submitted", "uncertain"].includes(outcome.result.outcome)
                  ? filteredRetainedReview && outcome.reviewCard
                    ? mergeApplyReviewCards(
                        scopeReviewCardToSameOrigin(
                          filteredRetainedReview,
                          outcome.reviewCard,
                        ),
                        outcome.reviewCard,
                      )
                    : outcome.reviewCard
                  : mergeApplyReviewCards(
                      scopedEarlierBase,
                      outcome.reviewCard,
                      {
                        freshPreparation:
                          !keptPage ||
                          [
                            "submitted",
                            "failed",
                            "uncertain",
                            "ready_to_send",
                          ].includes(outcome.result.outcome),
                      },
                    );
              const preparedFromConfirmedSend =
                outcome.result.outcome === "submitted" &&
                Boolean(
                  sentDuringPreparation &&
                  sendSnapshots.has(sentDuringPreparation.idempotencyKey),
                );
              review = preparedFromConfirmedSend
                ? mergedPreparedReview
                : filterInvalidatedReviewAttachments(
                    mergedPreparedReview,
                    attemptProgress?.invalidatedUploadReceipts,
                    attemptProgress?.pageUrl,
                  );
              const card = review ?? outcome.reviewCard;
              persistReviewUploadReceipts(
                outcome.result.pauses.some((pause) => accessKind(pause.blocker))
                  ? handoffReview(card)
                  : card,
              );
            },
          }),
        },
        { signal },
      );
    } finally {
      persistProgressAndConfirmedUsage();
      // A Stop reaches the press through its signal, and the press records
      // its own outcome; only a run that ended by itself leaves one open.
      if (!signal.aborted) await settleOpenPresses();
    }
    signal.throwIfAborted();
    const recordedSend =
      sentDuringPreparation as SubmissionOutcomeRecord | null;
    const reviewSend = recordedSend ?? earlierSend[0];
    const snapshot = reviewSend
      ? reviewSend.resultId === identity.resultId
        ? (sendSnapshots.get(reviewSend.idempotencyKey) ??
          snapshotFor(reviewSend))
        : snapshotFor(reviewSend)
      : undefined;
    const prepared = agent as ApplyAgentResult | null;
    const isOwnBrowserHandoff = Boolean(
      prepared?.pauses.some(
        (pause) => pause.blocker?.code === "browser_blocked",
      ),
    );
    const filterClearedSnapshotAnswers = (
      card: ApplicationReviewCard,
    ): ApplicationReviewCard =>
      filterClearedReviewAnswers(
        card,
        prepared?.postSendClearedFieldKeys,
        prepared?.postSendClearedLabels,
      );
    const supplementReviewFromSnapshot = (
      base: ApplicationReviewCard,
      current: ApplicationReviewCard | null,
    ): ApplicationReviewCard => {
      const filteredBase = filterClearedSnapshotAnswers(base);
      if (!current) return filteredBase;
      const currentFieldKeys = new Set(
        current.answers
          .map((entry) => entry.fieldKey)
          .filter((key): key is string => Boolean(key)),
      );
      const currentKeylessQuestions = new Set(
        current.answers
          .filter((entry) => !entry.fieldKey)
          .map((entry) => normalizeFormQuestionPrompt(entry.question)),
      );
      const currentAllQuestions = new Set(
        current.answers.map((entry) =>
          normalizeFormQuestionPrompt(entry.question),
        ),
      );
      const missingAnswers = filteredBase.answers.filter((entry) => {
        const normalizedQuestion = normalizeFormQuestionPrompt(entry.question);
        if (entry.fieldKey) {
          if (currentFieldKeys.has(entry.fieldKey)) return false;
          return !currentKeylessQuestions.has(normalizedQuestion);
        }
        return !currentAllQuestions.has(normalizedQuestion);
      });
      const currentAttachmentKeys = new Set(
        current.attachments.map(
          (entry) => entry.fieldKey ?? normalizeFormQuestionPrompt(entry.field),
        ),
      );
      const missingAttachments = filteredBase.attachments.filter((entry) => {
        const key = entry.fieldKey ?? normalizeFormQuestionPrompt(entry.field);
        return !currentAttachmentKeys.has(key);
      });
      if (!missingAnswers.length && !missingAttachments.length) return current;
      return {
        ...current,
        answers: [...missingAnswers, ...current.answers],
        attachments: [...missingAttachments, ...current.attachments],
      };
    };
    let reviewResolvedFromSendSnapshot = false;
    if (reviewSend) {
      if (reviewSend.outcome === "submitted") {
        if (snapshot) {
          review = selectReviewWithSendSnapshot(snapshot.review, review);
          reviewResolvedFromSendSnapshot = true;
        } else if (
          earlierSend.some(
            (send) => send.idempotencyKey === reviewSend.idempotencyKey,
          )
        )
          review =
            previous &&
            applicationIdentity(row.id, previous.attempt).resultId ===
              reviewSend.resultId
              ? previous.reviewCard
              : null;
        if (!review && confirmedReviewCard) {
          review = confirmedReviewCard;
        }
      } else if (isOwnBrowserHandoff) {
        if (snapshot) {
          const scopedSnapshotReview =
            scopeReviewCardToSameOrigin(snapshot.review, review) ??
            snapshot.review;
          review = supplementReviewFromSnapshot(scopedSnapshotReview, review);
        } else if (
          !review &&
          earlierSend.some(
            (send) => send.idempotencyKey === reviewSend.idempotencyKey,
          )
        ) {
          review =
            previous &&
            applicationIdentity(row.id, previous.attempt).resultId ===
              reviewSend.resultId &&
            previous.reviewCard
              ? filterClearedSnapshotAnswers(previous.reviewCard)
              : null;
        }
      } else if (reviewSend.outcome === "outcome_uncertain") {
        if (snapshot) {
          review = selectReviewWithSendSnapshot(snapshot.review, review);
          reviewResolvedFromSendSnapshot = true;
        } else if (
          earlierSend.some(
            (send) => send.idempotencyKey === reviewSend.idempotencyKey,
          ) ||
          reviewSend.resultId !== identity.resultId
        )
          review =
            previous &&
            applicationIdentity(row.id, previous.attempt).resultId ===
              reviewSend.resultId
              ? previous.reviewCard
              : null;
      }
    }
    if (isOwnBrowserHandoff) {
      review = supplementOwnBrowserIdentityAnswers(review, profile, {
        siteLabel: job.company,
        pageUrl: review?.pageUrl ?? prepared?.finalUrl ?? target,
      });
    }
    const accessHandoff = prepared?.pauses.some((pause) =>
      accessKind(pause.blocker),
    );
    if (accessHandoff) review = handoffReview(review);
    const settled = new Set(prepared?.settledQuestionIds);
    const settledIds = openQuestions
      .map(({ task }) => task.id)
      .filter((id) => settled.has(id));
    const questions = [...result.questions];
    if (result.state !== "ready") {
      // Keep context for cards on earlier steps and answers given directly
      // to this application, so the next attempt can still use them.
      const stillOpen = new Set(
        openQuestions
          .filter(({ task }) => !settled.has(task.id))
          .map(({ fieldKey }) => fieldKey),
      );
      const asked = new Set(questions.map(({ id }) => id));
      for (const question of previousQuestions.values()) {
        if (
          !asked.has(question.id) &&
          (stillOpen.has(question.id) ||
            applications.needsYou.fieldAnswer(row.id, question.id))
        )
          questions.push(question);
      }
    }
    captureMailboxProvenance();
    const evidenceOptions = durableEvidenceOptions();
    const sanitizedAlreadyApplied = result.alreadyApplied
      ? {
          ...result.alreadyApplied,
          evidence: sanitizeDurableMailboxEvidence(
            result.alreadyApplied.evidence,
            evidenceOptions,
          ),
        }
      : undefined;
    const sanitizedSkipReason =
      result.skipReason !== undefined && result.skipReason !== null
        ? sanitizeDurableMailboxEvidence(result.skipReason, evidenceOptions)
        : result.skipReason;
    const sanitizedDetail =
      typeof result.detail === "string"
        ? sanitizeDurableMailboxEvidence(result.detail, evidenceOptions)
        : result.detail;
    const sanitizedSummary =
      typeof result.summary === "string"
        ? sanitizeDurableMailboxEvidence(result.summary, evidenceOptions)
        : result.summary;
    const sanitizedBlocker = result.blocker
      ? {
          ...result.blocker,
          ...(accessHandoff
            ? { url: sanitizeReopenUrl(result.blocker.url) }
            : {}),
          summary: sanitizeDurableMailboxEvidence(
            result.blocker.summary,
            evidenceOptions,
          ),
          detail:
            typeof result.blocker.detail === "string"
              ? sanitizeDurableMailboxEvidence(
                  result.blocker.detail,
                  evidenceOptions,
                )
              : result.blocker.detail,
        }
      : result.blocker;
    const sanitizedResult = {
      ...result,
      ...(accessHandoff
        ? {
            replay: {
              ...result.replay,
              lastUrl: sanitizeReopenUrl(result.replay.lastUrl),
            },
          }
        : {}),
      ...(sanitizedAlreadyApplied !== undefined
        ? { alreadyApplied: sanitizedAlreadyApplied }
        : {}),
      ...(sanitizedSkipReason !== undefined
        ? { skipReason: sanitizedSkipReason }
        : {}),
      ...(sanitizedDetail !== undefined ? { detail: sanitizedDetail } : {}),
      ...(sanitizedSummary !== undefined ? { summary: sanitizedSummary } : {}),
      ...(sanitizedBlocker !== undefined ? { blocker: sanitizedBlocker } : {}),
    };
    // Inspect ALL effective send outcomes for this application before saving
    // work so a prior-attempt confirmation restores that attempt's resume and
    // envelope (keeping any newer attempt's draft archived separately) and
    // never hides an unsettled non-waiting outcome_uncertain key.
    const effectiveSends = partitionEffectiveApplicationSends(
      await readSendHistory(),
      identity.applicationRecordId,
      preparationSends,
    );
    const effectiveSubmitted =
      effectiveSends.submitted[0] ??
      (recordedSend?.outcome === "submitted" ? recordedSend : null);
    const effectiveUnsettledNonWaiting =
      effectiveSends.unsettledNonWaiting[0] ?? null;
    const effectiveSubmittedAttempt = effectiveSubmitted
      ? parseReceiptAttemptNumber(row.id, effectiveSubmitted.resultId)
      : null;
    const priorSubmittedAttempt =
      effectiveSubmittedAttempt !== null &&
      effectiveSubmittedAttempt < row.attempt
        ? effectiveSubmittedAttempt
        : null;
    const effectiveUnsettledAttempt = effectiveUnsettledNonWaiting
      ? parseReceiptAttemptNumber(row.id, effectiveUnsettledNonWaiting.resultId)
      : null;
    const hasCurrentAttemptSend = [...preparationSends.values()].some(
      (send) => send.resultId === identity.resultId,
    );
    const priorUncertainAttempt =
      !effectiveSubmitted &&
      effectiveUnsettledAttempt !== null &&
      effectiveUnsettledAttempt < row.attempt &&
      !hasCurrentAttemptSend
        ? effectiveUnsettledAttempt
        : null;
    const finalUsageTotals = accumulateApplyUsage(
      previous?.execution,
      usageRecorder.snapshot(),
      earlierAttemptProgress
        .filter(
          (entry) =>
            entry.attempt > (previous?.attempt ?? 0) &&
            entry.usage &&
            entry.usage.calls > 0,
        )
        .map((entry) => entry.usage!),
    );
    // A review card resolved from an immutable pre-press send snapshot was
    // already filtered against pre-press invalidations at capture time; post-submit
    // form clears or redirects must never strip its verified attachments.
    // Only a pre-send pause or review can use live progress. Never modify a
    // send snapshot or attach a different browser's files to a handoff.
    const pausedReview =
      !reviewSend &&
      !isOwnBrowserHandoff &&
      (result.state === "paused" || result.state === "ready")
        ? reviewWithVerifiedUploads(
            review,
            filterInvalidatedUploadReceipts(
              liveUploadReceipts,
              attemptProgress?.invalidatedUploadReceipts,
            ),
          )
        : review;
    const finalWorkReview = reviewResolvedFromSendSnapshot
      ? review
      : filterInvalidatedReviewAttachments(
          pausedReview,
          attemptProgress?.invalidatedUploadReceipts,
          attemptProgress?.pageUrl,
        );
    const parksReadyForPerson =
      result.state === "ready" &&
      !effectiveSubmitted &&
      (!prepared?.readyToSend || !sends);
    const finalWorkCheckpoints = parksReadyForPerson
      ? embedPreparedApplicationSnapshotCheckpoint(
          sanitizedResult.checkpoints,
          buildPreparedApplicationSnapshot({
            job,
            reviewCard: finalWorkReview,
            resumeArtifact: artifact,
            execution: sanitizedResult,
          }),
        )
      : preparedSnapshot && !effectiveSubmitted
        ? embedPreparedApplicationSnapshotCheckpoint(
            sanitizedResult.checkpoints,
            preparedSnapshot,
          )
        : sanitizedResult.checkpoints;
    const finalWorkExecution = {
      ...sanitizedResult,
      ...(sanitizedResult.agentTiming
        ? {
            agentTiming: stampApplyTimingAttempt(
              sanitizedResult.agentTiming,
              finalUsageTotals.preparationAttempts,
            ),
          }
        : {}),
      checkpoints: finalWorkCheckpoints,
      ...(effectiveSubmitted
        ? {
            state: "submitted" as const,
            outcome: "submitted" as const,
            submittedAt:
              effectiveSubmitted.verifiedAt ?? effectiveSubmitted.attemptedAt,
            nextActionLabel: null,
          }
        : {}),
      questions,
      // A run that never reached the form still keeps what earlier runs
      // learned about its pickers.
      pickerAttempts: sanitizedResult.pickerAttempts?.length
        ? sanitizedResult.pickerAttempts
        : (previous?.execution.pickerAttempts ?? []),
      applyUsageTotals: finalUsageTotals,
      answerDependencies: answerDependencies.snapshot(),
    };
    const priorSubmittedResume =
      priorSubmittedAttempt !== null
        ? applications.getResumeArtifact(row.id, priorSubmittedAttempt)
        : null;
    const priorSubmittedDetails =
      priorSubmittedAttempt !== null &&
      effectiveSubmitted &&
      priorSubmittedResume
        ? (() => {
            const priorProgress = earlierAttemptProgress.find(
              (entry) => entry.attempt === priorSubmittedAttempt,
            );
            if (previous && previous.attempt === priorSubmittedAttempt) {
              const priorSnapshot = snapshotFor(effectiveSubmitted);
              const priorReview = priorSnapshot?.review
                ? selectReviewWithSendSnapshot(
                    priorSnapshot.review,
                    previous.reviewCard,
                  )
                : filterInvalidatedReviewAttachments(
                    previous.reviewCard,
                    priorProgress?.invalidatedUploadReceipts,
                    priorProgress?.pageUrl,
                  );
              return {
                execution: {
                  ...previous.execution,
                  state: "submitted" as const,
                  outcome: "submitted" as const,
                  submittedAt:
                    effectiveSubmitted.verifiedAt ??
                    effectiveSubmitted.attemptedAt,
                  nextActionLabel: null,
                  applyUsageTotals: finalUsageTotals,
                },
                reviewCard: priorReview,
              };
            }
            return buildConfirmedSubmissionDetails({
              jobId: row.jobId,
              company: job.company,
              targetUrl: target,
              receipt: effectiveSubmitted,
              sendSnapshot: snapshotFor(effectiveSubmitted),
              review: null,
              currentReview: null,
              attemptProgress: priorProgress,
              attemptUploadReceipts: priorProgress?.uploadReceipts ?? [],
              previousPickerAttempts: previous?.execution.pickerAttempts,
              applyUsageTotals: finalUsageTotals,
              answerDependencies: answerDependencies.snapshot(),
              durableEvidenceOptions: durableEvidenceOptions(),
            });
          })()
        : null;
    let recordedSiteQuotaCooldown: SiteQuotaCooldown | null = null;
    if (
      !current(row) ||
      !jobs.transaction(() => {
        const saved =
          priorSubmittedAttempt !== null
            ? priorSubmittedResume && priorSubmittedDetails
              ? applications.saveConfirmedSubmissionWork(row.id, {
                  currentAttempt: row.attempt,
                  attempt: priorSubmittedAttempt,
                  resumeArtifact: priorSubmittedResume,
                  execution: priorSubmittedDetails.execution,
                  reviewCard: priorSubmittedDetails.reviewCard,
                  authorityEnvelopeId:
                    effectiveSubmitted?.authorityEnvelopeId ?? null,
                  profileDigest,
                })
              : true
            : priorUncertainAttempt !== null &&
                previous?.attempt === priorUncertainAttempt
              ? true
              : applications.saveWork(row.id, {
                  attempt: row.attempt,
                  resumeArtifact: artifact,
                  execution: finalWorkExecution,
                  reviewCard: finalWorkReview,
                  authorityEnvelopeId: envelope?.id ?? null,
                  profileDigest,
                });
        if (!saved) return false;
        applications.needsYou.settleFactQuestions(
          row.id,
          row.attempt,
          settledIds,
        );
        applications.needsYou.clearPriorEligibilityConflictConfirm(
          row.id,
          row.attempt,
        );
        if (prepared?.employerPageLocation)
          recordEmployerPageLocation(
            jobs,
            row.jobId,
            prepared.employerPageLocation,
          );
        const reportedSiteQuota =
          prepared?.siteQuotaReached ?? sanitizedResult.siteQuotaReached;
        if (reportedSiteQuota) {
          const normalizedQuotaOrigin =
            URL.parse(reportedSiteQuota.origin)?.origin ?? origin;
          const quotaEmployer =
            reportedSiteQuota.scope === "platform"
              ? null
              : reportedSiteQuota.employer
                ? sanitizeDurableMailboxEvidence(
                    reportedSiteQuota.employer,
                    evidenceOptions,
                  )
                : job.company.trim() || null;
          const recordedCooldown = applications.recordSiteQuotaCooldown({
            origin: normalizedQuotaOrigin,
            quote: sanitizeDurableMailboxEvidence(
              reportedSiteQuota.quote,
              evidenceOptions,
            ),
            scope: reportedSiteQuota.scope,
            employer: quotaEmployer,
            resetKind: reportedSiteQuota.resetKind ?? null,
            resetAt: reportedSiteQuota.resetAt ?? null,
            resetHint: reportedSiteQuota.resetHint
              ? sanitizeDurableMailboxEvidence(
                  reportedSiteQuota.resetHint,
                  evidenceOptions,
                )
              : null,
            cooldownHours: reportedSiteQuota.cooldownHours ?? null,
            sourceApplicationId: row.id,
          });
          recordedSiteQuotaCooldown = recordedCooldown;
          applications.pauseQueuedForSiteQuota(
            recordedCooldown.origin,
            formatSiteQuotaPauseReason(recordedCooldown),
            {
              excludeApplicationId: row.id,
              scope: recordedCooldown.scope,
              employerKey: recordedCooldown.employerKey,
            },
          );
        }
        return true;
      })
    )
      return;
    const handedToPerson =
      result.questions.some(
        (question) =>
          question.status === "detected" && !question.submittedAnswer,
      ) ||
      ((agent as ApplyAgentResult | null)?.pauses ?? []).some(
        (pause) => accessKind(pause.blocker) !== null,
      );
    const sendFailureReason =
      sanitizedResult.detail?.trim() || sanitizedResult.summary?.trim() || null;
    if (effectiveSubmitted) {
      applications.beginSubmission(row.id, row.attempt);
      applications.recordSubmission(
        row.id,
        row.attempt,
        effectiveSubmitted,
        sendFailureReason,
      );
      if (employerWeeklyLimit !== null) {
        const afterSubmitPacing =
          applications.countEmployerApplicationsInWindow(
            job.company,
            undefined,
            { excludeApplicationId: row.id },
          );
        if (afterSubmitPacing.submittedCount >= employerWeeklyLimit) {
          applications.pauseQueuedForEmployerPacing(
            job.company,
            formatEmployerPacingPauseReason(job.company, employerWeeklyLimit),
            { excludeApplicationId: row.id },
          );
        }
      }
      await closeAllPages(row.id, row.attempt);
      return;
    }
    if (effectiveUnsettledNonWaiting) {
      applications.beginSubmission(row.id, row.attempt);
      applications.recordSubmission(
        row.id,
        row.attempt,
        effectiveUnsettledNonWaiting,
        sendFailureReason,
      );
      planLateReceiptCheck(row);
      await closeAllPages(row.id, row.attempt);
      return;
    }
    // The model's own finish after a send the ledger recorded as not sent:
    // the site showed an earlier application, or the posting closed. The
    // not-sent record stays on the row and in the ledger; the row says what
    // the model decided rather than a generic failure.
    const modelSkipReason =
      sanitizedResult.alreadyApplied?.evidence ??
      sanitizedResult.skipReason ??
      null;
    const modelClosedPosting = result.blocker?.code === "application_closed";
    if (recordedSend && handedToPerson)
      applications.recordUnsettledSend(row.id, row.attempt, recordedSend);
    else if (
      recordedSend?.outcome === "not_submitted" &&
      (modelSkipReason || modelClosedPosting)
    ) {
      applications.retainNotSubmittedSend(row.id, row.attempt, recordedSend);
      if (modelSkipReason) {
        if (
          !applications.skip(row.id, row.attempt, modelSkipReason) &&
          current(row)
        )
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "failed",
            error: modelSkipReason,
          });
      } else {
        const closedReason =
          sanitizedResult.detail?.trim() ||
          sanitizedResult.summary?.trim() ||
          sanitizedResult.blocker?.summary?.trim();
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "closed",
          ...(closedReason ? { error: closedReason } : {}),
        });
      }
      await closePage(row.id, row.attempt);
      return;
    } else if (recordedSend && !isWaitingSendOutcome(recordedSend)) {
      applications.beginSubmission(row.id, row.attempt);
      if (
        recordedSiteQuotaCooldown &&
        recordedSend.outcome === "not_submitted"
      ) {
        applications.recordSubmission(
          row.id,
          row.attempt,
          recordedSend,
          formatSiteQuotaPauseReason(recordedSiteQuotaCooldown),
          { stopOnNotSubmitted: true },
        );
        await closePage(row.id, row.attempt);
      } else {
        applications.recordSubmission(
          row.id,
          row.attempt,
          recordedSend,
          sendFailureReason,
        );
        if (recordedSend.outcome === "outcome_uncertain")
          planLateReceiptCheck(row);
      }
      return;
    }
    if (result.requestRejected) {
      parkRejectedRequest(row);
      return;
    }
    const retainedTechnicalFailure = shouldRetainFailedApplicationPage(result);
    const finishTechnicalFailure = async () => {
      // Only this live, cancelled-checked attempt may retain its owned binding.
      // A provider/read outage creates no personal question or automatic retry.
      const retained = await browser
        .hasApplicationPageBinding?.("target_site", identity.resultId)
        .catch(() => false);
      // A grounding failure says which answer it could not confirm (council D4).
      // Assigned by the preparer callback, so read it without narrowing.
      if (result.companionCommandTimeout) {
        if (current(row) && !signal.aborted)
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "failed",
            error: [
              sanitizedResult.detail,
              retained
                ? "The application tab is still open. Try again."
                : "Try again in the paired browser.",
            ].join(" "),
          });
        return;
      }
      const technical = agent;
      const grounding =
        technical?.technicalFailure?.code === "answer_grounding_unavailable"
          ? technical.outcome === "stuck"
            ? technical.reason
            : "Nestor could not finish checking the remaining application answers. Your page and answers are kept. Try again."
          : null;
      if (current(row) && !signal.aborted)
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error: grounding
            ? retained
              ? grounding
              : grounding.replace(
                  "Your page and answers are kept.",
                  "The page is unavailable; your recorded answers are kept.",
                )
            : retained
              ? "Nestor could not read this form after three tries. The page and your answers are kept. Try again."
              : "Nestor could not read this form after three tries. The page is unavailable; your recorded answers are kept. Try again.",
        });
    };
    if (retainedTechnicalFailure && result.questions.length === 0) {
      await finishTechnicalFailure();
      await requeueAfterNetworkLoss(row, signal);
      return;
    }
    // The site took the file this time: its upload item is done, even when
    // the form now stops on another question.
    if (
      (result.state === "ready" ||
        result.questions.some((question) => question.status === "detected")) &&
      uploadRepaired(row, result, currentReview as ApplicationReviewCard | null)
    )
      applications.needsYou.dropQuestion(
        row.id,
        row.attempt,
        UPLOAD_REPAIR_QUESTION_ID,
      );
    if (await deps.isHoldingCurrent()) {
      applications.continuePreparation(row.id, row.attempt);
      return;
    }
    if (
      !retainedTechnicalFailure &&
      (result.state === "failed" || result.state === "unsupported")
    ) {
      const nextState =
        result.blocker?.code === "application_closed"
          ? "closed"
          : recordedSiteQuotaCooldown
            ? "stopped"
            : "failed";
      const failureReason = recordedSiteQuotaCooldown
        ? formatSiteQuotaPauseReason(recordedSiteQuotaCooldown)
        : sanitizedResult.detail?.trim() ||
          sanitizedResult.summary?.trim() ||
          sanitizedResult.blocker?.summary?.trim() ||
          (nextState === "failed" ? "The application could not finish." : null);
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: nextState,
        ...(failureReason ? { error: failureReason } : {}),
      });
      await closePage(row.id, row.attempt);
      if (result.state === "failed") await requeueAfterNetworkLoss(row, signal);
      return;
    }
    const skipReason =
      sanitizedResult.alreadyApplied?.evidence ?? sanitizedResult.skipReason;
    if (skipReason) {
      // Stop or a new attempt may have taken the row meanwhile; the skip is
      // then theirs to decide. A row still this run's never stays running.
      if (!applications.skip(row.id, row.attempt, skipReason) && current(row))
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error: skipReason,
        });
      await closePage(row.id, row.attempt);
      return;
    }
    let switchedToAlwaysApplyMidRun = false;
    if (prepared?.eligibilityConflictConfirmation) {
      const conflict = prepared.eligibilityConflictConfirmation;
      let effectiveEligibilityConflictPolicy = eligibilityConflictPolicy;
      if (!isDailyRun && effectiveEligibilityConflictPolicy === "ask_once") {
        try {
          const latestInputs = await deps.readInputs();
          const latestBehavior = AiBehaviorPreferenceSchema.parse(
            latestInputs.settings.aiBehavior ?? {},
          ).applying.eligibilityConflictBehavior;
          if (
            latestBehavior === "always_apply" ||
            applications.isEligibilityConflictConfirmed(row.id)
          ) {
            effectiveEligibilityConflictPolicy = "always_apply";
            switchedToAlwaysApplyMidRun = true;
          } else if (latestBehavior === "skip") {
            effectiveEligibilityConflictPolicy = "skip";
          }
        } catch {
          // Keep the policy captured at attempt start when settings cannot be reread.
        }
      }
      if (!isDailyRun && effectiveEligibilityConflictPolicy === "ask_once") {
        const confirmKey = eligibilityConflictConfirmKey(row.id);
        const rawConfirmOrigin =
          URL.parse(prepared.finalUrl ?? target)?.origin ?? origin;
        const confirmOrigin =
          rawConfirmOrigin === "null" ? "" : rawConfirmOrigin;
        applications.needsYou.request(
          {
            applicationId: row.id,
            attempt: row.attempt,
            fieldKey: confirmKey,
            kind: "question",
            key: confirmKey,
            scope: { siteOrigin: confirmOrigin },
            prompt: formatEligibilityConflictConfirmPrompt(conflict),
            input: "choice",
            options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
            reusePrompt: false,
            answerScope: "employer",
            askReason: {
              kind: "no_source",
              check: "eligibility_conflict_confirmation",
              eligibilityConflict: conflict,
              detail:
                sanitizedResult.detail?.trim() ||
                [conflict.requirement, conflict.applicantFact]
                  .map((part) => {
                    const trimmed = part.replace(/\s+/gu, " ").trim();
                    if (!trimmed) return "";
                    return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
                  })
                  .filter(Boolean)
                  .join(" "),
            },
          },
          { reuseAnswers: false, degradeOnConflict: true },
        );
      } else if (isDailyRun || effectiveEligibilityConflictPolicy === "skip") {
        const conflictSkipReason = [
          isDailyRun
            ? "Daily skipped this job because of an eligibility requirement."
            : "Your eligibility preference is set to skip this job.",
          conflict.requirement,
          conflict.applicantFact,
        ].join(" ");
        if (
          !applications.skip(row.id, row.attempt, conflictSkipReason) &&
          current(row)
        ) {
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "failed",
            error: conflictSkipReason,
          });
        }
        await closePage(row.id, row.attempt);
        return;
      }
    }
    const pendingBatch = result.questions.filter(
      (q) => q.status === "detected" && !q.submittedAnswer,
    );
    const sharedDetailCounts = new Map<string, number>();
    if (pendingBatch.length > 1) {
      for (const question of pendingBatch) {
        const detail = (question.askReason?.detail ?? result.detail).trim();
        if (detail)
          sharedDetailCounts.set(
            detail,
            (sharedDetailCounts.get(detail) ?? 0) + 1,
          );
      }
    }
    if (pendingBatch.length > 0) {
      jobs.transaction(() => {
        for (const question of pendingBatch) {
          const known = describeForRun(question);
          const rawReason = question.askReason ?? {
            kind: "no_source" as const,
            detail: result.detail,
          };
          const rawDetail = rawReason.detail.trim();
          const duplicatedLongSummary =
            pendingBatch.length > 1 &&
            rawDetail.length > 240 &&
            (rawDetail === result.detail.trim() ||
              (sharedDetailCounts.get(rawDetail) ?? 0) > 1);
          const concisePrompt = question.prompt.replace(/\s+/gu, " ").trim();
          const conciseLabel =
            concisePrompt.length <= 120
              ? concisePrompt
              : `${concisePrompt.slice(0, 117).trimEnd()}…`;
          const description = question.description
            ?.replace(/\s+/gu, " ")
            .trim();
          const baseAskReason = duplicatedLongSummary
            ? {
                ...rawReason,
                detail:
                  description &&
                  description.length <= 240 &&
                  description !== rawDetail
                    ? description
                    : `Needs your answer for "${conciseLabel}". See the application summary for full run context.`,
              }
            : rawReason;
          const eligibility = eligibilityQuestionContext(
            question,
            job,
            profile,
          );
          const eligibilityCountry =
            eligibility?.country && /^[A-Z]{2}$/u.test(eligibility.country)
              ? eligibility.country
              : null;
          const askReason =
            eligibility && !baseAskReason.eligibilityContext
              ? {
                  ...baseAskReason,
                  eligibilityContext: {
                    kind: eligibility.kind,
                    country: eligibilityCountry,
                    fingerprint: createHash("sha256")
                      .update(
                        JSON.stringify({
                          kind: eligibility.kind,
                          country: eligibilityCountry,
                          jobId: eligibility.jobId,
                          location: eligibilityCountry
                            ? null
                            : normalizeFormQuestionPrompt(job.location),
                        }),
                      )
                      .digest("hex"),
                    jobId: eligibility.jobId,
                  },
                }
              : baseAskReason;
          // A country-scoped or job-conditional eligibility question must never
          // overwrite the global Profile sponsorship boolean.
          const validProfileTarget =
            question.profileTarget &&
            profileTargetFitsInput(question.profileTarget, known.input) &&
            !(
              eligibility &&
              question.profileTarget ===
                "workEligibility.requiresVisaSponsorship"
            )
              ? question.profileTarget
              : undefined;
          applications.needsYou.request(
            {
              applicationId: row.id,
              attempt: row.attempt,
              fieldKey: question.id,
              kind: "question",
              key: known.key,
              scope: {
                ...(eligibilityCountry ? { country: eligibilityCountry } : {}),
                siteOrigin: new URL(
                  question.currentFieldBinding?.pageUrl ??
                    agent?.finalUrl ??
                    target,
                ).origin,
              },
              prompt: question.prompt,
              input: known.input,
              options: known.options,
              reusePrompt: known.reusePrompt,
              existingQuestionId: question.existingQuestionId,
              consolidateQuestionIds: question.consolidateQuestionIds,
              ...(question.answerScope
                ? { answerScope: question.answerScope }
                : {}),
              ...(validProfileTarget
                ? { profileTarget: validProfileTarget }
                : {}),
              ...(question.factKey ? { factKey: question.factKey } : {}),
              ...(question.sameAsTaskId
                ? { sameAsTaskId: question.sameAsTaskId }
                : {}),
              askReason: question.roleSpecific
                ? { ...askReason, roleSpecific: true }
                : askReason,
            },
            { reuseAnswers: false, degradeOnConflict: true },
          );
        }
      });
    }
    if (retainedTechnicalFailure) {
      await finishTechnicalFailure();
      return;
    }
    // The raw engine's typed blockers distinguish access steps from technical failures.
    if (prepared && !prepared.pauses.some((pause) => pause.blocker))
      for (const task of applications.needsYou.accessForApplication(row.id))
        applications.needsYou.completeAccess(task.id, row.id);
    const steps = (prepared?.pauses ?? []).flatMap((pause) => {
      const kind = accessKind(pause.blocker);
      return kind
        ? [
            {
              kind,
              instructions: pause.summary,
              // A blocked embedded tab needs an external handoff. Companion
              // is already in the person's browser, on the exact form.
              // Keep its tab, current step and Continue binding together.
              ownBrowser:
                pause.blocker?.code === "browser_blocked" &&
                !result.companionBrowserId,
            },
          ]
        : [];
    });
    const ownBrowser = steps.find((step) => step.ownBrowser);
    const step = ownBrowser ?? steps[0];
    if (step) {
      const observedUrl = prepared?.finalUrl ?? result.replay.lastUrl ?? target;
      const rawFinalUrl = prepared?.finalUrl ?? result.replay.lastUrl;
      const rawEntryUrl = prepared?.handoffEntryUrl ?? null;
      const targetOrigin = URL.parse(target)?.origin ?? null;
      const finalOrigin = URL.parse(rawFinalUrl ?? "")?.origin ?? null;
      const entryOrigin = URL.parse(rawEntryUrl ?? "")?.origin ?? null;
      const snapshotOrigin =
        URL.parse(snapshot?.observation.pageUrl ?? "")?.origin ?? null;
      const preferEmployerCandidates = Boolean(
        ((finalOrigin && targetOrigin && finalOrigin !== targetOrigin) ||
          (entryOrigin && targetOrigin && entryOrigin !== targetOrigin)) &&
        (!snapshotOrigin || snapshotOrigin === targetOrigin),
      );
      const ownBrowserUrlCandidates = preferEmployerCandidates
        ? [rawFinalUrl, rawEntryUrl, snapshot?.observation.pageUrl]
        : [snapshot?.observation.pageUrl, rawFinalUrl, rawEntryUrl];
      const formUrl =
        prepared?.finalUrl && prepared.finalUrl !== target
          ? prepared.finalUrl
          : (result.replay.lastUrl ?? observedUrl);
      const pageUrl =
        step.kind === "captcha"
          ? handoffEntryUrl(
              target,
              ownBrowser
                ? ownBrowserUrlCandidates
                : [formUrl, rawEntryUrl, review?.pageUrl],
              job.url,
            )
          : step.kind === "other"
            ? (sanitizeReopenUrl(observedUrl) ?? sanitizeReopenUrl(target))
            : null;
      jobs.transaction(() => {
        applications.needsYou.request({
          applicationId: row.id,
          attempt: row.attempt,
          fieldKey: "site_access",
          kind: step.kind,
          key: "site_access",
          scope: {
            siteOrigin: new URL(
              pageUrl ?? sanitizeReopenUrl(observedUrl) ?? target,
            ).origin,
          },
          // Request and tab IDs belong in command history, not in the
          // instructions the person sees on a site handoff.
          prompt:
            ownBrowser?.instructions ??
            steps.map((entry) => entry.instructions).join("\n\n"),
          input: "text",
          options: [],
          ...(ownBrowser && pageUrl ? { blockedUrl: pageUrl } : {}),
          ...(pageUrl ? { pageUrl } : {}),
        });
        if (ownBrowser)
          applications.block(row.id, row.attempt, ownBrowser.instructions);
      });
    }
    if (ownBrowser) {
      // Own-browser handoffs send the person to their external Chrome with the
      // answer sheet; close the blocked embedded tab and its subframes now.
      await closePage(row.id, row.attempt);
      return;
    }
    if (result.state === "paused")
      applications.needsYou.retainOpenFactQuestions(row.id, row.attempt);
    if (applications.getApplication(row.id)?.state === "needs_you") {
      waiting.set(row.id, row.attempt);
      if (
        reviewRefill ||
        // Companion already posted a waiting card. Only a person's Open
        // action should bring a background Chrome window to the foreground.
        (!result.companionBrowserId &&
          applications.needsYou.accessForApplication(row.id).length &&
          !applications.isQuietNeedsYou(row.id))
      ) {
        await showAccessPage(row);
      }
      return;
    }
    if (result.state !== "ready") {
      if (switchedToAlwaysApplyMidRun && result.state === "paused") {
        // The person switched to Always apply (or confirmed this job) while
        // this attempt was in flight under ask_once, and nothing else blocks
        // it: queue one fresh attempt under always_apply instead of failing or
        // asking for confirmation.
        jobs.transaction(() => {
          applications.confirmEligibilityConflict(row.id);
          applications.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "stopped",
          });
          applications.retryPreparation(row.id, row.attempt, {
            automatic: true,
          });
        });
        return;
      }
      const nextState =
        result.blocker?.code === "application_closed"
          ? "closed"
          : result.state === "cancelled" || recordedSiteQuotaCooldown
            ? "stopped"
            : "failed";
      const failureReason = recordedSiteQuotaCooldown
        ? formatSiteQuotaPauseReason(recordedSiteQuotaCooldown)
        : sanitizedResult.detail?.trim() ||
          sanitizedResult.summary?.trim() ||
          sanitizedResult.blocker?.summary?.trim() ||
          (nextState === "failed"
            ? "The application could not finish."
            : nextState === "stopped"
              ? APPLY_ENDED_WITHOUT_REASON
              : null);
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: nextState,
        ...(failureReason ? { error: failureReason } : {}),
      });
      await closePage(row.id, row.attempt);
      return;
    }
    if (recordedSiteQuotaCooldown && !prepared?.readyToSend) {
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: formatSiteQuotaPauseReason(recordedSiteQuotaCooldown),
      });
      await closePage(row.id, row.attempt);
      return;
    }
    if (
      !recordedSend &&
      !matchesCurrentApprovedAggressive(row.jobId, artifact)
    ) {
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
      });
      await closePage(row.id, row.attempt);
      return;
    }
    if (prepared?.readyToSend) {
      await send(
        row,
        artifact,
        envelope,
        profileDigest,
        signal,
        false,
        prepared.readyToSend,
      );
    } else {
      const hasFilledForm = Boolean(
        review &&
        (review.answers.length > 0 ||
          review.attachments.length > 0 ||
          review.letter !== null ||
          review.intermediateSaved),
      );
      if (
        !hasFilledForm &&
        !recordedSend &&
        earlierSend.length === 0 &&
        !applications.waitsOnFile(row.id) &&
        (sends || Boolean(prepared?.employerPageLocation))
      ) {
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "stopped",
          error:
            sanitizedResult.detail?.trim() ||
            sanitizedResult.summary?.trim() ||
            APPLY_ENDED_WITHOUT_REASON,
        });
        await closePage(row.id, row.attempt);
        return;
      }
      // Fill in for me leaves the send to the person: its finish is the
      // run's summary, already saved with its execution, never an error. A
      // Send for me run that finished without sending keeps why it waits.
      await leaveForPerson(
        row,
        sends
          ? `The model finished without sending: ${sanitizedResult.detail}`
          : undefined,
      );
      if (
        reviewRefill &&
        applications.getApplication(row.id)?.state === "ready"
      )
        await browser
          .focusRetainedApplicationPage?.("target_site", identity.resultId)
          .catch(onError);
    }
  }

  async function send(
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    original: ApplicationAuthorityEnvelope | null,
    profileDigest: string,
    signal: AbortSignal,
    personClicked = false,
    decision?: NonNullable<ApplyAgentResult["readyToSend"]>,
    callId?: string,
  ): Promise<void> {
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
          if (
            !latest ||
            latest.attempt !== row.attempt ||
            signal.aborted ||
            ["stopped", "failed", "submitted"].includes(latest.state)
          )
            return;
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
          if (
            !applications.beginSubmission(row.id, row.attempt, {
              newSendDecision: !!callId,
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
                outcome.outcome.browserAction?.detail ??
                  outcome.outcome.browserAction?.reason ??
                  "The send was recorded as not submitted.",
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

  /**
   * The person checked the site after a send the app could not confirm and
   * says what it shows. Their word settles the row: sent moves it to
   * Applied; not sent stops it, so nothing sends it again by itself.
   */
  async function reportSendByPerson(
    id: number,
    sent: boolean,
  ): Promise<boolean> {
    const row = applications.getApplication(id);
    if (!row || row.state === "submitted" || row.submittedAt !== null)
      return false;
    const job = jobs.getJob(row.jobId);
    const previous = applications.getSubmissionReceipt(id);
    const page =
      applications.getWork(id)?.reviewCard?.pageUrl ??
      (job ? applicationPageUrl(job) : null) ??
      job?.url ??
      null;
    const destination =
      page && URL.canParse(page)
        ? (() => {
            const parsed = new URL(page);
            return { origin: parsed.origin, safePath: parsed.pathname };
          })()
        : (previous?.evidence[0]?.destination ?? null);
    if (!destination) return false;
    const identity = applicationIdentity(id, row.attempt);
    const at = new Date().toISOString();
    const summary = personSendReportSummary(sent);
    const settled = await settleAllUnsettledApplicationSends({
      repository: deps.authorityRepository,
      jobId: String(row.jobId),
      applicationRecordId: identity.applicationRecordId,
      resolution: sent ? "submitted" : "not_submitted",
      evidenceKind: "operator_confirmation",
      summary,
      destination,
      primarySendCallId:
        previous?.outcome === "outcome_uncertain"
          ? previous.idempotencyKey
          : null,
      now: at,
    });
    if (
      !settled.allSettled ||
      settled.effectiveAfter.unsettledNonWaiting.length > 0
    ) {
      return false;
    }
    // Sent, reopened and sent again is another send, so each report has an id
    // of its own.
    const key = ownSendReportKey(identity.resultId, randomUUID());
    // Their "sent" is not about a press the site refused. It is a send of
    // their own, so that press's form is never shown as what went out.
    const settles =
      sent && previous?.outcome === "not_submitted" ? null : previous;
    const receipt =
      settled.primaryOutcome ??
      SubmissionOutcomeRecordSchema.parse({
        id: key,
        preflightId: settles?.preflightId ?? key,
        idempotencyKey: settles?.idempotencyKey ?? key,
        authorityEnvelopeId: settles?.authorityEnvelopeId ?? key,
        authorityRevision: settles?.authorityRevision ?? 1,
        ...identity,
        jobId: String(row.jobId),
        outcome: sent ? "submitted" : "not_submitted",
        attemptedAt: settles?.attemptedAt ?? at,
        verifiedAt: sent ? at : null,
        evidence: [
          {
            id: key,
            kind: "operator_confirmation",
            observedAt: at,
            destination,
            artifactRefId: null,
            summary,
          },
        ],
        retry: {
          eligible: false,
          blockReason: sent ? "submission_confirmed" : "policy_decision",
        },
      });
    if (!applications.reportSendByPerson(id, receipt)) return false;
    scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt());
    active.get(id)?.abort();
    uncertainCheckControllers.get(id)?.abort();
    for (const controller of personSends.get(id) ?? []) controller.abort();
    await closeAllPages(id, row.attempt);
    return true;
  }

  /** A receipt for the person's own send on the site, by its own key. */
  function personReceipt(
    row: ApplicationRow,
    attempt: number,
    outcome:
      | { kind: "pressed"; at: string; url: URL }
      | { kind: "confirmed"; attemptedAt: string; url: URL; summary: string },
  ): SubmissionOutcomeRecord {
    const identity = applicationIdentity(row.id, attempt);
    const key = `person_${identity.resultId}`;
    const at = new Date().toISOString();
    const confirmed = outcome.kind === "confirmed";
    return SubmissionOutcomeRecordSchema.parse({
      id: confirmed ? key : `${key}_pressed`,
      preflightId: key,
      idempotencyKey: key,
      authorityEnvelopeId: key,
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: confirmed ? "submitted" : "outcome_uncertain",
      attemptedAt: confirmed ? outcome.attemptedAt : outcome.at,
      verifiedAt: confirmed ? at : null,
      evidence: [
        {
          id: key,
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: outcome.url.origin,
            safePath: outcome.url.pathname,
          },
          artifactRefId: null,
          summary: confirmed
            ? outcome.summary
            : "You pressed send on the site; it has not confirmed the application yet.",
        },
      ],
      retry: {
        eligible: false,
        blockReason: confirmed ? "submission_confirmed" : "outcome_uncertain",
      },
    });
  }

  /**
   * The person pressed the form's send on the site in their own window, and
   * the site has not confirmed it. From that press the application is
   * Uncertain. Their page stays available for checking and an explicit
   * outcome can settle the recorded press without another send.
   */
  async function recordPersonPress(
    row: ApplicationRow,
    attempt: number,
  ): Promise<boolean> {
    const identity = applicationIdentity(row.id, attempt);
    const page = await browser
      .readApplicationPageWithPerson?.("target_site", identity.resultId, {
        onlyIfSendPressed: true,
      })
      .catch(() => null);
    const pressedAt = page?.sendPressedAt;
    return (
      !!page?.url &&
      !!pressedAt &&
      recordPersonSend(row, attempt, pressedAt, page.url)
    );
  }

  function recordPersonSend(
    row: ApplicationRow,
    attempt: number,
    pressedAt: string,
    pageUrl: string,
  ): boolean {
    if (Date.parse(pressedAt) < Date.parse(row.updatedAt) || !current(row))
      return false;
    const receipt = personReceipt(row, attempt, {
      kind: "pressed",
      at: pressedAt,
      url: new URL(pageUrl),
    });
    if (!applications.recordSubmission(row.id, attempt, receipt)) return false;
    // As after Apply's own uncertain send: check now when offline, and
    // schedule the delayed mailbox check either way.
    if (offline()) applications.scheduleReceiptCheck(row.id, attempt);
    planLateReceiptCheck({ ...row, attempt });
    waiting.delete(row.id);
    return true;
  }

  function accessKind(
    blocker: ApplyBlocker | null | undefined,
  ): Exclude<NeedsYouKind, "question"> | null {
    if (blocker?.code === "person_step_required" && blocker.requiresPerson)
      return "other";
    return (blocker?.code === "browser_blocked" ||
      blocker?.code === "security_challenge") &&
      blocker.requiresPerson
      ? "captcha"
      : blocker?.code === "multi_factor_required"
        ? "mfa"
        : blocker?.code === "site_login_required" ||
            blocker?.code === "account_creation_required"
          ? "sign_in"
          : null;
  }

  /** The person fixed the upload on the page: drop its item, finish the rest. */
  async function checkUploadRepair(
    row: ApplicationRow,
    readUnheld = true,
  ): Promise<boolean> {
    if (
      row.state !== "needs_you" ||
      !applications.needsYou.waitsOn(row.id, UPLOAD_REPAIR_QUESTION_ID)
    )
      return false;
    const key = applicationIdentity(row.id, row.attempt).resultId;
    const raw =
      (await browser
        .readApplicationPageWithPerson?.("target_site", key)
        .catch(() => null)) ??
      (readUnheld
        ? await browser
            .readApplicationPageBinding?.("target_site", key)
            .catch(() => null)
        : null);
    if (!raw || raw.loading || !current(row)) return false;
    const page = buildApplyFormObservation(raw, new Date().toISOString());
    // The item names the fields whose upload failed; only a confirmed file
    // in each of those same fields clears it. Another field's upload (a
    // cover letter) succeeding says nothing about the resume.
    const item = applications.needsYou
      .forApplication(row.id)
      .find((task) => isUploadRepairPrompt(task.prompt));
    const fields = (item?.prompt ?? "")
      .replace(/ — upload (?:failed|not confirmed)$/u, "")
      .split(", ")
      .filter(Boolean);
    const problems = new Set(
      fileUploadProblems(page).map((problem) => problem.control.ref),
    );
    const accepted =
      fields.length > 0 &&
      fields.every((label) =>
        page.controls.some(
          (control) =>
            control.kind === "file" &&
            !control.disabled &&
            questionPrompt(control) === label &&
            (control.answered || control.upload?.network === "accepted") &&
            !problems.has(control.ref),
        ),
      ) &&
      applications.needsYou.dropQuestion(
        row.id,
        row.attempt,
        UPLOAD_REPAIR_QUESTION_ID,
      );
    if (accepted) wake();
    return accepted;
  }

  async function watch(): Promise<void> {
    if (stopped || watching) return;
    watching = true;
    try {
      for (const [id, attempt] of waiting) {
        const row = applications.getApplication(id);
        if (
          !row ||
          ["stopped", "skipped", "failed", "submitted", "uncertain"].includes(
            row.state,
          )
        ) {
          await closePage(id, attempt);
          continue;
        }
        if (
          row.attempt !== attempt ||
          !["ready", "needs_you"].includes(row.state)
        ) {
          waiting.delete(id);
          continue;
        }
        // Check for a personal send every cycle. Only an outstanding upload
        // repair needs the page's controls, and unheld pages are read when due.
        const now = Date.now();
        const plan = watchPlan.get(id);
        const due = !plan || now >= plan.next;
        if (due)
          watchPlan.set(id, {
            next:
              now +
              (plan && now < plan.closeUntil ? WATCH_CLOSE_MS : WATCH_IDLE_MS),
            closeUntil: plan?.closeUntil ?? 0,
          });
        if (await recordPersonPress(row, attempt)) continue;
        if (await checkUploadRepair(row, due)) continue;
      }
      for (const id of watchPlan.keys())
        if (!waiting.has(id)) watchPlan.delete(id);
    } finally {
      watching = false;
    }
  }

  /** A receipt check uses a browser slot, but never claims another Apply attempt. */
  function nextReceiptCheck(): ApplicationRow | null {
    const now = Date.now();
    scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt(now));
    if (!applications.hasDueReceiptCheck(now)) return null;
    const occupied = occupiedSiteKeys();
    for (const row of applications.pendingReceiptChecks({ dueAt: now })) {
      if (active.has(row.id) || checkingUncertain.has(row.id)) continue;
      const target = expectedApplicationSiteTarget(
        row,
        jobs.getJob(row.jobId),
        applications,
      );
      if (occupied.has(target.siteKey)) continue;
      if (
        target.url &&
        (browser.applicationSitePausedUntil?.(target.url) ?? 0) > now
      )
        continue;
      return row;
    }
    return null;
  }

  function wake(): void {
    if (stopped) return;
    scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt());
    // Even a full queue needs to observe a disconnection during a check.
    if (uncertainCheckControllers.size) noteConnectivity();
    void reviewWaitingForms();
    if (pumping) {
      pumpAgain = true;
      return;
    }
    pumping = withoutModelRequestYield(() =>
      (async () => {
        while (
          !stopped &&
          workerCount() < capacity() &&
          !(await readPaused())
        ) {
          if (stopped || workerCount() >= capacity()) break;
          // Access is unknown on launch. Prefer work already in the queue.
          // Otherwise one previously refused application can establish that
          // access is back. Leave the rest failed until a call succeeds.
          if (checkAccessOnStart && !stopped) {
            checkAccessOnStart = false;
            if (
              access().status() === "unknown" &&
              workerCount() === 0 &&
              !applications.hasDueReceiptCheck() &&
              !applications.hasClaimableWork(rejectedRequests, factsRecheck())
            ) {
              retryRefusedApplications("oldest");
            }
          }
          // While the AI account refuses calls, queued applications wait in
          // the queue instead of each failing; the periodic check claims one.
          if (access().status() === "blocked" && checksAllowed === 0) break;
          // No network: queued work waits for it instead of each failing.
          if (noteConnectivity()) break;
          const pendingCheck = nextReceiptCheck();
          if (pendingCheck) {
            if (access().status() === "blocked") checksAllowed--;
            void startUncertainSendCheck(pendingCheck.id, {
              automatic: true,
            }).catch((error) => {
              if (!stopped) onError(error);
            });
            continue;
          }
          // An idle queue must not hydrate every form that still needs a person.
          if (
            !applications.hasClaimableWork(rejectedRequests, factsRecheck())
          ) {
            clearSiteCooldownWake();
            break;
          }
          let employerLimit: number | null = null;
          try {
            employerLimit = readEmployerPacingLimitFromSettings(
              (await deps.readInputs()).settings,
            );
          } catch {
            // A failed settings read is reported by the run itself.
          }
          if ((await readPaused()) || stopped || workerCount() >= capacity())
            break;
          // Network or account access can change while loading settings or
          // starting the browser. Leave the attempt untouched until ready.
          if (noteConnectivity()) break;
          const checkingAccess = access().status() === "blocked";
          if (checkingAccess && checksAllowed === 0) break;
          // Use one cutoff and active set through the synchronous claim.
          const recheck = factsRecheck();
          const deferredByPacing = resolvePacingAndCooldownExclusions({
            applications,
            candidates: applications.claimableWork(rejectedRequests, recheck),
            activeIds: recheck.activeIds,
            employerLimit,
          });
          const sites = resolveSiteQueueExclusions({
            applications,
            candidates: applications.claimableWork(
              rejectedRequests,
              recheck,
              deferredByPacing,
            ),
            occupiedSiteKeys: occupiedSiteKeys(),
            activePostingKeys: new Set(
              [...activeRunState.values()].flatMap((run) => run.postingKeys),
            ),
            sitePausedUntil: browser.applicationSitePausedUntil?.bind(browser),
          });
          scheduleSiteCooldownWake(sites.nextWakeAt);
          const deferred = mergeDeferredApplicationIds(
            deferredByPacing,
            sites.deferred,
          );
          if (!browserReady && deps.waitForBrowserReady) {
            if (
              !applications.hasClaimableWork(
                rejectedRequests,
                recheck,
                deferred,
              )
            )
              break;
            await deps.waitForBrowserReady();
            browserReady = true;
            // Sites, account access and connectivity may have changed meanwhile.
            continue;
          }
          const row = applications.claimNext(
            rejectedRequests,
            recheck,
            deferred,
          );
          if (!row) break;
          if (checkingAccess) checksAllowed--;
          void runClaimed(row, new AbortController());
        }
      })(),
    )
      .catch((error) => {
        if (!stopped) onError(error);
      })
      .finally(() => {
        pumping = null;
        notifyActivityChange();
        if (pumpAgain) {
          pumpAgain = false;
          wake();
        }
      });
  }

  /** Runs one claimed attempt, settling it if the run itself fails. */
  function runClaimed(
    row: ApplicationRow,
    controller: AbortController,
  ): Promise<void> {
    active.set(row.id, controller);
    const job = jobs.getJob(row.jobId);
    activeRunState.set(row.id, {
      jobId: row.jobId,
      attempt: row.attempt,
      artifact: null,
      siteKey: expectedApplicationSiteTarget(row, job, applications).siteKey,
      postingKeys: job ? applicationPostingKeys(job) : [],
      hasOpenPress: () => false,
      hasUnconfirmedSend: () => false,
    });
    notifyActivityChange();
    const settleAggressiveInvalidation = async () => {
      const sent = await recordedSend(deps.authorityRepository, row).catch(
        (ledgerError: unknown) => (onError(ledgerError), null),
      );
      if (sent) {
        const followed = applications.followSendLedger(
          row.id,
          row.attempt,
          sent,
        );
        const currentState = applications.getApplication(row.id)?.state;
        if (
          followed ||
          currentState === "submitted" ||
          currentState === "uncertain"
        ) {
          if (
            sent.outcome === "submitted" ||
            (sent.outcome === "outcome_uncertain" &&
              !isWaitingSendOutcome(sent))
          )
            await closePage(row.id, row.attempt).catch(onError);
          else waiting.delete(row.id);
          return;
        }
      }
      if (applications.getApplication(row.id)?.state === "submitting") {
        applications.submissionUnknown(row.id, row.attempt);
        waiting.delete(row.id);
        return;
      }
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
      });
      await closePage(row.id, row.attempt).catch(onError);
    };
    return run(row, controller.signal)
      .then(async () => {
        if (
          !stopped &&
          controller.signal.reason instanceof AggressiveApprovalInvalidatedError
        ) {
          await settleAggressiveInvalidation();
          return;
        }
        // A run that returned while its row still says it is working leaves
        // nothing behind to settle it: that is our failure to report.
        if (stopped || controller.signal.aborted) return;
        const latest = applications.getApplication(row.id);
        if (
          latest?.attempt === row.attempt &&
          (latest.state === "running" || latest.state === "submitting")
        )
          throw new Error(
            "The application run ended without recording a result.",
          );
      })
      .catch(async (error) => {
        if (stopped) return;
        if (
          error instanceof AggressiveApprovalInvalidatedError ||
          controller.signal.reason instanceof AggressiveApprovalInvalidatedError
        ) {
          await settleAggressiveInvalidation();
          return;
        }
        const requestRejected = getRejectedModelRequest(error) !== null;
        try {
          // A hold the row cannot take (it is already sending) falls
          // through to the ledger, like any other failed run.
          if (
            !requestRejected &&
            (await deps.isHoldingCurrent()) &&
            applications.continuePreparation(row.id, row.attempt)
          )
            return;
        } catch (holdError) {
          onError(holdError);
        }
        if (!controller.signal.aborted) onError(error);
        try {
          await settleFailedRun(row, error, requestRejected, controller.signal);
        } catch (settleError) {
          // Settling threw partway: the row still must not stay working with
          // nothing left to finish it.
          onError(settleError);
          settleWithoutLedger(row, error);
        }
      })
      .finally(() => {
        if (active.get(row.id) === controller) {
          // A recovered outage earlier in preparation is unrelated to a
          // subsequent online send. Only a loss at or after Send qualifies.
          if (
            !stopped &&
            !controller.signal.aborted &&
            offline() &&
            applications.getApplication(row.id)?.state === "uncertain"
          ) {
            applications.scheduleReceiptCheck(row.id, row.attempt);
          }
          active.delete(row.id);
          const key = applicationIdentity(row.id, row.attempt).resultId;
          if (
            pendingAccessReturns.delete(key) &&
            !stopped &&
            !controller.signal.aborted
          ) {
            const latest = applications.getApplication(row.id);
            if (latest?.attempt === row.attempt) continueAccess(latest);
          }
          activeRunState.delete(row.id);
          lostNetwork.delete(row.id);
        }
        wake();
        notifyActivityChange();
      });
  }

  /** Settles an attempt whose run failed: the send ledger first, then failed. */
  async function settleFailedRun(
    row: ApplicationRow,
    error: unknown,
    requestRejected: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    // The run failed after the ledger recorded its send: the row says
    // what the ledger says, never Failed with Apply again on offer.
    const sent = await recordedSend(deps.authorityRepository, row).catch(
      (ledgerError: unknown) => (onError(ledgerError), null),
    );
    if (sent) {
      const followed = applications.followSendLedger(row.id, row.attempt, sent);
      const currentState = applications.getApplication(row.id)?.state;
      if (
        followed ||
        currentState === "submitted" ||
        currentState === "uncertain"
      ) {
        if (sent.outcome === "submitted")
          await closePage(row.id, row.attempt).catch(onError);
        else {
          waiting.delete(row.id);
          const nonWaitingUncertain =
            sent.outcome === "outcome_uncertain" && !isWaitingSendOutcome(sent);
          // An exception interrupted this attempt after Send. Recover as for
          // a crash, even if the machine stayed online. A completed model
          // decision, an old ledger row alone or a Stop cannot trigger it.
          if (
            !stopped &&
            !signal.aborted &&
            activeRunState.get(row.id)?.hasUnconfirmedSend() &&
            nonWaitingUncertain &&
            sent.resultId === applicationIdentity(row.id, row.attempt).resultId
          ) {
            applications.scheduleReceiptCheck(row.id, row.attempt);
          }
          if (
            !stopped &&
            !signal.aborted &&
            nonWaitingUncertain &&
            sent.resultId === applicationIdentity(row.id, row.attempt).resultId
          )
            planLateReceiptCheck(row);
          if (nonWaitingUncertain)
            await closePage(row.id, row.attempt).catch(onError);
        }
        return;
      }
    }
    if (applications.getApplication(row.id)?.state === "submitting") {
      applications.submissionUnknown(row.id, row.attempt);
      waiting.delete(row.id);
      if (!stopped && !signal.aborted) {
        applications.scheduleReceiptCheck(row.id, row.attempt);
      }
      return;
    } else if (requestRejected) {
      parkRejectedRequest(row);
      return;
    } else
      applications.finishPreparation({
        id: row.id,
        attempt: row.attempt,
        state: "failed",
        error:
          getAiProviderAccessFailure(error)?.message ??
          (error instanceof Error
            ? error.message
            : "The application could not finish."),
      });
    await closePage(row.id, row.attempt).catch(onError);
    await requeueAfterNetworkLoss(row, signal);
  }

  /** The last settle when the ledger path itself threw: nothing stays working. */
  function settleWithoutLedger(row: ApplicationRow, error: unknown): void {
    try {
      const latest = applications.getApplication(row.id);
      if (latest?.attempt !== row.attempt) return;
      if (latest.state === "submitting")
        applications.submissionUnknown(row.id, row.attempt);
      else if (latest.state === "running")
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "failed",
          error:
            error instanceof Error
              ? error.message
              : "The application could not finish.",
        });
    } catch (fallbackError) {
      onError(fallbackError);
    }
  }

  const reconcileInvalidatedAggressiveApplications = (
    changedJobIds: readonly number[] | null,
  ): void => {
    const matchesChanged = (jobId: number) =>
      changedJobIds === null || changedJobIds.includes(jobId);

    for (const [id, controller] of active) {
      const state = activeRunState.get(id);
      if (!state || !matchesChanged(state.jobId)) continue;
      if (state.artifact === null) continue;
      if (matchesCurrentApprovedAggressive(state.jobId, state.artifact))
        continue;
      if (state.hasOpenPress()) continue;
      const latest = applications.getApplication(id);
      if (latest?.attempt === state.attempt && latest.state === "running") {
        controller.abort(new AggressiveApprovalInvalidatedError());
      }
    }

    // Unanswered questions survive edits, upgrades and restarts. Answering
    // can put the same form back in the queue. Its next attempt will pick up
    // the newly approved file, and claimNext waits for that approval.
    for (const id of applications.unstartedAwaitingApproval(changedJobIds)) {
      if (active.has(id) || personSends.has(id)) continue;
      applications.stop(id, AGGRESSIVE_APPROVAL_REQUIRED_ERROR);
    }
    for (const app of applications.preparedForResumeReview(changedJobIds)) {
      if (active.has(app.id) || personSends.has(app.id)) continue;
      let reason = AGGRESSIVE_APPROVAL_REQUIRED_ERROR;
      try {
        const attachment = applications.getResumeArtifact(app.id, app.attempt);
        if (
          attachment &&
          matchesCurrentApprovedAggressive(app.jobId, attachment)
        )
          continue;
      } catch {
        // Keep other applications recoverable without logging the contents
        // of a damaged file record.
        reason =
          "Could not read the resume attached to this form. Review the file in Shortlisted and try again.";
        onError(
          new Error(`Application ${app.id}, attempt ${app.attempt}: ${reason}`),
        );
      }
      if (applications.stop(app.id, reason))
        void closeAllPages(app.id, app.attempt).catch(onError);
    }
  };

  return {
    async start() {
      if (!stopped) return;
      await deps.authorityRepository.recoverArmedSubmissionAttempts({
        now: new Date().toISOString(),
      });
      for (const row of applications.listWorkInState("submitting", null)) {
        const outcomes = await currentSendOutcomes(
          deps.authorityRepository,
          await deps.authorityRepository.listSubmissionOutcomeRecords({
            jobId: String(row.jobId),
          }),
        );
        const identity = applicationIdentity(row.id, row.attempt);
        const [saved] = outcomes
          .map((outcome) => SubmissionOutcomeRecordSchema.parse(outcome))
          .filter(
            (receipt) =>
              receipt.runId === identity.runId &&
              receipt.resultId === identity.resultId,
          )
          .sort(compareSendAttempts);
        jobs.transaction(() => {
          if (saved) applications.recordSubmission(row.id, row.attempt, saved);
          else applications.submissionUnknown(row.id, row.attempt);
          if (
            !saved ||
            (saved.outcome === "outcome_uncertain" &&
              !isWaitingSendOutcome(saved))
          ) {
            applications.scheduleReceiptCheck(row.id, row.attempt);
          }
        });
      }
      await followRecordedSends(applications, deps.authorityRepository, {
        scheduleInterruptedRunningChecks: true,
        transaction: (write) => jobs.transaction(write),
      });
      rejectedRequests.clear();
      browserReady = !deps.waitForBrowserReady;
      stopped = false;
      unsubscribePersonSend =
        browser.onApplicationSendPressed?.((press) => {
          const match = /^application_(\d+)_attempt_(\d+)$/u.exec(
            press.resultId,
          );
          if (!match) return;
          const row = applications.getApplication(Number(match[1]));
          if (row?.attempt === Number(match[2]))
            recordPersonSend(row, row.attempt, press.pressedAt, press.pageUrl);
        }) ?? null;
      applications.recoverPreparation();
      resumes.requeue();
      applications.needsYou.reconcileSavedQuestions();
      // What waiting forms hold now, for telling them later what changed.
      applications.factsRecheck.ensureSnapshot();
      reconcileInvalidatedAggressiveApplications(null);
      for (const state of ["ready", "needs_you"] as const)
        for (const row of applications.listWorkInState(state, null))
          waiting.set(row.id, row.attempt);
      unsubscribe = jobs.onChange((change) => {
        if (change.cause === "settings") {
          reconcileInvalidatedAggressiveApplications(null);
          wake();
          notifyActivityChange();
          return;
        }
        if (change.cause === "profile") {
          reconcileInvalidatedAggressiveApplications(null);
          return;
        }
        if (
          change.cause !== "application" &&
          !change.stages.includes("resume") &&
          !change.stages.includes("shortlisted")
        )
          return;
        if (change.cause === "resume") {
          reconcileInvalidatedAggressiveApplications(change.ids);
        }
        for (const [id, controller] of active) {
          const row = applications.getApplication(id);
          if (!row || row.state === "stopped") controller.abort();
        }
        wake();
        notifyActivityChange();
      });
      timer = setInterval(() => {
        noteConnectivity();
        void watch().catch(onError);
        wake();
      }, 2_000);
      timer.unref();
      const stopHearing = access().onChange((status) => {
        if (status !== "available") return;
        checksAllowed = 0;
        if (!retryRefusedApplications()) wake();
      });
      const stopChecking = access().onRecheck(checkWithOneApplication, [
        "apply",
      ]);
      stopWatchingAccess = () => {
        stopHearing();
        stopChecking();
      };
      // Calls already went through since the app started: what the account
      // refused earlier goes again now.
      const startupAccess = access().status();
      checkAccessOnStart = startupAccess === "unknown";
      if (startupAccess === "available") retryRefusedApplications();
      await readPaused();
      wake();
    },
    stop() {
      if (!stopped) noteConnectivity();
      stopped = true;
      browserReady = !deps.waitForBrowserReady;
      unsubscribe?.();
      unsubscribe = null;
      stopWatchingAccess?.();
      stopWatchingAccess = null;
      unsubscribePersonSend?.();
      unsubscribePersonSend = null;
      if (timer) clearInterval(timer);
      timer = null;
      clearSiteCooldownWake();
      clearReceiptCheckWake();
      for (const [jobId, lease] of activeWriteLeases) {
        resumes.releaseWriteLease(jobId, lease);
      }
      activeWriteLeases.clear();
      for (const controller of active.values()) controller.abort();
      for (const controller of uncertainCheckControllers.values())
        controller.abort();
      for (const controllers of personSends.values())
        for (const controller of controllers) controller.abort();
      notifyActivityChange();
    },
    isActive,
    onActivityChange(listener: (active: boolean) => void) {
      activityListeners.add(listener);
      return () => {
        activityListeners.delete(listener);
      };
    },
    wake,
    /**
     * The person pressed Send on a Ready form, or the sidebar sent one with
     * its call ID. The in-app model sends it: it reads the page as it is now
     * (the form they reviewed, or a reloaded or reopened one, which it
     * restores from the recorded answers first) and presses the form's own
     * send control through the send ledger. A second press, or the same
     * call ID again, starts nothing.
     */
    async sendPrepared(id: number, callId?: string): Promise<boolean> {
      const row = applications.getApplication(id);
      const work = row ? applications.getWork(id) : null;
      if (!row || row.state === "running" || !work || !jobs.getJob(row.jobId))
        return false;
      const existingArtifact =
        work.resumeArtifact ?? applications.getResumeArtifact(id);
      if (!matchesCurrentApprovedAggressive(row.jobId, existingArtifact)) {
        if (applications.stop(row.id, AGGRESSIVE_APPROVAL_REQUIRED_ERROR)) {
          await closeAllPages(row.id, row.attempt).catch(onError);
        }
        return false;
      }
      const claimed = applications.claimPersonSend(
        id,
        row.attempt,
        callId ?? null,
      );
      // The press is the person's own action, recorded in the run trace
      // under both attempts: the form they reviewed and the run that sends it.
      traceEvent("operator_action", {
        source: callId ? "person (sidebar)" : "person",
        action: "send_application",
        applicationKeys: [
          applicationIdentity(id, row.attempt).resultId,
          ...(claimed
            ? [applicationIdentity(id, claimed.attempt).resultId]
            : []),
        ],
        detail: claimed
          ? `Send pressed on the ${row.state} application (attempt ${row.attempt}); attempt ${claimed.attempt} sends it`
          : `Send pressed on the ${row.state} application (attempt ${row.attempt}); it started no new send`,
        outcome: claimed ? "ok" : "no new send",
        ...(callId ? { callId } : {}),
      });
      if (!claimed) return false;
      const controller = new AbortController();
      const controllers = personSends.get(id) ?? new Set<AbortController>();
      controllers.add(controller);
      personSends.set(id, controllers);
      notifyActivityChange();
      try {
        await runClaimed(claimed, controller);
        return applications.getApplication(id)?.state === "submitted";
      } finally {
        controllers.delete(controller);
        if (!controllers.size) personSends.delete(id);
        notifyActivityChange();
      }
    },
    checkAccess(taskId: number): Promise<boolean> {
      return Promise.resolve().then(() => {
        if (!applications.needsYou.details(taskId)) return false;
        let retrying = false;
        for (const app of applications.needsYou.applicationsToCheckForAccess(
          taskId,
        )) {
          watchClosely(app.id);
          // An account session may carry across pages. Each application
          // observes its own tab and falls back to its own posting if lost.
          if (applications.retryAccessForPerson(app.id, app.attempt))
            retrying = true;
        }
        if (retrying) wake();
        return applications.needsYou.details(taskId) === null;
      });
    },
    reportSendByPerson,
    /** The person's correction to an unsent letter; the next fill or send uses it. */
    saveLetterEdit(id: number, text: string) {
      const row = applications.getApplication(id);
      return saveApplicationLetterEdit({
        row,
        job: row ? jobs.getJob(row.jobId) : null,
        receipt: row ? applications.getSubmissionReceipt(id) : null,
        text,
        save: deps.documentManager.saveApprovedApplicationLetter?.bind(
          deps.documentManager,
        ),
      });
    },
    retryPreparation(id: number, mode?: ApplicationApplyMode): boolean {
      const row = applications.getApplication(id);
      if (!row || !isResumeApplyReady(row.jobId)) return false;
      const queued = applications.retryPreparation(
        id,
        row.attempt,
        mode ? { mode } : undefined,
      );
      if (queued) wake();
      return queued;
    },
    refillForReview(id: number, attempt: number): boolean {
      const row = applications.getApplication(id);
      const work = applications.getWork(id);
      // A failed restart can leave the last recorded review one or more
      // attempts behind. The open question must still belong to that review.
      if (
        !row ||
        row.attempt !== attempt ||
        !work?.reviewCard ||
        !(
          (row.state === "needs_you" && work.attempt === attempt) ||
          applications.hasFailedQuestionReview(id, attempt)
        ) ||
        applications.getSubmissionReceipt(id) ||
        applications.isPersonSend(id) ||
        applications.needsYou.accessForApplication(id).length ||
        applications.waitsOnFile(id) ||
        !isResumeApplyReady(row.jobId)
      )
        return false;
      const queued = applications.reprepareForReview(id, attempt);
      if (queued) wake();
      return queued;
    },
    async resolveUncertainByPerson(
      id: number,
      sent: boolean,
    ): Promise<boolean> {
      const row = applications.getApplication(id);
      if (!row || row.state === "submitted" || row.submittedAt !== null)
        return false;
      if (row.state !== "uncertain") {
        const receipt = applications.getSubmissionReceipt(id);
        const unsettled =
          receipt?.outcome === "outcome_uncertain"
            ? [receipt]
            : await listUnsettledApplicationSends(deps.authorityRepository, {
                jobId: String(row.jobId),
                applicationRecordId: applicationIdentity(id, row.attempt)
                  .applicationRecordId,
              });
        if (unsettled.length === 0) return false;
      }
      return reportSendByPerson(id, sent);
    },
    checkUncertainSend,
    /**
     * Stops one application. The caller says who stopped it, and the row
     * keeps that as its reason; without a cause the row records none.
     */
    async stopApplication(
      id: number,
      cause?: ApplicationStopCause,
    ): Promise<boolean> {
      const row = applications.getApplication(id);
      if (row?.receiptCheckPending) {
        uncertainCheckControllers.get(id)?.abort();
        const stoppedCheck = applications.finishReceiptCheck(
          id,
          row.attempt,
          "stopped",
        );
        scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt());
        return stoppedCheck;
      }
      if (
        !row ||
        !(cause ? applications.stopByCause(id, cause) : applications.stop(id))
      )
        return false;
      active.get(id)?.abort();
      const sent =
        row.attempt > 0
          ? await recordedSend(deps.authorityRepository, row).catch(
              (ledgerError: unknown) => (onError(ledgerError), null),
            )
          : null;
      if (
        sent &&
        (sent.outcome === "submitted" ||
          (row.state === "running" && sent.outcome === "outcome_uncertain"))
      ) {
        applications.followSendLedger(row.id, row.attempt, sent);
      }
      await closeAllPages(id, row.attempt);
      return true;
    },
    continueBindings(owners: readonly string[], source?: "companion"): void {
      for (const owner of owners) {
        const match = /^application_(\d+)_attempt_(\d+)$/u.exec(owner);
        if (!match) continue;
        const row = applications.getApplication(Number(match[1]));
        if (!row || row.attempt !== Number(match[2])) continue;
        if (source === "companion") {
          if (active.has(row.id)) pendingAccessReturns.add(owner);
          else continueAccess(row);
        } else if (row.state === "running") {
          applications.continuePreparation(row.id, row.attempt);
        }
      }
      wake();
    },
    open(id: number, taskId?: number): Promise<OpenApplicationResult> {
      const key = `${id}:${taskId ?? ""}`;
      const pending = opening.get(key);
      if (pending) return pending;
      const operation = open(id, taskId).finally(() => opening.delete(key));
      opening.set(key, operation);
      return operation;
    },
  };

  async function open(
    id: number,
    taskId?: number,
  ): Promise<OpenApplicationResult> {
    const row = applications.getApplication(id);
    if (!row) return { opened: false, retained: false };
    const unavailable = { opened: false, retained: false };
    const stillWaiting = () => {
      const latest = applications.getApplication(id);
      return latest?.state === row.state && latest.attempt === row.attempt;
    };
    let reopenedStep: OpenApplicationResult["reopenedStep"];
    let retainedAttempt = row.attempt;
    let key = applicationIdentity(id, retainedAttempt).resultId;
    // Prefer the exact live page, including a person-held earlier attempt.
    // Open never runs preparation, changes mode or authorizes a send.
    let retained = await browser
      .focusRetainedApplicationPage?.("target_site", key)
      .catch((error: unknown) => {
        onError(error);
        return false;
      });
    if (!retained && row.attempt > 1) {
      const earlierAttempt = await findLiveRetainedAttempt(
        row,
        applications.getWork(id),
        row.attempt - 1,
      );
      if (earlierAttempt !== null) {
        const earlierKey = applicationIdentity(id, earlierAttempt).resultId;
        retained = await browser
          .focusRetainedApplicationPage?.("target_site", earlierKey)
          .catch((error: unknown) => {
            onError(error);
            return false;
          });
        if (retained) {
          retainedAttempt = earlierAttempt;
          key = earlierKey;
        }
      }
    }
    const access =
      row.state === "needs_you" || row.state === "blocked"
        ? applications.needsYou.accessForApplication(id)
        : [];
    const questionOnly =
      row.state === "needs_you" &&
      access.length === 0 &&
      !applications.waitsOnFile(id) &&
      !applications.getSubmissionReceipt(id);
    const recoverable = row.state === "ready" || questionOnly;
    if (recoverable && !stillWaiting()) return unavailable;
    const companionOwner =
      applications.getWork(id)?.execution.companionBrowserId;
    // Built-in native snapshot restoration never applies to a form held by
    // the paired browser; after a restart those reopen in the paired browser.
    if (!retained && recoverable && !companionOwner) {
      const restored = await openSavedApplicationForm(
        browser,
        key,
        stillWaiting,
        questionOnly,
      );
      if (!restored || !stillWaiting()) return unavailable;
      retained = restored.retained;
      reopenedStep = restored.reopenedStep;
    }
    const requestedAccess = access.filter(
      (item) => taskId === undefined || item.id === taskId,
    );
    const task = requestedAccess.find((item) => !item.blockedUrl);
    if (retained) {
      if (["ready", "needs_you"].includes(row.state)) {
        const handoff = await browser.handApplicationPageToPerson?.(
          "target_site",
          key,
        );
        if (handoff && !handoff.ok)
          throw new Error(
            handoff.error || "Could not hand off the application page.",
          );
        const live = applications.getApplication(id);
        if (
          recoverable &&
          (live?.attempt !== row.attempt || live.state !== row.state)
        )
          return unavailable;
        if (
          live &&
          live.attempt === row.attempt &&
          ["ready", "needs_you"].includes(live.state)
        ) {
          if (task && !applications.getWork(id)?.execution.companionBrowserId)
            deps.presentAccessPage?.({ application: live, pageKey: key, task });
          waiting.set(id, retainedAttempt);
          watchClosely(id);
        }
      }
      return {
        opened: true,
        retained: true,
        ...(reopenedStep ? { reopenedStep } : {}),
      };
    }
    const job = jobs.getJob(row.jobId);
    const work = applications.getWork(id);
    const step = task ?? requestedAccess[0];
    const target = job ? applicationPageUrl(job) : "";
    const url = step
      ? accessEntryUrl(step, work, target, job?.url ?? "")
      : (sanitizeRecordedUrl(work?.reviewCard?.pageUrl) ??
        sanitizeRecordedUrl(target) ??
        sanitizeRecordedUrl(job?.url));
    if (!url) return { opened: false, retained: false };
    // A form the paired browser holds reopens there, with or without a site
    // step: Ready and question-only forms too, including after a restart.
    const companionBrowserId = work?.execution.companionBrowserId;
    const companionForm =
      !!companionBrowserId && ["ready", "needs_you"].includes(row.state);
    if ((task || companionForm) && !stillWaiting()) return unavailable;
    if ((task || companionForm) && browser.openApplicationHandoff) {
      const opened = await browser.openApplicationHandoff("target_site", key, {
        url,
        detail: task?.prompt ?? REOPENED_IN_PAIRED_BROWSER,
        ...(companionBrowserId ? { companionBrowserId } : {}),
      });
      if (!stillWaiting()) {
        if (opened)
          await browser.releaseApplicationPageBinding?.("target_site", key);
        return unavailable;
      }
      if (opened) {
        waiting.set(id, row.attempt);
        watchClosely(id);
        return { opened: true, retained: false };
      }
    }
    if (task && deps.presentAccessPage)
      deps.presentAccessPage({
        application: row,
        pageKey: key,
        task,
        reopenUrl: url,
      });
    else await browser.openSession("target_site", { targetUrl: url });
    return { opened: true, retained: false };
  }

  async function resolveResumeArtifactForCheck(
    row: ApplicationRow,
    profile: CandidateProfile,
  ): Promise<ApplicationResumeArtifact | null> {
    const existing =
      applications.getWork(row.id)?.resumeArtifact ??
      applications.getResumeArtifact(row.id);
    if (existing) return existing;
    const resume = resumes.get(row.jobId);
    const filePath = resume?.pdfPath ?? profile.baseResume.storagePath;
    if (!filePath) return null;
    let digest: string | null = resume?.pdfSha256?.toLowerCase() ?? null;
    if (!digest) {
      try {
        const bytes = await readFile(filePath);
        digest = createHash("sha256").update(bytes).digest("hex");
      } catch {
        digest = null;
      }
    }
    return ApplicationResumeArtifactSchema.parse({
      id: `resume_${row.jobId}_${digest ?? "check"}`,
      jobId: String(row.jobId),
      source: resume?.pdfPath ? "tailored_export" : "original_upload",
      sourceDocumentId: resume?.pdfPath ? null : profile.baseResume.id,
      exportArtifactId: null,
      fileName: resume?.pdfPath
        ? basename(filePath)
        : originalResumeFileName(profile.baseResume),
      filePath,
      ...(digest ? { sha256: digest } : {}),
      approvedAt: resume?.approvedAt ?? null,
      level: resume?.level ?? "original",
    });
  }

  /** Manual checks and the scheduled/reconnect worker share one investigation per row. */
  function checkUncertainSend(id: number): Promise<CheckUncertainSendResult> {
    return startUncertainSendCheck(id, { automatic: false });
  }

  function startUncertainSendCheck(
    id: number,
    options: { automatic: boolean },
  ): Promise<CheckUncertainSendResult> {
    const existing = checkingUncertain.get(id);
    if (existing) return existing;
    const row = applications.getApplication(id);
    const controller = new AbortController();
    uncertainCheckControllers.set(id, controller);
    if (row) {
      checkingUncertainSiteKeys.set(
        id,
        expectedApplicationSiteTarget(row, jobs.getJob(row.jobId), applications)
          .siteKey,
      );
    }
    let checked = false;
    let rescheduledCheckAt: number | null = null;
    const persistFollowUp = () => {
      if (
        !row ||
        rescheduledCheckAt === null ||
        controller.signal.aborted ||
        stopped
      )
        return false;
      const current = applications.getApplication(id);
      if (current?.attempt !== row.attempt || current.state !== "uncertain")
        return false;
      // A check that came due while the model was finishing is still owed.
      // The worker will pick it up once this investigation releases the row.
      if (
        current.receiptCheckAt !== new Date(rescheduledCheckAt).toISOString()
      ) {
        applications.scheduleReceiptCheck(id, row.attempt, {
          checkAt: rescheduledCheckAt,
          reschedule: true,
        });
      }
      return true;
    };
    const operation = runCheckUncertainSend(id, controller.signal, {
      automatic: options.automatic,
      onScheduleReceiptCheck: (checkAt = rescheduledCheckAt) => {
        if (!row || controller.signal.aborted || stopped) return;
        if (checkAt === null && rescheduledCheckAt !== null)
          applications.finishReceiptCheck(id, row.attempt);
        rescheduledCheckAt = checkAt;
        // Persist before acknowledging the tool. A later receipt revision
        // can clear the pending row, so restore it on each uncertain report.
        persistFollowUp();
      },
    })
      .then((result) => {
        checked = result.checked;
        return result;
      })
      .catch((error: unknown): CheckUncertainSendResult => {
        if (!options.automatic || !controller.signal.aborted) throw error;
        // Shutdown, Stop and a second outage all cancel the read on purpose.
        return {
          checked: false,
          state: row?.state ?? null,
          outcome: null,
          summary: null,
        };
      })
      .finally(() => {
        try {
          if (
            !persistFollowUp() &&
            (row?.receiptCheckPending || row?.receiptCheckInterruption) &&
            !controller.signal.aborted &&
            !stopped
          ) {
            if (checked) applications.finishReceiptCheck(id, row.attempt);
            else if (
              row.receiptCheckPending &&
              !offline() &&
              access().status() !== "blocked"
            )
              applications.finishReceiptCheck(id, row.attempt, "failed");
          }
        } finally {
          uncertainCheckControllers.delete(id);
          checkingUncertainSiteKeys.delete(id);
          checkingUncertain.delete(id);
          notifyActivityChange();
          wake();
        }
      });
    checkingUncertain.set(id, operation);
    if (options.automatic || row?.receiptCheckPending)
      createActivityStore(jobs).trackReceiptCheck(id, operation);
    notifyActivityChange();
    return operation;
  }

  /**
   * Verification-only AI pass for an uncertain send (ADR 0079).
   * Inspects the retained page / employer portal and signed-in mailbox (e.g.
   * Gmail in a second tab) and settles the send ledger + row without ever
   * re-submitting the application.
   */
  async function runCheckUncertainSend(
    id: number,
    signal: AbortSignal,
    options: {
      automatic: boolean;
      onScheduleReceiptCheck: (checkAt?: number | null) => void;
    },
  ): Promise<CheckUncertainSendResult> {
    const row = applications.getApplication(id);
    if (!row || row.state === "submitted" || row.submittedAt !== null) {
      return {
        checked: false,
        state: row?.state ?? null,
        outcome: row
          ? (applications.getSubmissionReceipt(id)?.outcome ?? null)
          : null,
        summary: null,
      };
    }
    const identity = applicationIdentity(row.id, row.attempt);
    const previousReceipt = applications.getSubmissionReceipt(row.id);
    const readSendHistory = async () =>
      currentSendOutcomes(
        deps.authorityRepository,
        await deps.authorityRepository.listSubmissionOutcomeRecords({
          jobId: String(row.jobId),
        }),
      );
    const before = partitionEffectiveApplicationSends(
      await readSendHistory(),
      identity.applicationRecordId,
    );
    const earlierSend = [...before.unsettledNonWaiting];
    if (
      previousReceipt?.outcome === "outcome_uncertain" &&
      !isWaitingSendOutcome(previousReceipt) &&
      !before.all.some(
        (send) => send.idempotencyKey === previousReceipt.idempotencyKey,
      )
    ) {
      earlierSend.unshift(previousReceipt);
    }
    if (
      earlierSend.length === 0 &&
      (row.state !== "uncertain" || previousReceipt || before.all.length)
    ) {
      return {
        checked: false,
        state: row.state,
        outcome: previousReceipt?.outcome ?? null,
        summary: null,
      };
    }
    const job = jobs.getJob(row.jobId);
    if (!job) {
      return {
        checked: false,
        state: row.state,
        outcome: previousReceipt?.outcome ?? null,
        summary: null,
      };
    }
    if (!browserReady && deps.waitForBrowserReady) {
      await deps.waitForBrowserReady();
      browserReady = true;
    }
    const {
      profile,
      settings,
      searchPreferences,
      sourceInstructionArtifacts = [],
    } = await deps.readInputs();
    const artifact = await resolveResumeArtifactForCheck(row, profile);
    if (!artifact) {
      return {
        checked: false,
        state: row.state,
        outcome: previousReceipt?.outcome ?? null,
        summary:
          "No resume file is available to open the verification session.",
      };
    }
    const work = applications.getWork(row.id);
    const target = applicationPageUrl(job);
    const origin = new URL(target).origin;
    const allowedOrigins = new Set([origin, new URL(job.url).origin]);
    const addAllowedOrigin = (rawUrl: string | null | undefined) => {
      if (!rawUrl) return;
      const parsed = URL.parse(rawUrl);
      if (
        parsed &&
        (parsed.protocol === "http:" || parsed.protocol === "https:")
      ) {
        allowedOrigins.add(parsed.origin);
      }
    };
    addAllowedOrigin(work?.reviewCard?.pageUrl);
    for (const send of earlierSend) {
      for (const entry of send.evidence) {
        addAllowedOrigin(entry.destination.origin);
      }
    }
    let retainedAttempt: number | null = (await browser
      .hasApplicationPageBinding?.("target_site", identity.resultId)
      .catch(() => false))
      ? row.attempt
      : null;
    if (retainedAttempt === null && row.attempt > 1) {
      retainedAttempt = await findLiveRetainedAttempt(
        row,
        work,
        row.attempt - 1,
      );
    }
    const retainedKey =
      retainedAttempt !== null
        ? applicationIdentity(row.id, retainedAttempt).resultId
        : identity.resultId;
    let usedRetainedPage = retainedAttempt !== null;
    let retainedUrl: string | undefined;
    if (usedRetainedPage && browser.readApplicationPageBinding) {
      try {
        retainedUrl =
          (await browser.readApplicationPageBinding("target_site", retainedKey))
            ?.url ?? undefined;
      } catch {
        // A native tab held or parked by the person (or detached/closed right
        // before the check) cannot be bound as an automation continuation page.
        // Fall back to a fresh read-only check tab so the employer portal and
        // signed-in mailbox can still be verified without touching the user's tab.
        usedRetainedPage = false;
      }
    }
    const currentProgress = applications.getAttemptProgress(
      row.id,
      row.attempt,
    );
    const allAttemptProgress = [
      ...applications.earlierAttemptProgress(row.id, row.attempt),
      ...(currentProgress ? [currentProgress] : []),
    ];
    const snapshotFor = (send: SubmissionOutcomeRecord) =>
      allAttemptProgress
        .findLast(({ sends }) =>
          sends?.some(({ sendCallId }) => sendCallId === send.idempotencyKey),
        )
        ?.sends?.find(({ sendCallId }) => sendCallId === send.idempotencyKey);
    const uncertainSendObservations = earlierSend.flatMap((send) => {
      const snapshot = snapshotFor(send);
      if (!snapshot) return [];
      addAllowedOrigin(snapshot.observation.pageUrl);
      const { review: snapshotReview, afterPress, ...rest } = snapshot;
      return [
        {
          ...rest,
          ...(afterPress
            ? { afterPress: compactAfterPressObservations(afterPress) }
            : {}),
          filledValues: snapshotReview.answers.map(({ question, answer }) => ({
            field: question,
            value: answer,
          })),
        },
      ];
    });
    const sourceSite = sourceFor(job);
    const accountSite = accountSiteFor(job, sourceSite);
    const instructions = [
      ...instructionsFor(sourceSite, sourceInstructionArtifacts),
      UNCERTAIN_SEND_CHECK_INSTRUCTION,
    ];
    if (earlierSend.length > 0) {
      // Earlier records of the same call (a confirmation the person reopened
      // for checking) are facts the check needs: what was observed then, and
      // why it is open again.
      const sendRecords = (
        await deps.authorityRepository.listSubmissionOutcomeRecords({
          jobId: String(row.jobId),
        })
      ).flatMap((record) => {
        const parsed = SubmissionOutcomeRecordSchema.safeParse(record);
        return parsed.success ? [parsed.data] : [];
      });
      for (const send of earlierSend) {
        const matchingRecords = sendRecords.filter(
          (record) => record.idempotencyKey === send.idempotencyKey,
        );
        const automaticCheckCount = matchingRecords.filter((record) =>
          record.evidence.some(
            (entry) => entry.receiptCheck?.automatic === true,
          ),
        ).length;
        const formatRecordNote = (record: SubmissionOutcomeRecord) => {
          const check = record.evidence.find(
            (entry) => entry.receiptCheck,
          )?.receiptCheck;
          const prefix = check
            ? `${check.automatic ? "automatic" : "manual"} check (${check.investigations.map((inv) => `${inv.channel}=${inv.result}`).join(", ") || "no sources"}) `
            : "";
          return `${prefix}${record.outcome} at ${record.verifiedAt ?? record.attemptedAt}: ${record.evidence.map((entry) => entry.summary).join(" ") || "no evidence text"}`;
        };
        const earlierRecords = matchingRecords
          .filter((record) => record.id !== send.id)
          .map(formatRecordNote);
        const currentCheck = send.evidence.find(
          (entry) => entry.receiptCheck,
        )?.receiptCheck;
        const currentCheckTag = currentCheck
          ? `${currentCheck.automatic ? "automatic" : "manual"} check (${currentCheck.investigations.map((inv) => `${inv.channel}=${inv.result}`).join(", ") || "no sources"}): `
          : "";
        const currentObservation = send.evidence
          .map((entry) => entry.summary)
          .filter(Boolean)
          .join(" ");
        const reopened =
          send.browserAction?.reason === REOPENED_FOR_CHECK_REASON
            ? ` ${currentObservation}`
            : currentObservation
              ? ` Latest recorded note (${currentCheckTag.trim() || "send"}): ${currentObservation}`
              : "";
        const priorAutoSummary =
          automaticCheckCount > 0
            ? ` Prior automatic receipt checks already run for this send: ${automaticCheckCount}.`
            : "";
        const evidenceRedirectUrl = send.evidence
          .map(
            (entry) =>
              `${entry.destination.origin}${entry.destination.safePath}`,
          )
          .find((candidate) => {
            const parsed = URL.parse(candidate);
            return (
              parsed &&
              parsed.origin !== origin &&
              allowedOrigins.has(parsed.origin)
            );
          });
        const candidateFormUrls = [
          snapshotFor(send)?.observation.pageUrl,
          work?.reviewCard?.pageUrl,
          evidenceRedirectUrl,
        ];
        const recordedFormUrl =
          candidateFormUrls
            .map((url) => url && sanitizeRecordedUrl(url))
            .find((candidate) => {
              const parsed = candidate ? URL.parse(candidate) : null;
              return (
                parsed &&
                parsed.origin !== origin &&
                allowedOrigins.has(parsed.origin)
              );
            }) ?? null;
        const redirectedNote = recordedFormUrl
          ? ` The application form ran on ${recordedFormUrl}.`
          : "";
        instructions.push(
          `Send ledger: a send to this posting at ${send.attemptedAt} is ${send.outcome} (sendCallId=${send.idempotencyKey}). This is recorded history, not permission to replay it.${reopened}${redirectedNote}${priorAutoSummary}${earlierRecords.length ? ` Earlier records of this call: ${earlierRecords.join(" | ")}` : ""} Inspect the employer site and, if needed, the signed-in mailbox for confirmation of this posting. Record each source with record_send_investigation and call record_send_outcome with sendCallId=${send.idempotencyKey}.`,
        );
      }
    } else {
      instructions.push(
        `Send ledger: an earlier send attempt for this posting (sendCallId=check_${identity.resultId}) was interrupted before a receipt was recorded. Inspect the employer site and, if needed, the signed-in mailbox for confirmation of this posting. Record each source with record_send_investigation and call record_send_outcome.`,
      );
    }
    const behavior = AiBehaviorPreferenceSchema.parse(
      settings.aiBehavior ?? {},
    ).applying;
    const checkKey = `${identity.resultId}_check_${randomUUID()}`;
    const buildFacts = (
      useRetained: boolean,
    ): Omit<ExecuteApplicationFlowInput, "prepareApplicationForm"> => ({
      instructions,
      job: {
        ...toResumeJob(job),
        applicationUrl: isWebPageUrl(job.applyUrl) ? job.applyUrl : null,
      },
      listingDiscovery: listingDiscovery(job),
      profile,
      settings: {
        ...settings,
        applicationAutomationMode: "confirm_before_submit",
      },
      resumeArtifact: artifact,
      applicationAttachments: [],
      mode: "prepare_only",
      applyAutomationMode: "confirm_before_submit",
      submitAuthorized: false,
      applicationPageBindingKey: useRetained ? retainedKey : checkKey,
      restorableByRefill: !useRetained,
      ...(useRetained ? { canReclaimWaitingPage: () => false } : {}),
      idempotencyKey: checkKey,
      // An explicit starting URL tells the runtime to resume the bound page.
      ...(useRetained
        ? { startingUrl: retainedUrl ?? work?.reviewCard?.pageUrl ?? target }
        : {}),
      accountCreationAuthorized: false,
      readIntendedAccountEmail: async () =>
        intendedAccountEmail((await deps.readInputs()).profile),
      readBrowserPermissions: async () =>
        browserAgentPermissionsOf((await deps.readInputs()).settings),
      applyAllowedOrigins: [...allowedOrigins],
      representMe: behavior.representMe,
      preApprovedAttestationKinds: behavior.preApprovedDeclarations,
      salaryDisclosure: settings.salaryDisclosure ?? "pause_for_user",
      authorizeReviewedApplicationOrigin: (nextOrigin) => {
        allowedOrigins.add(nextOrigin);
        applications.recordOrigin(row.id, nextOrigin);
        return Promise.resolve(true);
      },
    });
    const checkedReceipts = new Map<string, SubmissionOutcomeRecord>();
    // The desktop may settle the ledger directly while a check is still
    // running. Continue from the revisions we read or wrote ourselves, never
    // rebase a late tool call on another actor's delivery report.
    const expectedOutcomeIds = new Set(before.all.map((entry) => entry.id));
    if (previousReceipt) expectedOutcomeIds.add(previousReceipt.id);
    const superseded = (): CheckUncertainSendResult | null => {
      const current = applications.getApplication(id);
      const receipt = current && applications.getSubmissionReceipt(id);
      if (
        current?.attempt === row.attempt &&
        current.state !== "queued" &&
        (receipt?.id === previousReceipt?.id ||
          (receipt &&
            checkedReceipts.get(receipt.idempotencyKey)?.id === receipt.id))
      )
        return null;
      return {
        checked: false,
        state: current?.state ?? null,
        outcome: receipt?.outcome ?? null,
        summary: null,
      };
    };
    let investigations: NonNullable<
      ApplicationAttemptProgress["investigations"]
    > = [];
    let checkedReceipt: SubmissionOutcomeRecord | null = null;
    let checkedSummary: string | null = null;
    const retainCheckedReceipt = (receipt: SubmissionOutcomeRecord) => {
      expectedOutcomeIds.add(receipt.id);
      checkedReceipts.set(receipt.idempotencyKey, receipt);
      checkedReceipt = selectPreferredSendOutcome([
        ...checkedReceipts.values(),
      ]);
    };
    signal.throwIfAborted();
    const usageRecorder = createModelUsageRecorder();
    const isDetachedPreparedPageError = (error: unknown) =>
      error instanceof Error &&
      /exact prepared application page is no longer open|prepared application page was closed/iu.test(
        error.message,
      );
    const runCheckFlow = (useRetained: boolean) => {
      const flowFacts = buildFacts(useRetained);
      return withModelUsageContext(
        {
          applicationId: id,
          jobId: job.id,
          siteId: parseUsageSiteId(job.sightings[0]?.sourceId),
        },
        () =>
          withTraceScope({ runId: `${identity.resultId}_check` }, () =>
            usageRecorder.run(() =>
              browser.executeApplicationFlow(
                "target_site",
                {
                  ...flowFacts,
                  activityLabel: "Checking for an application receipt",
                  onApplicationSiteKeyChange: (nextSiteKey) => {
                    updateUncertainCheckSiteKey(id, nextSiteKey);
                  },
                  prepareApplicationForm: createApplyFormPreparer({
                    siteProfile: siteProfileFor(
                      accountSite,
                      flowFacts.resumeArtifact,
                      profile,
                      signal,
                    ),
                    readApplicationHistory: createApplyHistoryReader(
                      applications,
                      job.company,
                      { includeOpenQuestions: false },
                    ),
                    relatedPostings: job.relatedPostings,
                    executionInput: flowFacts,
                    applicationRecordId: identity.applicationRecordId,
                    searchPreferences,
                    aiClient: deps.aiClient,
                    envelope: null,
                    siteLabel: job.company,
                    uncertainSendObservations,
                    priorUncertainSendIds: earlierSend
                      .filter((send) => !isWaitingSendOutcome(send))
                      .map((send) => send.idempotencyKey),
                    receiptOnly: true,
                    // Only structured results and public employer addresses go on a receipt.
                    // Preserve the attempted form's original answers and uploads.
                    saveAttemptProgress: (progress) => {
                      if (progress.investigations) {
                        investigations = progress.investigations.filter(
                          (entry) => entry.channel !== "auxiliary_tab",
                        );
                      }
                    },
                    // Verification-only: never replay or execute a submission press.
                    submitApplication: () =>
                      Promise.resolve({
                        outcome: null,
                        content:
                          "Verification-only check: do not re-submit this application. Inspect the employer site and the person's signed-in mailbox for confirmation of the earlier send, then call record_send_investigation and record_send_outcome for the uncertain sendCallId.",
                      }),
                    recordSendOutcome: async (decision) => {
                      signal.throwIfAborted();
                      if (decision.outcome === "waiting") {
                        return {
                          recorded: false,
                          content:
                            "Verification-only check cannot arm or continue a waiting verification step. Record confirmed, failed, or uncertain based on employer site and mailbox evidence.",
                        };
                      }
                      const repository = deps.authorityRepository;
                      const reportedKey = `model_report_${identity.applicationRecordId}_${decision.sendCallId}`;
                      let ledger =
                        (await repository.getSubmissionIdempotencyRecord(
                          decision.sendCallId,
                        )) ??
                        (await repository.getSubmissionIdempotencyRecord(
                          reportedKey,
                        ));
                      if (!ledger) {
                        const partitioned = partitionEffectiveApplicationSends(
                          await readSendHistory(),
                          identity.applicationRecordId,
                        );
                        const unsettled = partitioned.unsettled;
                        if (unsettled.length > 1) {
                          return {
                            recorded: false,
                            content: `Multiple unsettled send calls exist for this application (${unsettled.map((s) => `sendCallId=${s.idempotencyKey}`).join(", ")}). Call record_send_outcome with the exact sendCallId from the send ledger.`,
                          };
                        }
                        if (
                          unsettled.length === 1 &&
                          (decision.inferSendCallId || earlierSend.length === 1)
                        ) {
                          ledger =
                            await repository.getSubmissionIdempotencyRecord(
                              unsettled[0]!.idempotencyKey,
                            );
                        } else if (
                          decision.outcome === "confirmed" &&
                          partitioned.submitted.length > 0 &&
                          (decision.inferSendCallId || earlierSend.length === 1)
                        ) {
                          ledger =
                            await repository.getSubmissionIdempotencyRecord(
                              partitioned.submitted[0]!.idempotencyKey,
                            );
                        }
                      }
                      const previous = ledger?.outcomeId
                        ? await repository.getSubmissionOutcomeRecord(
                            ledger.outcomeId,
                          )
                        : null;
                      signal.throwIfAborted();
                      if (
                        superseded() ||
                        (previous && !expectedOutcomeIds.has(previous.id))
                      ) {
                        return {
                          recorded: false,
                          content:
                            "The application changed during this check. Leave the newer record in place and finish the check.",
                        };
                      }
                      const outcome =
                        decision.outcome === "confirmed"
                          ? "submitted"
                          : decision.outcome === "failed"
                            ? "not_submitted"
                            : "outcome_uncertain";
                      const sanitizedEvidence = sanitizeDurableMailboxEvidence(
                        decision.evidence,
                      );
                      const at = new Date().toISOString();
                      const baseReceipt =
                        previousReceipt?.outcome === "outcome_uncertain"
                          ? previousReceipt
                          : null;
                      const priorReceipt = previous ?? baseReceipt;
                      const priorEvidenceUrls = (priorReceipt?.evidence ?? [])
                        .map((entry) =>
                          entry.destination
                            ? `${entry.destination.origin}${entry.destination.safePath}`
                            : null,
                        )
                        .filter((url): url is string => Boolean(url));
                      const destination = priorReceipt
                        ? resolveSafeSendDestinationUrl(
                            snapshotFor(priorReceipt)?.observation.pageUrl,
                            priorEvidenceUrls[0] ?? target,
                            [...priorEvidenceUrls.slice(1), target, job.url],
                          )
                        : resolveSafeSendDestinationUrl(
                            decision.pageUrl,
                            target,
                            [job.applyUrl, job.url],
                          );
                      const destinationRecord = {
                        origin: destination.origin,
                        safePath: destination.pathname,
                      };
                      const evidenceEntry = {
                        id: `model_${randomUUID()}`,
                        kind: "employer_site_state" as const,
                        observedAt: at,
                        destination: destinationRecord,
                        receiptCheck: {
                          automatic: options.automatic,
                          investigations,
                        },
                        artifactRefId: null,
                        summary: sanitizedEvidence,
                      };
                      const noteReschedule = () => {
                        if (
                          decision.outcome === "uncertain" &&
                          decision.receiptCheck
                        ) {
                          const nextAt = Date.parse(
                            decision.receiptCheck.checkAt,
                          );
                          if (Number.isFinite(nextAt) && nextAt > Date.now()) {
                            options.onScheduleReceiptCheck(nextAt);
                            return ` Scheduled another automatic verification-only receipt check for ${new Date(nextAt).toISOString()} (local ${formatLocalClockWithOffset(new Date(nextAt))}).`;
                          }
                        } else if (
                          decision.outcome === "confirmed" ||
                          decision.outcome === "failed"
                        ) {
                          options.onScheduleReceiptCheck(null);
                          return "";
                        }
                        options.onScheduleReceiptCheck();
                        return "";
                      };
                      if (ledger && previous) {
                        if (
                          previous.applicationRecordId !==
                            identity.applicationRecordId ||
                          previous.jobId !== String(row.jobId)
                        ) {
                          return {
                            recorded: false,
                            content:
                              "No send with that call ID belongs to this application. Read the send ledger facts.",
                          };
                        }
                        // The final report can repeat the receipt tool's
                        // finding. Coalesce only a repeat from this check.
                        // A later investigation still gets its own record.
                        const prior = previous.evidence[0];
                        const sameFinding =
                          checkedReceipts.get(previous.idempotencyKey)?.id ===
                            previous.id &&
                          previous.outcome === outcome &&
                          prior?.summary === sanitizedEvidence &&
                          isDeepStrictEqual(
                            prior.destination,
                            destinationRecord,
                          ) &&
                          isDeepStrictEqual(
                            prior.receiptCheck,
                            evidenceEntry.receiptCheck,
                          );
                        if (
                          (previous.outcome === "submitted" &&
                            outcome === "submitted") ||
                          sameFinding
                        ) {
                          retainCheckedReceipt(previous);
                          checkedSummary =
                            checkedSummary ??
                            previous.evidence[0]?.summary ??
                            sanitizedEvidence;
                          return {
                            recorded: true,
                            sendCallId: previous.idempotencyKey,
                            content: `sendCallId=${previous.idempotencyKey} already has this ${decision.outcome} outcome recorded; nothing new was written. This call ID remains consumed and will never be replayed.${noteReschedule()}`,
                          };
                        }
                        const baseOutcomeId = previous.id.replace(
                          /(?:_model_[0-9a-f-]+)+$/iu,
                          "",
                        );
                        const receipt = SubmissionOutcomeRecordSchema.parse({
                          ...previous,
                          id: `${baseOutcomeId || previous.id}_model_${randomUUID()}`,
                          outcome,
                          verifiedAt:
                            outcome === "outcome_uncertain" ? null : at,
                          evidence: [evidenceEntry],
                          retry: {
                            eligible: false,
                            blockReason:
                              outcome === "submitted"
                                ? "submission_confirmed"
                                : outcome === "not_submitted"
                                  ? "policy_decision"
                                  : "outcome_uncertain",
                          },
                          browserAction: {
                            ...previous.browserAction,
                            reason: "model_observed_outcome",
                          },
                        });
                        const recorded =
                          await repository.resolveSubmissionOutcome({
                            expectedOutcomeId: previous.id,
                            expectedIdempotencyRevision: ledger.revision,
                            revisedAt: at,
                            outcome: receipt,
                          });
                        if (
                          recorded.status !== "recorded" &&
                          recorded.status !== "duplicate"
                        ) {
                          return {
                            recorded: false,
                            content: `The ledger update returned ${recorded.status}; read its current state before deciding again.`,
                          };
                        }
                        retainCheckedReceipt(receipt);
                        checkedSummary = sanitizedEvidence;
                        if (recorded.status === "recorded")
                          traceVerificationOutcome(receipt, previous);
                        if (
                          outcome === "submitted" ||
                          outcome === "not_submitted"
                        ) {
                          const siblings =
                            await settleAllUnsettledApplicationSends({
                              repository,
                              jobId: String(row.jobId),
                              applicationRecordId: identity.applicationRecordId,
                              resolution: outcome,
                              evidenceKind: "employer_site_state",
                              summary: sanitizedEvidence,
                              destination: destinationRecord,
                              excludeSendCallIds: new Set([
                                receipt.idempotencyKey,
                              ]),
                              expectedOutcomeIds,
                              browserActionReason: "model_observed_outcome",
                              now: at,
                              onRecorded: traceVerificationOutcome,
                            });
                          for (const sibling of siblings.outcomes) {
                            retainCheckedReceipt(sibling);
                          }
                        }
                        const scheduledNote = noteReschedule();
                        return {
                          recorded: true,
                          sendCallId: receipt.idempotencyKey,
                          content: `Recorded ${decision.outcome} for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. No send was replayed.${scheduledNote}`,
                        };
                      }
                      const fallbackKey =
                        baseReceipt?.idempotencyKey ??
                        `model_check_${identity.resultId}`;
                      const receipt = SubmissionOutcomeRecordSchema.parse({
                        id: baseReceipt
                          ? `${baseReceipt.id.replace(/(?:_model_[0-9a-f-]+)+$/iu, "")}_model_${randomUUID()}`
                          : `${fallbackKey}_model_${randomUUID()}`,
                        preflightId: baseReceipt?.preflightId ?? fallbackKey,
                        idempotencyKey: fallbackKey,
                        authorityEnvelopeId:
                          baseReceipt?.authorityEnvelopeId ?? fallbackKey,
                        authorityRevision: baseReceipt?.authorityRevision ?? 1,
                        ...identity,
                        jobId: String(row.jobId),
                        outcome,
                        attemptedAt: baseReceipt?.attemptedAt ?? at,
                        verifiedAt: outcome === "outcome_uncertain" ? null : at,
                        evidence: [evidenceEntry],
                        retry: {
                          eligible: false,
                          blockReason:
                            outcome === "submitted"
                              ? "submission_confirmed"
                              : outcome === "not_submitted"
                                ? "policy_decision"
                                : "outcome_uncertain",
                        },
                        browserAction: {
                          ...(baseReceipt?.browserAction ?? {}),
                          reason: "model_observed_outcome",
                        },
                      });
                      retainCheckedReceipt(receipt);
                      // A row-only legacy send has no ledger revision to
                      // project if the check is interrupted after this tool.
                      const current = applications.getApplication(row.id);
                      if (
                        outcome === "submitted" &&
                        (current?.state === "needs_you" ||
                          current?.state === "blocked")
                      ) {
                        applications.recordSubmission(
                          row.id,
                          row.attempt,
                          receipt,
                        );
                      }
                      checkedSummary = sanitizedEvidence;
                      if (
                        outcome === "submitted" ||
                        outcome === "not_submitted"
                      ) {
                        const remaining =
                          await settleAllUnsettledApplicationSends({
                            repository,
                            jobId: String(row.jobId),
                            applicationRecordId: identity.applicationRecordId,
                            resolution: outcome,
                            evidenceKind: "employer_site_state",
                            summary: sanitizedEvidence,
                            destination: destinationRecord,
                            expectedOutcomeIds,
                            browserActionReason: "model_observed_outcome",
                            now: at,
                            onRecorded: traceVerificationOutcome,
                          });
                        for (const settledEntry of remaining.outcomes) {
                          retainCheckedReceipt(settledEntry);
                        }
                      }
                      const scheduledNote = noteReschedule();
                      return {
                        recorded: true,
                        sendCallId: receipt.idempotencyKey,
                        content: `Recorded ${decision.outcome} for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. No send was replayed.${scheduledNote}`,
                      };
                    },
                  }),
                },
                { signal },
              ),
            ),
          ),
      );
    };
    try {
      let result: ApplyExecutionResult;
      try {
        result = await runCheckFlow(usedRetainedPage);
      } catch (error) {
        if (
          usedRetainedPage &&
          isDetachedPreparedPageError(error) &&
          !signal.aborted &&
          !checkedReceipt &&
          !superseded()
        ) {
          usedRetainedPage = false;
          result = await runCheckFlow(false);
        } else {
          throw error;
        }
      }
      signal.throwIfAborted();
      const recordedSummary = checkedSummary as string | null;
      const summary =
        recordedSummary?.trim() ||
        result.detail?.trim() ||
        result.summary?.trim() ||
        null;
      const effectiveAfterCheck = partitionEffectiveApplicationSends(
        await readSendHistory(),
        identity.applicationRecordId,
      );
      signal.throwIfAborted();
      const newer = superseded();
      if (newer) return newer;
      const checked = checkedReceipt as SubmissionOutcomeRecord | null;
      const receiptToRecord =
        effectiveAfterCheck.submitted[0] ??
        effectiveAfterCheck.unsettledNonWaiting[0] ??
        effectiveAfterCheck.all.find(
          (send) => send.idempotencyKey === checked?.idempotencyKey,
        ) ??
        checked;
      // A check with no recorded decision may still report the remaining
      // uncertainty, but leaves the existing handoff and receipt untouched.
      if (
        receiptToRecord &&
        (checked || receiptToRecord.outcome === "submitted")
      ) {
        jobs.transaction(() => {
          const latest = applications.getApplication(id);
          if (
            !latest ||
            latest.attempt !== row.attempt ||
            latest.state === "submitted" ||
            latest.submittedAt !== null
          )
            return;
          if (
            applications.recordStoppedCheck(id, latest.attempt, receiptToRecord)
          )
            return;
          if (
            applications.beginSubmission(id, latest.attempt, {
              newSendDecision: true,
              settleUnsettled: true,
            })
          ) {
            applications.recordSubmission(
              id,
              latest.attempt,
              receiptToRecord,
              summary,
            );
          }
        });
      }
      const finalRow = applications.getApplication(id);
      const settled =
        receiptToRecord?.outcome === "submitted" ||
        receiptToRecord?.outcome === "not_submitted";
      if (settled && usedRetainedPage && retainedAttempt !== null) {
        await closePage(id, retainedAttempt).catch(onError);
      }
      return {
        // A browser failure before the model recorded an outcome is an
        // interrupted investigation. It says nothing about delivery.
        checked: !!checked || settled || result.state !== "failed",
        state: finalRow?.state ?? null,
        outcome:
          receiptToRecord?.outcome ??
          (finalRow
            ? (applications.getSubmissionReceipt(id)?.outcome ?? null)
            : null),
        summary,
      };
    } finally {
      if (!usedRetainedPage) {
        await browser
          .releaseApplicationPageBinding?.("target_site", checkKey)
          .catch(onError);
      }
    }
  }
}

export type ApplicationService = ReturnType<typeof createApplicationService>;
