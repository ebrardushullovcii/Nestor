import {
  AI_ACCESS_MESSAGES,
  createDeterministicJobFinderAiClient,
} from "@nestor/ai-providers";
import type * as AiProviders from "@nestor/ai-providers";
import { inferQuestionKind, type ApplyBlocker } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  AiBehaviorPreferenceSchema,
  APPLICATION_STOP_REASONS,
  ApplicationAuthorityEnvelopeSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  CandidateProfileSchema,
  DiscoveryRunResultSchema,
  eligibilityConflictConfirmKey,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  ResumeDraftSectionSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  SourceInstructionArtifactSchema,
  SubmissionOutcomeRecordSchema,
  UPLOAD_ATTACHED_ANSWER,
  type ApplicationAttemptProgress,
  type ApplicationReviewAnswer,
  type CandidateApplicationHistory,
  type ApplyExecutionResult,
  type ResumeLevel,
  type FoundJob,
  type RawApplyPage,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createDailyRunStore,
  createJobSitesStore,
  createActivityStore,
  createPreferencesStore,
  createProfileStore,
  createReplyScheduleStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import {
  rememberPrivateMailboxText,
  traceApplyLifecycle,
  traceEvent,
  withVerificationPrivacy,
} from "@nestor/core/run-trace";
import type * as RunTrace from "@nestor/core/run-trace";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ApplicationPreparation from "../internal/agent-application-preparation";
import { createSeed } from "../test-fixtures";
import { currentSendOutcomes } from "../internal/current-send-outcomes";
import { settleAllUnsettledApplicationSends } from "./uncertain-send-settlement";
import { seedResumeDraft } from "../internal/resume-workspace-structure";
import { RESUME_WRITER_VERSION } from "../resumes/write-resume";
import {
  applicationIdentity,
  createApplicationService,
  jobFitFactsInstruction,
  LATE_RECEIPT_CHECK_DELAY_MS,
  PERSON_SEND_INSTRUCTION,
  readPriorSiteSendOutcomes,
  UNCERTAIN_SEND_CHECK_INSTRUCTION,
  type ApplicationServiceDeps,
} from "./application-service";
import { describeFormQuestion, describeLegacyFormQuestion } from "./questions";
import { reopenConfirmedSend } from "./reopen-confirmed-send";

const preparation = vi.hoisted(() => ({
  answers: [] as ApplicationReviewAnswer[],
  blocker: null as ApplyBlocker | null,
  blockersByListing: new Map<string, ApplyBlocker>(),
  /** The run filled the form but could not confirm its send was ready. */
  notReadyToSend: false,
  technicalFailure: false,
  uploadsConfirmed: [] as boolean[],
  /** The files each run was told an earlier attempt attached on its page. */
  earlierFiles: [] as NonNullable<
    ApplicationPreparation.AgentApplicationPreparationInput["earlierAttachments"]
  >[],
  /** Persisted cross-attempt upload receipts handed to each run independently of keptPage. */
  priorUploadReceipts: [] as NonNullable<
    ApplicationPreparation.AgentApplicationPreparationInput["priorUploadReceipts"]
  >[],
  recordAttachmentIdentity: false,
  /** The refused picker choices each run was handed. */
  pickerTries: [] as string[][],
  /** What each run was given to bring a closed form back. */
  replays: [] as unknown[],
  activities: [] as unknown[],
  previousProgress:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["earlierAttemptProgress"],
  uncertainSendObservations:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["uncertainSendObservations"],
  reportedNonDeliveries:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["reportedNonDeliveries"],
  priorWaitingSend:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["priorWaitingSend"],
  saveProgress:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["saveAttemptProgress"],
  saveSendObservation:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["saveSendObservation"],
  employerPageLocation: undefined as
    | { pageUrl: string; quote: string; location?: string }
    | undefined,
  eligibilityConflictConfirmation: undefined as
    | {
        kind: "work_authorization" | "residence" | "language" | "other";
        requirement: string;
        applicantFact: string;
      }
    | undefined,
  siteQuotaReached: undefined as
    | {
        origin: string;
        quote: string;
        scope: "platform" | "employer" | "unknown";
        employer?: string | null;
        resetKind?: "observed_reset" | "rolling_window" | "unknown";
        resetAt?: string | null;
        resetHint?: string | null;
        cooldownHours?: number | null;
      }
    | undefined,
  employerPacings: [] as Array<
    ApplicationPreparation.AgentApplicationPreparationInput["employerPacing"]
  >,
  siteQuotaCooldowns: [] as Array<
    ApplicationPreparation.AgentApplicationPreparationInput["siteQuotaCooldown"]
  >,
  histories:
    [] as ApplicationPreparation.AgentApplicationPreparationInput["readApplicationHistory"][],
  givenAnswers: [] as NonNullable<
    ApplicationPreparation.AgentApplicationPreparationInput["reusableAnswers"]
  >[],
  letters:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["letters"],
  earlierQuestionAnswers:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["earlierQuestionAnswers"],
  siteProfile:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["siteProfile"],
  pendingQuestions:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["pendingQuestions"],
  openNeedsYouQuestions:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["openNeedsYouQuestions"],
  settledQuestionIds: [] as number[],
  postSendClearedFieldKeys: [] as string[],
  postSendClearedLabels: [] as string[],
  /** The file field the run saw accepted on the form, if any. */
  attachedField: "Resume" as string | null,
  attachmentFieldKey: undefined as string | undefined,
  observedFieldKeys: undefined as string[] | undefined,
  finalUrl: null as string | null,
  handoffEntryUrl: undefined as string | null | undefined,
  readAnswers:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["readReusableAnswers"],
  recordSendOutcome:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["recordSendOutcome"],
  submitApplication:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["submitApplication"],
  onProgress:
    undefined as ApplicationPreparation.AgentApplicationPreparationInput["onProgress"],
  usageCalls: null as null | {
    calls: number;
    inputTokens: number;
    outputTokens: number;
  },
}));

vi.mock("@nestor/ai-providers", async (importOriginal) => {
  const actual = await importOriginal<typeof AiProviders>();
  return {
    ...actual,
    createModelUsageRecorder: () => {
      const inner = actual.createModelUsageRecorder();
      return {
        run: inner.run,
        snapshot: () => {
          const base = inner.snapshot();
          if (!preparation.usageCalls) return base;
          return {
            ...base,
            calls: base.calls + preparation.usageCalls.calls,
            inputTokens: base.inputTokens + preparation.usageCalls.inputTokens,
            outputTokens:
              base.outputTokens + preparation.usageCalls.outputTokens,
          };
        },
      };
    },
  };
});

// The run trace is evidence only; tests read what it was told to record.
vi.mock("@nestor/core/run-trace", async (importOriginal) => {
  const actual = await importOriginal<typeof RunTrace>();
  return {
    ...actual,
    traceApplyLifecycle: vi.fn(actual.traceApplyLifecycle),
    traceEvent: vi.fn(actual.traceEvent),
  };
});
vi.mock("../internal/agent-application-preparation", async (importOriginal) => {
  const actual = await importOriginal<typeof ApplicationPreparation>();
  return {
    ...actual,
    createApplyFormPreparer: (
      input: Parameters<typeof actual.createApplyFormPreparer>[0],
    ) => {
      preparation.readAnswers = input.readReusableAnswers;
      preparation.recordSendOutcome = input.recordSendOutcome;
      preparation.submitApplication = input.submitApplication;
      preparation.onProgress = input.onProgress;
      preparation.givenAnswers.push(input.reusableAnswers ?? []);
      preparation.letters = input.letters;
      preparation.earlierQuestionAnswers = input.earlierQuestionAnswers;
      preparation.siteProfile = input.siteProfile;
      preparation.pendingQuestions = input.pendingQuestions;
      preparation.openNeedsYouQuestions = input.openNeedsYouQuestions;
      preparation.replays.push(input.replay ?? null);
      preparation.activities.push(input.earlierActivity ?? []);
      preparation.previousProgress = input.earlierAttemptProgress;
      preparation.uncertainSendObservations = input.uncertainSendObservations;
      preparation.reportedNonDeliveries = input.reportedNonDeliveries;
      preparation.priorWaitingSend = input.priorWaitingSend;
      preparation.saveProgress = input.saveAttemptProgress;
      preparation.saveSendObservation = input.saveSendObservation;
      preparation.histories.push(input.readApplicationHistory);
      preparation.employerPacings.push(input.employerPacing);
      preparation.siteQuotaCooldowns.push(input.siteQuotaCooldown);
      preparation.pickerTries.push(
        (input.initialPickerAttempts ?? []).flatMap((attempt) => attempt.tried),
      );
      preparation.earlierFiles.push(input.earlierAttachments ?? []);
      preparation.priorUploadReceipts.push(input.priorUploadReceipts ?? []);
      preparation.uploadsConfirmed.push(
        (input.uploadsConfirmedByPerson ?? []).length > 0,
      );
      const blocker =
        preparation.blockersByListing.get(
          input.executionInput.job.canonicalUrl,
        ) ?? preparation.blocker;
      input.onPrepared?.({
        result: {
          outcome: preparation.technicalFailure ? "stuck" : "ready_to_send",
          ...(preparation.technicalFailure
            ? {
                technicalFailure: {
                  code: "question_classification_unavailable" as const,
                  retryable: true as const,
                  pageDisposition: "retain" as const,
                },
              }
            : {}),
          reason: "Ready",
          ...(preparation.employerPageLocation
            ? { employerPageLocation: preparation.employerPageLocation }
            : {}),
          ...(preparation.siteQuotaReached
            ? { siteQuotaReached: preparation.siteQuotaReached }
            : {}),
          ...(preparation.eligibilityConflictConfirmation
            ? {
                eligibilityConflictConfirmation:
                  preparation.eligibilityConflictConfirmation,
              }
            : {}),
          settledQuestionIds: preparation.settledQuestionIds,
          ...(preparation.postSendClearedFieldKeys.length
            ? {
                postSendClearedFieldKeys: [
                  ...preparation.postSendClearedFieldKeys,
                ],
              }
            : {}),
          ...(preparation.postSendClearedLabels.length
            ? {
                postSendClearedLabels: [...preparation.postSendClearedLabels],
              }
            : {}),
          steps: 1,
          finalUrl:
            preparation.finalUrl ?? input.executionInput.job.canonicalUrl,
          ...(preparation.handoffEntryUrl !== undefined
            ? { handoffEntryUrl: preparation.handoffEntryUrl }
            : {}),
          filled: [],
          attachments: [],
          pauses: blocker
            ? [
                {
                  code: "page_blocked",
                  question: null,
                  summary: blocker.summary,
                  blocker,
                },
              ]
            : [],
          notes: [],
          timeline: [],
          modelTurns: 0,
          readyToSend:
            input.executionInput.applyAutomationMode !== "autonomous_submit" ||
            preparation.notReadyToSend ||
            preparation.technicalFailure
              ? null
              : { actionRef: "submit", actionLabel: "Apply" },
        },
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Replica",
          answers: preparation.answers,
          ...(preparation.observedFieldKeys
            ? { observedFieldKeys: [...preparation.observedFieldKeys] }
            : {}),
          pageUrl:
            preparation.finalUrl ?? input.executionInput.job.canonicalUrl,
          preparedAt: new Date().toISOString(),
          attachments: preparation.attachedField
            ? [
                {
                  ...(preparation.attachmentFieldKey
                    ? { fieldKey: preparation.attachmentFieldKey }
                    : {}),
                  label: "Resume",
                  fileName: "resume.pdf",
                  field: preparation.attachedField,
                  ...(preparation.recordAttachmentIdentity
                    ? {
                        documentId: `document_resume_${input.executionInput.resumeArtifact.id}`,
                      }
                    : {}),
                },
              ]
            : [],
        }),
        handoff: {
          status: "awaiting_your_review",
          reason: "Ready",
          finalAction: { actionRef: "submit", actionLabel: "Apply" },
        },
      });
      return vi.fn();
    },
  };
});

const ready = () =>
  ApplyExecutionResultSchema.parse({
    state: "ready",
    summary: "Ready",
    detail: "Filled form",
    submittedAt: null,
    outcome: null,
    nextActionLabel: "Open form",
  });
const cleanups: (() => void | Promise<void>)[] = [];

it.each([
  { outcome: "confirmed", state: "submitted", recorded: "submitted" },
  { outcome: "uncertain", state: "uncertain", recorded: "outcome_uncertain" },
  { outcome: "failed", state: "failed", recorded: "not_submitted" },
] as const)(
  "a model report of $outcome without a prior intent records $state instead of Ready",
  async ({ outcome, state, recorded }) => {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    preparation.notReadyToSend = true;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect(await guards.listSubmissionArmedMarkers()).toHaveLength(0);
    const decision = {
      sendCallId: "finish-reported-send",
      inferSendCallId: true as const,
      outcome,
      evidence: "Employer page: application receipt",
      pageUrl: "https://replica.test/success",
    };
    expect(await preparation.recordSendOutcome!(decision)).toMatchObject({
      recorded: true,
    });
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe(state),
    );
    const receipt = f.applications.getSubmissionReceipt(
      f.applications.listApplications().rows[0]!.id,
    )!;
    expect(receipt).toMatchObject({
      outcome: recorded,
      browserAction: {
        reason: "model_reported_send_without_prior_intent",
        actionIssued: false,
      },
    });
    expect(receipt.evidence[0]?.summary).toBe(decision.evidence);
    expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
    // Reporting again (record_send_outcome, then finish) neither presses
    // again nor writes a second outcome for the same call.
    expect(await preparation.recordSendOutcome!(decision)).toMatchObject({
      recorded: true,
    });
    expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
    expect(await guards.listSubmissionOutcomeRecords()).toHaveLength(1);
  },
);

it("an emailed step after Send stays waiting and hands off on its kept form instead of failing", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  preparation.blocker = {
    code: "multi_factor_required",
    requiresPerson: true,
    summary: "The mailbox attempt could not retrieve the emailed code.",
    detail: "Enter the emailed code on this open form.",
    nextActionLabel: "Open the application",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "email-step-send",
      outcome: "waiting",
      evidence: "The employer is waiting for emailed verification.",
      pageUrl: "https://replica.test/verify",
    }),
  ).toMatchObject({ recorded: true });
  expect(f.applications.getApplication(row.id)?.state).toBe("running");
  expect(
    f.applications.getSubmissionReceipt(row.id)?.browserAction?.reason,
  ).toBe("awaiting_email_verification");
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
  expect(f.applications.getSubmissionReceipt(row.id)?.outcome).toBe(
    "outcome_uncertain",
  );
});

it("a step handed to the person after a failed send reaches Needs you on its open page, while an uncertain send commits uncertain", async () => {
  const f = await setup(2);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const pageUrl = "https://replica.test/apply";
  const handedOff = () =>
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      detail: "Please complete the Current location picker on this page.",
      questions: [
        {
          id: "current_location",
          prompt: "Current location",
          kind: "location",
          answerControlType: "text",
          isRequired: true,
          detectedAt: new Date().toISOString(),
          currentFieldBinding: {
            pageUrl,
            targetHash: "a".repeat(64),
            instructionsHash: "b".repeat(64),
          },
        },
      ],
    });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: [f.ids[0]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const failedRow = f.applications.listApplications().rows[0]!;
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "location-picker-send-failed",
      outcome: "failed",
      evidence: "Submit left the form open on its required location field.",
      pageUrl,
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!(handedOff());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(failedRow.id)?.state).toBe(
      "needs_you",
    ),
  );
  const needs = f.applications.needsYou.list();
  expect(needs.total).toBe(1);
  expect(needs.rows[0]).toMatchObject({ prompt: "Current location" });
  expect(f.applications.getSubmissionReceipt(failedRow.id)?.outcome).toBe(
    "not_submitted",
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
  // The person's answer continues on the same open page.
  f.applications.needsYou.answer({
    id: needs.rows[0]!.id,
    answer: "Prishtina, Kosovo",
    remember: false,
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(failedRow.id)?.state).toBe("ready"),
  );

  // When a non-waiting send remains outcome_uncertain, handing off a step
  // commits state='uncertain' instead of hiding the unsettled key behind needs_you.
  f.applications.applyJobs({ selection: { ids: [f.ids[1]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const uncertainRow = f.applications.forJobs([f.ids[1]!])[0]!;
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "location-picker-send-uncertain",
      outcome: "uncertain",
      evidence: "Submit left the form open with ambiguous network response.",
      pageUrl,
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!(handedOff());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(uncertainRow.id)?.state).toBe(
      "uncertain",
    ),
  );
  expect(f.applications.getSubmissionReceipt(uncertainRow.id)?.outcome).toBe(
    "outcome_uncertain",
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(2);
});

it("a challenge handed to the person after an unconfirmed non-waiting send commits uncertain rather than hiding behind Needs you", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: "The challenge reset after each attempt.",
    detail: "Solve the challenge on this open form and press Submit.",
    nextActionLabel: "Open the application",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  await preparation.recordSendOutcome!({
    sendCallId: "challenge-send",
    outcome: "uncertain",
    evidence: "A challenge covered the form after Submit.",
    pageUrl: "https://replica.test/apply",
  });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
  );
  expect(f.applications.getSubmissionReceipt(row.id)?.outcome).toBe(
    "outcome_uncertain",
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
});

// Batch 10 (Crosslake #708, Lever): Submit only opened an hCaptcha and no
// request reached the employer. Recorded as not sent, the CAPTCHA handoff
// reaches Needs you on the open form; the uncertain case above stays uncertain.
it("a CAPTCHA that held the Send press before any employer request reaches Needs you as captcha on its open form", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: "Submit opened an hCaptcha on the application.",
    detail: "Solve the security check on the open application, then press Check again.",
    nextActionLabel: "Open the application",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "hcaptcha-held-send",
      outcome: "failed",
      evidence:
        "Submit opened an hCaptcha on the still-open form; no request reached the employer.",
      pageUrl: "https://replica.test/apply",
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(f.applications.needsYou.list().rows).toMatchObject([
    { kind: "captcha" },
  ]);
  expect(f.applications.getSubmissionReceipt(row.id)?.outcome).toBe(
    "not_submitted",
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
});

it("a handed-off application whose send the site did not take can be retried", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  await preparation.recordSendOutcome!({
    sendCallId: "picker-send",
    outcome: "failed",
    evidence: "The form stayed open.",
    pageUrl: "https://replica.test/apply",
  });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "location",
          prompt: "Current location",
          kind: "location",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
});

it("a waiting emailed step resolves its one consumed send call after verification", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const report = {
    sendCallId: "email-step-send",
    evidence: "The employer is waiting for emailed verification.",
    pageUrl: "https://replica.test/verify",
  };
  expect(
    await preparation.recordSendOutcome!({ ...report, outcome: "waiting" }),
  ).toMatchObject({ recorded: true });
  expect(
    await preparation.recordSendOutcome!({
      ...report,
      outcome: "confirmed",
      evidence: "The employer confirmed the application.",
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("submitted"),
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
  expect(await guards.listSubmissionIdempotencyRecords()).toMatchObject([
    { status: "resolved", outcome: "submitted" },
  ]);
  expect(
    f.applications.getSubmissionReceipt(
      f.applications.listApplications().rows[0]!.id,
    )?.outcome,
  ).toBe("submitted");
});

it("reconnects an emailed verification handoff after restart and settles the original call", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  preparation.blocker = {
    code: "multi_factor_required",
    requiresPerson: true,
    summary: "Find the emailed verification code.",
    detail: "Enter the code on the open form.",
    nextActionLabel: "Open the application",
  };
  vi.mocked(traceApplyLifecycle).mockClear();
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  const origin = "https://replica.test";
  const verificationForm = {
    origin,
    pathDigest: createHash("sha256").update("/verify/redirected").digest("hex"),
  };
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "email-step-on-redirect",
      outcome: "waiting",
      evidence: "The employer opened an emailed verification form.",
      pageUrl: origin + "/form",
      verificationForm,
    }),
  ).toMatchObject({ recorded: true });
  const [original] = await guards.listSubmissionOutcomeRecords();
  expect(original?.browserAction?.verificationForm).toEqual(verificationForm);
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  f.service.stop();
  f.jobs.close();

  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const authorityRepository = createSendGuards(jobs);
  const restarted = createApplicationService({
    ...f.deps,
    jobs,
    applications,
    authorityRepository,
    browser: {
      ...f.deps.browser,
      hasApplicationPageBinding: (_source, key) =>
        Promise.resolve(key === original!.resultId),
    },
  });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });
  preparation.blocker = null;
  const verificationUrl = origin + "/verify/redirected?request=synthetic";
  f.browser.readApplicationPageBinding.mockResolvedValue({
    ...f.personPage,
    url: verificationUrl,
  });
  await restarted.start();
  const [task] = applications.needsYou.list().rows;
  expect(task?.kind).toBe("mfa");
  await restarted.checkAccess(task!.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
  expect(
    f.browser.transferApplicationPageBinding,
  ).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    original!.resultId,
    applicationIdentity(row.id, row.attempt + 1).resultId,
  );
  expect(f.execute.mock.calls[1]?.[1].startingUrl).toBe(verificationUrl);
  expect(preparation.priorWaitingSend).toEqual({
    sendCallId: original!.idempotencyKey,
    pressedAt: original!.attemptedAt,
    verificationForm,
  });
  const confirmation = {
    sendCallId: original!.idempotencyKey,
    outcome: "confirmed",
    evidence: "The employer confirmed the application after verification.",
    pageUrl: origin + "/thanks",
  } as const;
  expect(await preparation.recordSendOutcome!(confirmation)).toMatchObject({
    recorded: true,
    sendCallId: original!.idempotencyKey,
  });
  await preparation.recordSendOutcome!(confirmation);
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(applications.getApplication(row.id)?.state).toBe("submitted"),
  );
  expect(await authorityRepository.listSubmissionArmedMarkers()).toHaveLength(
    1,
  );
  expect(
    await authorityRepository.listSubmissionIdempotencyRecords(),
  ).toMatchObject([
    {
      idempotencyKey: original!.idempotencyKey,
      status: "resolved",
      outcome: "submitted",
    },
  ]);
  expect(applications.getSubmissionReceipt(row.id)).toMatchObject({
    idempotencyKey: original!.idempotencyKey,
    authorityEnvelopeId: original!.authorityEnvelopeId,
    resultId: original!.resultId,
    outcome: "submitted",
  });
  expect(vi.mocked(traceApplyLifecycle).mock.calls).toEqual([
    [
      {
        event: "verification_wait",
        url: origin,
        sendCallId: original!.idempotencyKey,
        outcome: "waiting",
      },
    ],
    [
      {
        event: "verification_resolved",
        url: origin,
        sendCallId: original!.idempotencyKey,
        outcome: "confirmed",
      },
    ],
  ]);
});

it("the model can reconcile an older recorded send call while a later attempt is open", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  await preparation.recordSendOutcome!({
    sendCallId: "earlier-send",
    outcome: "failed",
    evidence: "The form remained open.",
    pageUrl: "https://replica.test/form",
  });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("failed"),
  );
  const original = (await guards.listSubmissionOutcomeRecords())[0]!;
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: original.idempotencyKey,
      outcome: "confirmed",
      evidence: "The employer's applied list contains the application.",
      pageUrl: "https://replica.test/applied",
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("submitted"),
  );
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
  expect(
    f.applications.getSubmissionReceipt(
      f.applications.listApplications().rows[0]!.id,
    ),
  ).toMatchObject({ resultId: original.resultId, outcome: "submitted" });
});

it("a confirmation after quitting during Submit settles the original call when finish omits the send ID", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const observedBeforeSend = {
    pageUrl: "https://replica.test/jobs/0",
    headings: ["Apply for this job"],
    step: { label: null, index: null, total: null },
    answeredFields: ["Country", "Calling code", "Resume"],
    missingRequiredFields: [],
    invalidFields: [],
  };
  const afterPress = {
    tool: "click" as const,
    requests: [
      {
        method: "POST",
        host: "replica.test",
        path: "/candidates",
        status: 422,
        responseText: "This new application cannot be accepted.",
        failure: null,
        finalSubmit: false,
      },
    ],
    headings: ["An application is already on file for other roles"],
    sendControlPresent: true,
  };
  const beforeSend = {
    observation: observedBeforeSend,
    review: {
      reviewFilled: [
        ["Country", "Canada"],
        ["Calling code", "+1"],
      ].map(([label, value], index) => ({
        ref: `c${index}`,
        label: label!,
        questionKind: "other" as const,
        at: "2026-11-30T12:00:00.000Z",
        answer: {
          kind: "other" as const,
          value: value!,
          sourceId: `profile.${index}`,
          sourceKind: "profile" as const,
          provenanceLabel: "your profile",
          groundedIn: [],
        },
      })),
      reviewAttachments: [
        {
          fileName: "sent-resume.pdf",
          label: "Resume",
          documentId: "sent-resume",
          controlLabel: "Resume",
          at: "2026-11-30T12:00:00.000Z",
        },
      ],
    },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "a".repeat(64) },
    page: { origin: "https://replica.test", safePath: "/jobs/0" },
    complete: true,
    controls: [
      {
        identity: { ref: "submit", signature: "c".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Submit",
        formIndex: -1,
        action: { origin: "https://replica.test", safePath: "/jobs/0" },
      },
    ],
  };
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    const control = observation.controls[0]!;
    expect(await input.veto({ observation, control })).toBe(true);
    expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
    const row = f.applications.listApplications().rows[0]!;
    expect(
      f.applications.earlierAttemptProgress(row.id, 2)[0]?.sends?.[0],
    ).toMatchObject({
      sendCallId: input.callId,
      observation: observedBeforeSend,
    });
    preparation.saveSendObservation!(input.callId!, afterPress);
    expect(
      f.applications.getAttemptProgress(row.id, row.attempt)?.sends?.[0]
        ?.afterPress,
    ).toEqual([afterPress]);
    f.service.stop();
    return {
      outcome: "outcome_uncertain",
      reason: "action_issued",
      observation,
      control,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 0,
        requestsAfterClick: [],
      },
    };
  });
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const sent = await preparation.submitApplication!(
    {
      callId: "submit-before-quit",
      actionRef: "submit",
      actionLabel: "Submit",
    },
    beforeSend,
  );
  expect(sent.content).toContain(
    "Network requests the harness observed during the press: []. An empty list means only that the harness observed no requests during the press.",
  );
  const [original] = await guards.listSubmissionOutcomeRecords();
  expect(original).toMatchObject({
    outcome: "outcome_uncertain",
    browserAction: { actionIssued: true },
  });

  f.jobs.close();
  preparation.answers = [
    {
      question: "Country",
      answer: "Germany",
      source: "shown on the form",
      sourceId: "observed.c0",
      written: false,
      groundedIn: [],
    },
    {
      question: "Calling code",
      answer: "+49",
      source: "shown on the form",
      sourceId: "observed.c1",
      written: false,
      groundedIn: [],
    },
  ];
  preparation.attachedField = null;
  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const authorityRepository = createSendGuards(jobs);
  const restarted = createApplicationService({
    ...f.deps,
    jobs,
    applications,
    authorityRepository,
  });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });
  await restarted.start();
  expect(f.onError.mock.calls).toEqual([]);
  const row = applications.listApplications().rows[0]!;
  // ADR 0079 Mechanic #4: an interrupted running row with outcome_uncertain
  // settles to uncertain on restart and never auto-requeues a fresh Apply run.
  expect(row).toMatchObject({ state: "uncertain", attempt: 1 });
  expect(applications.getSubmissionReceipt(row.id)).toMatchObject({
    idempotencyKey: original!.idempotencyKey,
    outcome: "outcome_uncertain",
  });
  expect(f.execute).toHaveBeenCalledOnce();

  // Explicit verification-only checkUncertainSend inspects the recorded
  // pre-press snapshot and settles the original call without replaying it.
  const checkPromise = restarted.checkUncertainSend(row.id);
  await vi.waitFor(() => {
    expect(f.onError.mock.calls).toEqual([]);
    expect(f.execute).toHaveBeenCalledTimes(2);
  });
  expect(f.execute.mock.calls[1]?.[1]).toMatchObject({
    mode: "prepare_only",
    submitAuthorized: false,
  });
  expect(preparation.uncertainSendObservations).toEqual([
    {
      sendCallId: original!.idempotencyKey,
      observation: observedBeforeSend,
      filledValues: [
        { field: "Country", value: "Canada" },
        { field: "Calling code", value: "+1" },
      ],
      afterPress: [afterPress],
      // The press went out; the site did not confirm it.
      press: {
        issued: true,
        outcome: "outcome_uncertain",
        reason: "action_issued",
      },
    },
  ]);
  expect(f.execute.mock.calls[1]?.[1].instructions).toContainEqual(
    expect.stringContaining(`sendCallId=${original!.idempotencyKey}`),
  );
  const confirmation = {
    sendCallId: "finish-after-restart",
    inferSendCallId: true,
    outcome: "confirmed",
    evidence: "Candidate Home lists this application as received.",
    pageUrl: "https://replica.test/candidate-home",
  } as const;
  expect(await preparation.recordSendOutcome!(confirmation)).toMatchObject({
    recorded: true,
    sendCallId: original!.idempotencyKey,
  });
  const outcomes = await authorityRepository.listSubmissionOutcomeRecords();
  expect(await preparation.recordSendOutcome!(confirmation)).toMatchObject({
    recorded: true,
    sendCallId: original!.idempotencyKey,
  });
  expect(await authorityRepository.listSubmissionOutcomeRecords()).toEqual(
    outcomes,
  );
  f.releases.at(-1)!();
  expect(await checkPromise).toMatchObject({
    checked: true,
    state: "submitted",
    outcome: "submitted",
  });
  expect(applications.getApplication(row.id)?.state).toBe("submitted");
  const savedSnapshot = applications.getAttemptProgress(row.id, row.attempt)
    ?.sends?.[0]?.review;
  expect(
    savedSnapshot?.answers.map(({ question, answer }) => [question, answer]),
  ).toEqual([
    ["Country", "Canada"],
    ["Calling code", "+1"],
  ]);
  expect(savedSnapshot?.attachments.map(({ fileName }) => fileName)).toEqual([
    "sent-resume.pdf",
  ]);
  const receipt = applications.getSubmissionReceipt(row.id)!;
  expect(receipt).toMatchObject({
    idempotencyKey: original!.idempotencyKey,
    resultId: original!.resultId,
    outcome: "submitted",
    attemptedAt: original!.attemptedAt,
    browserAction: { actionIssued: true },
    evidence: [expect.objectContaining({ summary: confirmation.evidence })],
  });
  expect(Date.parse(receipt.verifiedAt ?? "")).toBeGreaterThanOrEqual(
    Date.parse(receipt.attemptedAt),
  );
  expect(
    await authorityRepository.getSubmissionIdempotencyRecord(
      original!.idempotencyKey,
    ),
  ).toMatchObject({ status: "resolved", outcomeId: receipt.id });
  expect(await authorityRepository.listSubmissionArmedMarkers()).toHaveLength(
    1,
  );
  expect(action).toHaveBeenCalledOnce();
});

it("passes prior refusal evidence for the exact site origin across postings", async () => {
  const attemptedAt = "2026-11-30T12:00:00.000Z";
  const outcome = (id: string, origin: string, summary: string) =>
    SubmissionOutcomeRecordSchema.parse({
      id,
      preflightId: id,
      idempotencyKey: id,
      authorityEnvelopeId: "envelope",
      authorityRevision: 1,
      runId: "earlier-run",
      jobId: "earlier-job",
      resultId: "earlier-result",
      applicationRecordId: "earlier-application",
      outcome: "not_submitted",
      attemptedAt,
      verifiedAt: attemptedAt,
      evidence: [
        {
          id: `${id}-evidence`,
          kind: "employer_site_state",
          observedAt: attemptedAt,
          destination: { origin, safePath: "/apply" },
          artifactRefId: null,
          summary,
        },
      ],
      retry: { eligible: false, blockReason: "policy_decision" },
    });
  const refusal = "There was an error verifying your application.";
  const siteOutcome = outcome(
    "earlier-send-A",
    "https://apply.replica.test",
    refusal,
  );
  const browserOnlyOutcome = SubmissionOutcomeRecordSchema.parse({
    ...outcome("earlier-send-B", "https://apply.replica.test", refusal),
    outcome: "outcome_uncertain",
    verifiedAt: null,
    retry: { eligible: false, blockReason: "outcome_uncertain" },
    evidence: [],
    browserAction: {
      reason: "action_issued",
      detail: "The site asked to retry verification.",
    },
  });
  const repository = {
    listSubmissionOutcomeRecords: vi
      .fn()
      .mockResolvedValue([
        siteOutcome,
        browserOnlyOutcome,
        outcome(
          "earlier-send-C",
          "https://different.replica.test",
          "Another site's refusal",
        ),
      ]),
    getSubmissionPreflightRecord: vi
      .fn()
      .mockResolvedValue({ origin: "https://apply.replica.test" }),
  };
  expect(
    await readPriorSiteSendOutcomes(repository, "https://apply.replica.test"),
  ).toEqual([
    {
      outcome: "not_submitted",
      attemptedAt,
      idempotencyKey: "earlier-send-A",
      preflightId: "earlier-send-A",
      evidence: [refusal],
    },
    {
      outcome: "outcome_uncertain",
      attemptedAt,
      idempotencyKey: "earlier-send-B",
      preflightId: "earlier-send-B",
      evidence: ["The site asked to retry verification."],
    },
  ]);
});

it("includes same-employer and same-origin submitted applications in prior site send outcomes", async () => {
  const firstAt = "2026-12-01T08:00:00.000Z";
  const secondAt = "2026-12-01T09:00:00.000Z";
  const submittedReceipt = SubmissionOutcomeRecordSchema.parse({
    id: "sent-88",
    preflightId: "sent-88",
    idempotencyKey: "sent-88",
    authorityEnvelopeId: "envelope",
    authorityRevision: 1,
    runId: "run-88",
    jobId: "880",
    resultId: "result-88",
    applicationRecordId: "application_88",
    outcome: "submitted",
    attemptedAt: firstAt,
    verifiedAt: firstAt,
    evidence: [
      {
        id: "sent-88-evidence",
        kind: "employer_site_state",
        observedAt: firstAt,
        destination: {
          origin: "https://boards.replica.test",
          safePath: "/camunda/jobs/1",
        },
        artifactRefId: null,
        summary: "Thank you for applying to Camunda.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  const unrelatedSubmitted = SubmissionOutcomeRecordSchema.parse({
    ...submittedReceipt,
    id: "sent-99",
    preflightId: "sent-99",
    idempotencyKey: "sent-99",
    jobId: "990",
    applicationRecordId: "application_99",
    evidence: [
      {
        id: "sent-99-evidence",
        kind: "employer_site_state",
        observedAt: firstAt,
        destination: {
          origin: "https://boards.replica.test",
          safePath: "/otherco/jobs/9",
        },
        artifactRefId: null,
        summary: "Thank you for applying to OtherCo.",
      },
    ],
  });
  const applications: CandidateApplicationHistory["applications"] = [
    {
      source: "applications",
      id: 88,
      jobId: 880,
      mode: "autonomous_submit",
      title: "Backend Engineer",
      company: "Camunda Services GmbH",
      location: "Remote",
      state: "submitted",
      attempt: 1,
      queuedAt: firstAt,
      updatedAt: firstAt,
      submittedAt: firstAt,
      error: null,
      url: "https://boards.replica.test/camunda/jobs/1",
      applyUrl: "https://boards.replica.test/camunda/jobs/1",
      submissionOutcome: null,
    },
    {
      source: "applications",
      id: 115,
      jobId: 1150,
      mode: "autonomous_submit",
      title: "Fullstack Engineer",
      company: "Camunda",
      location: "Remote",
      state: "submitted",
      attempt: 1,
      queuedAt: secondAt,
      updatedAt: secondAt,
      submittedAt: secondAt,
      error: null,
      url: "https://careers.camunda.test/jobs/2",
      applyUrl: "https://careers.camunda.test/jobs/2",
      submissionOutcome: {
        outcome: "submitted",
        attemptedAt: secondAt,
        verifiedAt: secondAt,
        evidence: [
          {
            kind: "employer_site_state",
            observedAt: secondAt,
            destination: {
              origin: "https://careers.camunda.test",
              safePath: "/jobs/2",
            },
            summary: "Application received.",
          },
        ],
      },
    },
    {
      source: "applications",
      id: 99,
      jobId: 990,
      mode: "autonomous_submit",
      title: "Platform Engineer",
      company: "OtherCo",
      location: "Remote",
      state: "submitted",
      attempt: 1,
      queuedAt: firstAt,
      updatedAt: firstAt,
      submittedAt: firstAt,
      error: null,
      url: "https://boards.replica.test/otherco/jobs/9",
      applyUrl: "https://boards.replica.test/otherco/jobs/9",
      submissionOutcome: null,
    },
  ];
  const repository = {
    listSubmissionOutcomeRecords: vi
      .fn()
      .mockResolvedValue([submittedReceipt, unrelatedSubmitted]),
    getSubmissionPreflightRecord: vi.fn().mockResolvedValue(null),
  };
  expect(
    await readPriorSiteSendOutcomes(repository, "https://boards.replica.test", {
      applications,
      company: "Camunda",
    }),
  ).toEqual([
    {
      outcome: "submitted",
      attemptedAt: firstAt,
      idempotencyKey: "sent-88",
      preflightId: "sent-88",
      evidence: ["Thank you for applying to Camunda."],
      applicationId: 88,
      company: "Camunda Services GmbH",
      title: "Backend Engineer",
      submittedAt: firstAt,
      postingUrl: "https://boards.replica.test/camunda/jobs/1",
      state: "submitted",
    },
    {
      outcome: "submitted",
      attemptedAt: secondAt,
      evidence: ["Application received."],
      applicationId: 115,
      company: "Camunda",
      title: "Fullstack Engineer",
      submittedAt: secondAt,
      postingUrl: "https://careers.camunda.test/jobs/2",
      state: "submitted",
    },
  ]);
});

it("scopes all outcomes on multi-employer ATS hosts, prunes superseded uncertain intents, and compacts oversized evidence", async () => {
  const firstAt = "2026-12-01T08:00:00.000Z";
  const secondAt = "2026-12-01T09:00:00.000Z";
  const hugeDump = `HTTP 422 Verification failed. ${"page-body-noise ".repeat(600)}`;
  const makeRecord = (
    overrides: Partial<
      Parameters<typeof SubmissionOutcomeRecordSchema.parse>[0]
    >,
  ) =>
    SubmissionOutcomeRecordSchema.parse({
      id: "rec-1",
      preflightId: "preflight-1",
      idempotencyKey: "key-1",
      authorityEnvelopeId: "envelope",
      authorityRevision: 1,
      runId: "run-1",
      jobId: "100",
      resultId: "result-1",
      applicationRecordId: "application_10",
      outcome: "outcome_uncertain",
      attemptedAt: firstAt,
      verifiedAt: null,
      evidence: [
        {
          id: "ev-1",
          kind: "employer_site_state",
          observedAt: firstAt,
          destination: {
            origin: "https://job-boards.greenhouse.io",
            safePath: "/grafana/jobs/1",
          },
          artifactRefId: null,
          summary: hugeDump,
        },
      ],
      browserAction: {
        reason: "action_issued",
        detail: hugeDump,
      },
      retry: { eligible: false, blockReason: "outcome_uncertain" },
      ...overrides,
    });

  // Unrelated employer rows (submitted, uncertain, not_submitted) on shared ATS host.
  const grafanaUncertain = makeRecord({
    id: "grafana-uncertain",
    preflightId: "pf-grafana-1",
    idempotencyKey: "key-grafana-1",
    jobId: "200",
    applicationRecordId: "application_20",
    outcome: "outcome_uncertain",
  });
  const grafanaFailed = makeRecord({
    id: "grafana-failed",
    preflightId: "pf-grafana-2",
    idempotencyKey: "key-grafana-2",
    jobId: "200",
    applicationRecordId: "application_20",
    outcome: "not_submitted",
  });
  // Superseded intermediate uncertain intent for Brave (same key later submitted).
  const braveSupersededIntent = makeRecord({
    id: "brave-intent",
    preflightId: "pf-brave-1",
    idempotencyKey: "key-brave-1",
    jobId: "300",
    applicationRecordId: "application_30",
    outcome: "outcome_uncertain",
    evidence: [
      {
        id: "ev-brave-1",
        kind: "employer_site_state",
        observedAt: firstAt,
        destination: {
          origin: "https://job-boards.greenhouse.io",
          safePath: "/brave/jobs/1",
        },
        artifactRefId: null,
        summary: "Initial send intent pending confirmation.",
      },
    ],
  });
  const braveSubmitted = makeRecord({
    id: "brave-submitted",
    preflightId: "pf-brave-1",
    idempotencyKey: "key-brave-1",
    jobId: "300",
    applicationRecordId: "application_30",
    outcome: "submitted",
    attemptedAt: secondAt,
    verifiedAt: secondAt,
    evidence: [
      {
        id: "ev-brave-2",
        kind: "employer_site_state",
        observedAt: secondAt,
        destination: {
          origin: "https://job-boards.greenhouse.io",
          safePath: "/brave/jobs/1",
        },
        artifactRefId: null,
        summary: hugeDump,
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  // Genuine unsettled uncertain outcome for another Brave application stays.
  const braveOpenUncertain = makeRecord({
    id: "brave-open-uncertain",
    preflightId: "pf-brave-2",
    idempotencyKey: "key-brave-2",
    jobId: "301",
    applicationRecordId: "application_31",
    outcome: "outcome_uncertain",
    attemptedAt: secondAt,
    evidence: [
      {
        id: "ev-brave-3",
        kind: "employer_site_state",
        observedAt: secondAt,
        destination: {
          origin: "https://job-boards.greenhouse.io",
          safePath: "/brave/jobs/2",
        },
        artifactRefId: null,
        summary: "Network reset after pressing Submit.",
      },
    ],
    browserAction: {
      reason: "action_issued",
      detail: hugeDump,
    },
  });

  const applications: CandidateApplicationHistory["applications"] = [
    {
      source: "applications",
      id: 20,
      jobId: 200,
      mode: "autonomous_submit",
      title: "Staff Engineer",
      company: "Grafana Labs",
      location: "Remote",
      state: "failed",
      attempt: 1,
      queuedAt: firstAt,
      updatedAt: firstAt,
      submittedAt: null,
      error: null,
      url: "https://job-boards.greenhouse.io/grafana/jobs/1",
      applyUrl: "https://job-boards.greenhouse.io/grafana/jobs/1",
      submissionOutcome: null,
    },
    {
      source: "applications",
      id: 30,
      jobId: 300,
      mode: "autonomous_submit",
      title: "Frontend Engineer",
      company: "Brave",
      location: "Remote",
      state: "submitted",
      attempt: 1,
      queuedAt: firstAt,
      updatedAt: secondAt,
      submittedAt: secondAt,
      error: null,
      url: "https://job-boards.greenhouse.io/brave/jobs/1",
      applyUrl: "https://job-boards.greenhouse.io/brave/jobs/1",
      submissionOutcome: null,
    },
    {
      source: "applications",
      id: 31,
      jobId: 301,
      mode: "autonomous_submit",
      title: "Systems Engineer",
      company: "Brave",
      location: "Remote",
      state: "uncertain",
      attempt: 1,
      queuedAt: secondAt,
      updatedAt: secondAt,
      submittedAt: null,
      error: null,
      url: "https://job-boards.greenhouse.io/brave/jobs/2",
      applyUrl: "https://job-boards.greenhouse.io/brave/jobs/2",
      submissionOutcome: null,
    },
  ];
  const repository = {
    listSubmissionOutcomeRecords: vi
      .fn()
      .mockResolvedValue([
        grafanaUncertain,
        grafanaFailed,
        braveSupersededIntent,
        braveSubmitted,
        braveOpenUncertain,
      ]),
    getSubmissionPreflightRecord: vi
      .fn()
      .mockResolvedValue({ origin: "https://job-boards.greenhouse.io" }),
  };

  // For Brave: zero Grafana rows, zero superseded uncertain intent, compact evidence.
  const braveOutcomes = await readPriorSiteSendOutcomes(
    repository,
    "https://job-boards.greenhouse.io",
    { applications, company: "Brave" },
  );
  expect(braveOutcomes).toHaveLength(2);
  expect(braveOutcomes.every((item) => item.company === "Brave")).toBe(true);
  expect(braveOutcomes.map((item) => item.applicationId)).toEqual([30, 31]);
  expect(braveOutcomes.map((item) => item.outcome)).toEqual([
    "submitted",
    "outcome_uncertain",
  ]);
  for (const item of braveOutcomes) {
    for (const line of item.evidence) {
      expect(line.length).toBeLessThanOrEqual(300);
    }
  }

  // For a brand-new employer on the same shared ATS host: zero rows leak in!
  const koboldOutcomes = await readPriorSiteSendOutcomes(
    repository,
    "https://job-boards.greenhouse.io",
    { applications: [applications[0]!], company: "KoBold Metals" },
  );
  expect(koboldOutcomes).toEqual([]);
});

it("records a model-reported closed posting as closed instead of failed", async () => {
  const f = await setup(1);
  f.jobs.setStage(f.ids, "shortlisted");
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!({
    ...ready(),
    state: "failed",
    detail: "The employer says this posting is closed.",
    blocker: {
      code: "application_closed",
      summary: "Posting closed",
      detail: "Applications are closed.",
      userActionKind: null,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: "https://replica.test/closed",
    },
  });
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("closed"),
  );
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(f.jobs.getJob(f.ids[0]!)).toMatchObject({
    stage: "hidden",
    stageNote: "Closed: this vacancy is no longer accepting applications.",
  });
  expect(
    f.jobs.sql("SELECT hide_owner FROM jobs WHERE id = ?").get(f.ids[0]!),
  ).toEqual({ hide_owner: "closed_listing" });
});

it("records a posting the model found already sent as not sent, with no Send and no Needs you question", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!({
    ...ready(),
    skipReason:
      "Not sent: this posting was already sent as application 35. It leads to the same requisition.",
  });
  await vi.waitFor(() =>
    expect(
      f.applications.listApplications({ state: "skipped" }).rows,
    ).toHaveLength(1),
  );
  expect(f.applications.listApplications().rows[0]?.error).toContain(
    "already sent as application 35",
  );
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledTimes(1);
});

it("retains employer evidence of a prior submission and keeps Fill in for me out of Ready", async () => {
  const f = await setup(1);
  const alreadyApplied = {
    evidence: "You applied on Nov 28",
    appliedDate: "Nov 28",
  };
  await f.service.start();
  f.applications.applyJobs(
    { selection: { ids: f.ids } },
    "confirm_before_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail: alreadyApplied.evidence,
    alreadyApplied,
  });
  await vi.waitFor(() =>
    expect(
      f.applications.listApplications({ state: "skipped" }).rows,
    ).toHaveLength(1),
  );
  const row = f.applications.listApplications().rows[0]!;
  expect(row).toMatchObject({
    state: "skipped",
    error: alreadyApplied.evidence,
    submittedAt: null,
  });
  expect(f.applications.getWork(row.id)?.execution).toMatchObject({
    state: "cancelled",
    alreadyApplied,
  });
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(await f.service.sendPrepared(row.id)).toBe(false);
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledOnce();
});
afterEach(async () => {
  preparation.blocker = null;
  preparation.finalUrl = null;
  preparation.handoffEntryUrl = undefined;
  preparation.employerPageLocation = undefined;
  preparation.siteQuotaReached = undefined;
  preparation.eligibilityConflictConfirmation = undefined;
  preparation.employerPacings = [];
  preparation.siteQuotaCooldowns = [];
  preparation.blockersByListing.clear();
  preparation.notReadyToSend = false;
  preparation.technicalFailure = false;
  preparation.answers = [];
  preparation.settledQuestionIds = [];
  preparation.postSendClearedFieldKeys = [];
  preparation.postSendClearedLabels = [];
  preparation.attachedField = "Resume";
  preparation.attachmentFieldKey = undefined;
  preparation.observedFieldKeys = undefined;
  preparation.recordAttachmentIdentity = false;
  preparation.usageCalls = null;
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it.each(["queued", "filling", "final_veto"] as const)(
  "Send keeps its queued mode when the default changes at %s",
  async (phase) => {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    f.authorizeSending.mockImplementation(async ({ artifact, application }) => {
      const envelope = {
        ...sendEnvelope(application.jobId, artifact.sha256!),
        mode: "autonomous_submit" as const,
      };
      await guards.commitApplicationAuthorityEnvelope({
        envelope,
        expectedRevision: null,
      });
      return envelope;
    });
    const observation = {
      identity: { id: "mode-form", revision: 1, digest: "a".repeat(64) },
      page: { origin: "https://replica.test", safePath: "/jobs/0" },
      complete: true,
      controls: [
        {
          identity: { ref: "final-control-0", signature: "c".repeat(64) },
          ordinal: 0,
          kind: "button" as const,
          label: "Submit Application",
          formIndex: -1,
          action: { origin: "https://replica.test", safePath: "/jobs/0" },
        },
      ],
    };
    const action = vi.fn<
      NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
    >(async (_source, input) => {
      if (phase === "final_veto")
        f.seed.settings.applicationAutomationMode = "confirm_before_submit";
      expect(
        await input.veto({ observation, control: observation.controls[0]! }),
      ).toBe(true);
      return {
        outcome: "submitted",
        reason: "employer_confirmation",
        observation,
        control: observation.controls[0]!,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [],
        },
        confirmation: {
          observedAt: new Date().toISOString(),
          destination: observation.page,
          summary: "Application received.",
        },
      };
    });
    Object.assign(f.browser, {
      observeApplicationForm: () => Promise.resolve(observation),
      executeExactlyOneFinalAction: action,
    });
    f.browser.readApplicationPageBinding.mockResolvedValue({
      ...f.personPage,
      bodyText: "Completed form",
      actions: [
        {
          ref: "a0",
          index: 0,
          label: "Submit Application",
          visible: true,
          disabled: false,
        },
      ],
    });
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    if (phase === "queued")
      f.seed.settings.applicationAutomationMode = "confirm_before_submit";
    await f.service.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    if (phase === "filling")
      f.seed.settings.applicationAutomationMode = "confirm_before_submit";
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe(
        "submitted",
      ),
    );
    expect(action).toHaveBeenCalledOnce();
    expect(f.applications.listApplications().rows[0]?.mode).toBe(
      "autonomous_submit",
    );
    expect(f.onError).not.toHaveBeenCalled();
  },
);

it.each([
  { level: "tailored" as const, approve: false, by: "never approved" },
  { level: "tailored" as const, approve: true, by: "approved" },
  { level: "aggressive" as const, approve: true, by: "approved" },
])(
  "Send for me applies with a $level resume the person $by and records the file that went",
  async ({ level, approve }) => {
    const f = await setup(1, undefined, {
      draft: { level, approve },
    });
    const [id] = f.ids as [number];
    expect(f.jobs.getJob(id)?.stage).toBe(approve ? "resume" : "shortlisted");
    const approvedAt = f.resumes.get(id)!.approvedAt;
    expect(approvedAt === null).toBe(!approve);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    f.authorizeSending.mockImplementation(async ({ artifact, application }) => {
      const envelope = {
        ...sendEnvelope(application.jobId, artifact.sha256!),
        mode: "autonomous_submit" as const,
      };
      await guards.commitApplicationAuthorityEnvelope({
        envelope,
        expectedRevision: null,
      });
      return envelope;
    });
    const observation = {
      identity: { id: "draft-form", revision: 1, digest: "a".repeat(64) },
      page: { origin: "https://replica.test", safePath: "/jobs/0" },
      complete: true,
      controls: [
        {
          identity: { ref: "final-control-0", signature: "c".repeat(64) },
          ordinal: 0,
          kind: "button" as const,
          label: "Submit Application",
          formIndex: -1,
          action: { origin: "https://replica.test", safePath: "/jobs/0" },
        },
      ],
    };
    const action = vi.fn<
      NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
    >(async (_source, input) => {
      expect(
        await input.veto({ observation, control: observation.controls[0]! }),
      ).toBe(true);
      return {
        outcome: "submitted",
        reason: "employer_confirmation",
        observation,
        control: observation.controls[0]!,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [],
        },
        confirmation: {
          observedAt: new Date().toISOString(),
          destination: observation.page,
          summary: "Application received.",
        },
      };
    });
    Object.assign(f.browser, {
      observeApplicationForm: () => Promise.resolve(observation),
      executeExactlyOneFinalAction: action,
    });
    f.browser.readApplicationPageBinding.mockResolvedValue({
      ...f.personPage,
      bodyText: "Completed form",
      actions: [
        {
          ref: "a0",
          index: 0,
          label: "Submit Application",
          visible: true,
          disabled: false,
        },
      ],
    });
    // The screen's single Apply: the job by id, from whichever tab it is in.
    expect(
      f.applications.applyJobs(
        { selection: { ids: [id] } },
        "autonomous_submit",
      ),
    ).toMatchObject({ queued: 1, unchanged: 0, notReady: 0 });
    await f.service.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const attached = f.execute.mock.calls[0]![1].resumeArtifact;
    expect(attached).toMatchObject({
      jobId: String(id),
      source: "tailored_export",
      filePath: f.pdfPath,
      sha256: f.pdfSha256,
      level,
      approvedAt,
      exportArtifactId: approve
        ? `job_resume:${id}:${approvedAt}:${f.pdfSha256}`
        : `job_resume_draft:${id}:${f.pdfSha256}`,
    });
    // An approved resume sends the PDF made at approval; an unapproved non-aggressive
    // resume is rendered from its words for this application.
    expect(f.renderResumeArtifact).toHaveBeenCalledTimes(approve ? 0 : 1);
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe(
        "submitted",
      ),
    );
    expect(action).toHaveBeenCalledOnce();
    const rows = f.applications.listApplications().rows;
    expect(rows).toHaveLength(1);
    expect(f.applications.getResumeArtifact(rows[0]!.id)).toEqual(attached);
    expect(f.jobs.getJob(id)?.stage).toBe("applied");
    expect(f.onError).not.toHaveBeenCalled();
  },
);

it("Send for me refuses an Aggressive resume the person never approved until they approve that exact draft", async () => {
  const f = await setup(1, undefined, {
    draft: { level: "aggressive", approve: false },
  });
  const [id] = f.ids as [number];
  expect(f.jobs.getJob(id)?.stage).toBe("shortlisted");
  expect(f.resumes.get(id)?.approvedAt).toBeNull();
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  const skipped = f.applications.applyJobs(
    { selection: { ids: [id] } },
    "autonomous_submit",
  );
  expect(skipped).toMatchObject({
    queued: 0,
    unchanged: 0,
    notReady: 1,
    skipped: [
      expect.objectContaining({
        jobId: id,
        reason: "resume_approval_required",
      }),
    ],
  });
  await f.service.start();
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.renderResumeArtifact).not.toHaveBeenCalled();
  expect(f.applications.listApplications().rows).toHaveLength(0);
  expect(f.onError).not.toHaveBeenCalled();
});

it.each(["queued", "filling", "ready"] as const)(
  "Fill keeps its queued mode when the default changes at %s",
  async (phase) => {
    const f = await setup(1);
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "confirm_before_submit",
    );
    if (phase === "queued")
      f.seed.settings.applicationAutomationMode = "autonomous_submit";
    await f.service.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    if (phase === "filling")
      f.seed.settings.applicationAutomationMode = "autonomous_submit";
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
    );
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    expect(f.applications.listApplications().rows[0]?.mode).toBe(
      "confirm_before_submit",
    );
    expect(f.authorizeSending).not.toHaveBeenCalled();
  },
);

it("a Send for me form that could not be confirmed ready says why, keeps Send, and the person's Send goes out once", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  let envelope: ReturnType<typeof sendEnvelope> | null = null;
  f.authorizeSending.mockImplementation(async ({ artifact, application }) => {
    if (envelope) return envelope;
    envelope = {
      ...sendEnvelope(application.jobId, artifact.sha256!),
      mode: "autonomous_submit" as const,
    };
    await guards.commitApplicationAuthorityEnvelope({
      envelope,
      expectedRevision: null,
    });
    return envelope;
  });
  const observation = {
    identity: { id: "short-form", revision: 1, digest: "a".repeat(64) },
    page: { origin: "https://replica.test", safePath: "/jobs/0" },
    complete: true,
    controls: [
      {
        identity: { ref: "final-control-0", signature: "c".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Submit Application",
        formIndex: -1,
        action: { origin: "https://replica.test", safePath: "/jobs/0" },
      },
    ],
  };
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    expect(
      await input.veto({ observation, control: observation.controls[0]! }),
    ).toBe(true);
    return {
      outcome: "submitted",
      reason: "employer_confirmation",
      observation,
      control: observation.controls[0]!,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [],
      },
      confirmation: {
        observedAt: new Date().toISOString(),
        destination: observation.page,
        summary: "Application received.",
      },
    };
  });
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });
  f.browser.readApplicationPageBinding.mockResolvedValue({
    ...f.personPage,
    bodyText: "Completed form",
    actions: [
      {
        ref: "a0",
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
      },
    ],
  });
  preparation.notReadyToSend = true;
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(f.execute.mock.calls[0]![1]).toMatchObject({
    submitAuthorized: true,
    applyAutomationMode: "autonomous_submit",
  });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  expect(action).not.toHaveBeenCalled();
  expect(row).toMatchObject({
    mode: "autonomous_submit",
    error: "The model finished without sending: Filled form",
  });
  // Its page is still open: Open shows it, with no refill and no new mode.
  f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
  expect((await f.service.open(row.id)).opened).toBe(true);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.applications.getApplication(row.id)).toMatchObject({
    state: "ready",
    mode: "autonomous_submit",
  });
  // The person's Send starts the model on the retained page as Send for me;
  // its send goes out once and a second press sends nothing.
  preparation.notReadyToSend = false;
  vi.mocked(traceEvent).mockClear();
  const sent = f.service.sendPrepared(row.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]![1]).toMatchObject({
    applyAutomationMode: "autonomous_submit",
  });
  expect(f.execute.mock.calls[1]![1].instructions).toContain(
    PERSON_SEND_INSTRUCTION,
  );
  expect(await f.service.sendPrepared(row.id)).toBe(false);
  f.releases.shift()!();
  expect(await sent).toBe(true);
  expect(await f.service.sendPrepared(row.id)).toBe(false);
  expect(f.execute).toHaveBeenCalledTimes(2);
  expect(action).toHaveBeenCalledOnce();
  expect(f.applications.getApplication(row.id)?.state).toBe("submitted");
  expect(f.onError).not.toHaveBeenCalled();
  // Each press on the live item is the person's own action in the run
  // trace, under the form they reviewed and the attempt that sends it; a
  // press while it sends starts nothing.
  const presses = vi
    .mocked(traceEvent)
    .mock.calls.filter(
      ([event, detail]) =>
        event === "operator_action" && detail.action === "send_application",
    )
    .map(([, detail]) => detail);
  expect(presses).toEqual([
    expect.objectContaining({
      source: "person",
      applicationKeys: [
        `application_${row.id}_attempt_${row.attempt}`,
        `application_${row.id}_attempt_${row.attempt + 1}`,
      ],
      outcome: "ok",
    }),
    expect.objectContaining({
      source: "person",
      applicationKeys: [`application_${row.id}_attempt_${row.attempt + 1}`],
      outcome: "no new send",
    }),
  ]);
});

it("the person's Send on a Fill in for me form whose page is gone hands the model the reviewed answers, and a repeated sidebar call ID starts nothing", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.answers = [
    {
      question: "Full name",
      answer: "Alex Synthetic",
      source: "Profile",
      written: false,
      groundedIn: [],
    },
  ];
  preparation.notReadyToSend = false;
  f.applications.applyJobs(
    { selection: { ids: f.ids } },
    "confirm_before_submit",
  );
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(f.execute.mock.calls[0]![1]).toMatchObject({
    applyAutomationMode: "confirm_before_submit",
  });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  const observation = {
    identity: { id: "form", revision: 1, digest: "a".repeat(64) },
    page: { origin: "https://replica.test", safePath: "/jobs/0" },
    complete: true,
    controls: [
      {
        identity: { ref: "final-control-0", signature: "c".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Apply now",
        formIndex: -1,
        action: { origin: "https://replica.test", safePath: "/jobs/0" },
      },
    ],
  };
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(() =>
    Promise.resolve({
      outcome: "outcome_uncertain",
      reason: "action_issued",
      observation,
      control: observation.controls[0]!,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [],
      },
    }),
  );
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });
  // The tab was closed: no earlier attempt still holds a page.
  Object.assign(f.browser, {
    hasApplicationPageBinding: () => Promise.resolve(false),
  });
  const sent = f.service.sendPrepared(row.id, "sidebar-call-1");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]![1]).toMatchObject({
    applyAutomationMode: "autonomous_submit",
  });
  expect(preparation.replays.at(-1)).toMatchObject({
    answers: [expect.objectContaining({ answer: "Alex Synthetic" })],
  });
  f.releases.shift()!();
  expect(await sent).toBe(false);
  expect(f.applications.getApplication(row.id)?.state).toBe("uncertain");
  // The same sidebar call again starts no run and presses nothing.
  expect(await f.service.sendPrepared(row.id, "sidebar-call-1")).toBe(false);
  expect(f.execute).toHaveBeenCalledTimes(2);
  expect(action).toHaveBeenCalledOnce();
  expect(await guards.listSubmissionArmedMarkers()).toHaveLength(1);
  expect(f.onError).not.toHaveBeenCalled();
});

it("an email apply link starts on the listing and gives the model the email", async () => {
  const f = await setup(1, undefined, {
    applyUrl:
      "mailto:jobs@replica.test?subject=Engineer%200%20application&body=Hello%20Replica",
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const input = f.execute.mock.calls[0]![1];
  // No tab opens a mailto: link; the run opens on the listing.
  expect(input.job.canonicalUrl).toBe("https://replica.test/jobs/0");
  expect(input.job.applicationUrl).toBeNull();
  expect(input.startingUrl).toBeUndefined();
  const email = input.instructions?.find((line) =>
    line.includes("applied to by email"),
  );
  expect(email).toContain("an email to jobs@replica.test");
  expect(email).toContain('the subject "Engineer 0 application"');
  expect(email).toContain('"Hello Replica"');
  expect(email).toContain("https://replica.test/jobs/0");
  const row = f.applications.listApplications().rows[0]!;
  expect(f.applications.originsForApplications([row.id])).toEqual([
    "https://replica.test",
  ]);
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("ready"),
  );
  expect(f.onError).not.toHaveBeenCalled();
  // Open shows the listing too, never the mailto: link.
  expect(await f.service.open(row.id)).toMatchObject({
    opened: true,
  });
  expect(f.browser.openSession).toHaveBeenLastCalledWith("target_site", {
    targetUrl: "https://replica.test/jobs/0",
  });
});

async function setup(
  count: number,
  concurrency?: number,
  options: {
    onDisk?: boolean;
    locations?: string[];
    /** A written resume at this level instead of an approved Original. */
    draft?: { level: ResumeLevel; approve: boolean };
    /** The listings' own apply link, such as an email address. */
    applyUrl?: string;
    /** Keep all jobs on the same scheduler site key instead of distinct board paths. */
    sameSite?: boolean;
  } = {},
) {
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-apply-"));
  const imported = path.join(directory, "imported.txt");
  await writeFile(imported, "Synthetic imported resume");
  const pdfPath = path.join(directory, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic imported resume");
  await writeFile(pdfPath, pdfBytes);
  const dbPath = options.onDisk
    ? path.join(directory, "job-finder.sqlite")
    : ":memory:";
  const jobs = openJobStore(dbPath);
  const resumes = createResumeStore(jobs);
  const applications = createApplicationStore(jobs);
  const seed = createSeed();
  seed.profile.baseResume.storagePath = imported;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update("Synthetic imported resume")
    .digest("hex");
  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from(
      { length: count },
      (_, i): FoundJob => ({
        title: `Engineer ${i}`,
        company: "Replica",
        location: options.locations?.[i] ?? "Remote",
        workModes: ["remote"],
        url:
          options.sameSite || i === 0
            ? `https://replica.test/jobs/${i}`
            : `https://replica.test/site-${i}/jobs/${i}`,
        applyUrl: options.applyUrl ?? null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: String(i),
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic posting",
      }),
    ),
  }).added;
  jobs.setStage(ids, "shortlisted");
  const pdfSha256 = createHash("sha256").update(pdfBytes).digest("hex");
  for (const id of ids) {
    if (options.draft) {
      resumes.startWriting(id, options.draft.level);
      resumes.finishWriting(id, {
        ...seedResumeDraft({
          profile: seed.profile,
          job: seed.savedJobs[0]!,
          templateId: "classic_ats",
        }),
        writerVersion: RESUME_WRITER_VERSION,
      });
      if (options.draft.approve) resumes.approve(id, pdfPath, pdfSha256);
      continue;
    }
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
    resumes.approve(id, null);
  }
  const releases: ((result?: ApplyExecutionResult) => void)[] = [];
  const execute = vi.fn<
    NonNullable<BrowserSessionRuntime["executeApplicationFlow"]>
  >(
    (_source, _input, options) =>
      new Promise((resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new Error("Stopped")),
          { once: true },
        );
        releases.push((result = ready()) => resolve(result));
      }),
  );
  const personPage: RawApplyPage = {
    url: "https://replica.test/jobs/0",
    title: "Thanks",
    bodyText: "Thank you for applying. Your application has been received.",
    headings: [],
    controls: [],
    actions: [],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: false,
  };
  const browser = {
    executeApplicationFlow: execute,
    openSession: vi.fn(() => Promise.resolve({})),
    focusApplicationPageBinding: vi.fn(() => Promise.resolve(false)),
    focusRetainedApplicationPage: vi.fn<
      (source: string, key: string) => Promise<boolean>
    >(() => Promise.resolve(false)),
    readApplicationPageBinding: vi.fn<
      (source: string, key: string) => Promise<RawApplyPage | null>
    >(() => Promise.resolve(null)),
    reloadApplicationPageBinding: vi.fn<
      (source: string, key: string, applicationUrl?: string) => Promise<void>
    >(() => Promise.resolve()),
    transferApplicationPageBinding: vi.fn<
      (source: string, oldKey: string, nextKey: string) => Promise<boolean>
    >(() => Promise.resolve(true)),
    handApplicationPageToPerson: vi.fn<
      NonNullable<BrowserSessionRuntime["handApplicationPageToPerson"]>
    >(() => Promise.resolve()),
    releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
    readApplicationPageWithPerson: vi.fn<
      NonNullable<BrowserSessionRuntime["readApplicationPageWithPerson"]>
    >(() => Promise.resolve(null as RawApplyPage | null)),
  };
  const authorizeSending = vi.fn<ApplicationServiceDeps["authorizeSending"]>(
    () => Promise.resolve(null),
  );
  const onError = vi.fn();
  const authorityRepository = {
    recoverArmedSubmissionAttempts: vi.fn(() =>
      Promise.resolve({ recovered: 0 }),
    ),
    listSubmissionOutcomeRecords: vi.fn(() => Promise.resolve([])),
    getSubmissionIdempotencyRecord: vi.fn(() => Promise.resolve(null)),
  } as unknown as ApplicationServiceDeps["authorityRepository"];
  const onPersonSent = vi.fn();
  const renderResumeArtifact = vi.fn(() =>
    Promise.resolve({
      fileName: "resume.pdf",
      storagePath: pdfPath,
      format: "pdf",
      sha256: pdfSha256,
    }),
  );
  const deps: ApplicationServiceDeps = {
    jobs,
    applications,
    browser: browser as unknown as BrowserSessionRuntime,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      renderResumeArtifact,
    } as unknown as ApplicationServiceDeps["documentManager"],
    authorityRepository,
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    authorizeSending,
    ...(concurrency === undefined ? {} : { concurrency }),
    onError,
    onPersonSent,
  };
  const service = createApplicationService(deps);
  cleanups.push(async () => {
    service.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      jobs.close();
    } catch {
      // A restart test closed it already.
    }
    await rm(directory, { recursive: true, force: true });
  });
  return {
    service,
    applications,
    jobs,
    dbPath,
    ids,
    imported,
    pdfPath,
    pdfSha256,
    renderResumeArtifact,
    resumes,
    seed,
    browser,
    execute,
    releases,
    authorizeSending,
    onError,
    personPage,
    onPersonSent,
    deps,
  };
}

it.each(["confirm_before_submit", "autonomous_submit"] as const)(
  "Open only shows a retained page or opens its URL, preserving %s state and attempts",
  async (mode) => {
    const f = await setup(1);
    preparation.notReadyToSend = true;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } }, mode);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
    );
    f.service.stop();
    const row = f.applications.listApplications().rows[0]!;
    const authorized = f.authorizeSending.mock.calls.length;
    for (const state of [
      "ready",
      "needs_you",
      "stopped",
      "failed",
      "uncertain",
      "submitted",
      "queued",
      "running",
    ] as const) {
      f.jobs
        .sql("UPDATE applications SET state=? WHERE id=?")
        .run(state, row.id);
      const before = f.applications.getApplication(row.id);
      f.browser.focusRetainedApplicationPage.mockResolvedValueOnce(true);
      expect(await f.service.open(row.id)).toEqual({
        opened: true,
        retained: true,
      });
      expect(await f.service.open(row.id)).toEqual({
        opened: true,
        retained: false,
      });
      expect(f.applications.getApplication(row.id)).toEqual(before);
    }
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.authorizeSending).toHaveBeenCalledTimes(authorized);
    expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
    expect(f.browser.focusApplicationPageBinding).not.toHaveBeenCalled();
    expect(f.browser.openSession).toHaveBeenCalledTimes(8);
    expect(f.browser.openSession).toHaveBeenLastCalledWith("target_site", {
      targetUrl: f.jobs.getJob(row.jobId)!.url,
    });
  },
);

it("stores one grouped Needs you answer and gives the continuation its field context", async () => {
  const f = await setup(1);
  preparation.givenAnswers.length = 0;
  const prompt =
    "What is the start date of your current study program? (DD/MM/YYYY)";
  const description =
    "Current study program start date — Day\nCurrent study program start date — Month\nCurrent study program start date — Year";
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "group_study_start",
          prompt,
          description,
          kind: "other",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const task = f.applications.needsYou.list().rows[0]!;
  expect(task).toMatchObject({ prompt, input: "text" });
  f.applications.needsYou.answer({
    id: task.id,
    answer: "07/10/2024",
    remember: false,
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const recorded = preparation.givenAnswers[1]?.find(
    (answer) => answer.question === prompt,
  );
  expect(recorded).toMatchObject({
    answer: "07/10/2024",
    context: { formContext: description },
  });
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  expect(f.applications.needsYou.list().total).toBe(0);
});

it("gives only the selected retry and its letter writer a scoped answer absent from execution history", async () => {
  const f = await setup(2, 1);
  preparation.notReadyToSend = true;
  const letters: string[] = [];
  f.deps.aiClient.chatWithTools = (messages) => {
    letters.push(JSON.stringify(messages));
    return Promise.resolve({ content: "Synthetic letter" });
  };
  const memory = f.applications.needsYou;
  f.applications.applyJobs({ selection: { ids: f.ids } });
  const one = f.applications.claimNext()!;
  const two = f.applications.claimNext()!;
  for (const row of [one, two])
    memory.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "notice",
      key: "notice",
      scope: {},
      kind: "question",
      input: "text",
      options: [],
      prompt: "How soon can you start?",
      factKey: "notice_period",
    });
  const taskIds = memory.triage().answerOnce[0]!.taskIds;
  const save = (id: number, answer: string) =>
    memory.answerGroup({
      taskIds,
      applicationIds: [id],
      answer,
      answerScope: "employer",
    });
  const check = async (id: number, answer: string, absent: string) => {
    const fact = {
      answer,
      context: { siteOrigin: "" },
      applicationScope: {
        applicationRecordId: `application_${id}`,
      },
    };
    expect(preparation.earlierQuestionAnswers).toEqual([]);
    expect(preparation.givenAnswers.at(-1)).toMatchObject([fact]);
    expect(await preparation.readAnswers!([])).toMatchObject([fact]);
    const writer = preparation.letters!;
    await writer.writeLetter({
      preference: writer.preference,
      purpose: "cover_letter",
      groundedIn: [],
      language: null,
      priorText: null,
      prompt: "Write the letter",
    });
    expect(letters.at(-1)).toContain(answer);
    expect(letters.at(-1)).not.toContain(absent);
    f.releases.shift()!(ready());
    await vi.waitFor(() =>
      expect(f.applications.getApplication(id)?.state).toBe("ready"),
    );
  };
  save(one.id, "May 15");
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  await check(one.id, "May 15", "June 17");
  save(two.id, "June 17");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  await check(two.id, "June 17", "May 15");
  expect(f.onError).not.toHaveBeenCalled();
});

it.each(["explicit", "concurrent"] as const)(
  "shares a pending question across two postings (%s) and resumes both with one answer",
  async (sharing) => {
    const f = await setup(2, 2);
    preparation.notReadyToSend = true;
    preparation.givenAnswers.length = 0;
    const prompt = "Are you comfortable doing an unassisted coding interview?";
    const phrasedDifferently = "Would you do a coding interview without help?";
    const paused = (
      id: string,
      wording: string,
      existingQuestionId?: number,
      textField = false,
    ) =>
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "paused",
        questions: [
          {
            id,
            prompt: wording,
            existingQuestionId,
            answerControlType: textField ? "text" : "radio",
            answerOptions: textField ? [] : ["Yes", "No"],
            detectedAt: new Date().toISOString(),
          },
        ],
      });
    const queue = (ids: number[]) =>
      f.applications.applyJobs({ selection: { ids } }, "autonomous_submit");
    // Resume loading is asynchronous across jobs. Match each mocked browser
    // run to its application and attempt instead of assuming arrival order.
    type Run = {
      release: (result?: ApplyExecutionResult) => void;
      answers: (typeof preparation.givenAnswers)[number];
    };
    const started = new Map<
      string,
      {
        resolve: (run: Run) => void;
        promise: Promise<Run>;
      }
    >();
    const runFor = (key: string) => {
      let run = started.get(key);
      if (!run) {
        let resolve!: (run: Run) => void;
        const promise = new Promise<Run>((ready) => {
          resolve = ready;
        });
        run = { resolve, promise };
        started.set(key, run);
      }
      return run;
    };
    const execute = f.execute.getMockImplementation()!;
    f.execute.mockImplementation((...args) => {
      const result = execute(...args);
      runFor(args[1].idempotencyKey!).resolve({
        release: f.releases.pop()!,
        answers: preparation.givenAnswers.at(-1)!,
      });
      return result;
    });
    const reachedBrowser = (jobId: number, attempt: number) => {
      const [row] = f.applications.forJobs([jobId]);
      return runFor(applicationIdentity(row!.id, attempt).resultId).promise;
    };
    const waitForStore = (check: () => boolean) =>
      check()
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const unsubscribe = f.jobs.onChange(() => {
              if (!check()) return;
              unsubscribe();
              resolve();
            });
          });
    const firstJob = f.ids[0]!;
    const secondJob = f.ids[1]!;
    await f.service.start();
    if (sharing === "concurrent") {
      queue(f.ids);
      await Promise.all([
        reachedBrowser(firstJob, 1),
        reachedBrowser(secondJob, 1),
      ]);
      expect(preparation.openNeedsYouQuestions).toEqual([]);
    } else {
      queue([firstJob]);
    }
    (await reachedBrowser(firstJob, 1)).release(
      paused("interview-a", prompt, undefined, sharing === "concurrent"),
    );
    await waitForStore(() => f.applications.needsYou.list().total === 1);
    const task = f.applications.needsYou.list().rows[0]!;
    if (sharing === "explicit") {
      queue([secondJob]);
      await reachedBrowser(secondJob, 1);
      expect(preparation.openNeedsYouQuestions).toMatchObject([
        {
          id: task.id,
          prompt,
          input: "boolean",
          applications: [{ jobId: f.ids[0] }],
        },
      ]);
    }
    const secondPrompt = sharing === "explicit" ? phrasedDifferently : prompt;
    (await reachedBrowser(secondJob, 1)).release(
      paused(
        "interview-b",
        secondPrompt,
        sharing === "explicit" ? task.id : undefined,
      ),
    );
    await waitForStore(
      () => f.applications.needsYou.details(task.id)?.applications.length === 2,
    );
    expect(f.applications.needsYou.list().total).toBe(1);
    const [first, second] = f.applications.forJobs(f.ids);
    const answer = { id: task.id, answer: "Yes", remember: false };
    expect(f.applications.needsYou.answer(answer)).toEqual({
      resolved: true,
      queued: 2,
    });
    expect(f.applications.needsYou.answer(answer)).toEqual({
      resolved: false,
      queued: 0,
    });
    expect(
      f.applications.needsYou.fieldAnswer(first!.id, "interview-a")?.answer,
    ).toBe("Yes");
    expect(
      f.applications.needsYou.fieldAnswer(second!.id, "interview-b")?.answer,
    ).toBe("Yes");
    const resumed = await Promise.all([
      reachedBrowser(firstJob, 2),
      reachedBrowser(secondJob, 2),
    ]);
    expect(f.execute).toHaveBeenCalledTimes(4);
    expect(resumed.map(({ answers }) => answers)).toEqual([
      [expect.objectContaining({ question: prompt, answer: "Yes" })],
      [expect.objectContaining({ question: secondPrompt, answer: "Yes" })],
    ]);
    for (const { release } of resumed) release();
    await waitForStore(() =>
      f.applications.forJobs(f.ids).every(({ state }) => state === "ready"),
    );
    expect(f.applications.forJobs(f.ids)).toEqual([
      expect.objectContaining({
        jobId: f.ids[0],
        state: "ready",
        attempt: 2,
      }),
      expect.objectContaining({
        jobId: f.ids[1],
        state: "ready",
        attempt: 2,
      }),
    ]);
    expect(f.applications.needsYou.list().total).toBe(0);
    expect(f.onError).not.toHaveBeenCalled();
  },
);

it("applies the model's consolidation choice and resumes all linked applications from one answer", async () => {
  const f = await setup(4, 4);
  preparation.notReadyToSend = true;
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  const pending = [
    "Could you do a coding exercise without AI?",
    "Can you live code without assistance?",
    "Would you take an unassisted programming assessment?",
  ].map((prompt, index) => {
    const row = f.applications.claimNext()!;
    const result = f.applications.needsYou.request(
      {
        applicationId: row.id,
        attempt: row.attempt,
        fieldKey: `coding-${index}`,
        key: `legacy-coding-${index}`,
        kind: "question",
        input: "boolean",
        prompt,
        options: ["Yes", "No"],
        scope: { siteOrigin: "https://replica.test" },
      },
      { reuseAnswers: false },
    );
    if (result.status !== "needs_you")
      throw new Error("Expected a legacy card.");
    return result.task.id;
  });
  const [existingQuestionId, ...consolidateQuestionIds] = pending;
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(preparation.openNeedsYouQuestions?.map(({ id }) => id)).toEqual(
    pending,
  );
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "interview-format",
          prompt: "Are you comfortable coding live without AI?",
          existingQuestionId,
          consolidateQuestionIds,
          answerControlType: "radio",
          answerOptions: ["Yes", "No"],
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => {
    expect(f.applications.needsYou.list().total).toBe(1);
    expect(
      f.applications.needsYou.details(existingQuestionId!)?.applications,
    ).toHaveLength(4);
  });
  expect(
    f.applications.needsYou.answer({
      id: existingQuestionId!,
      answer: "Yes",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 4 });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(5));
  while (f.releases.length) f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.forJobs(f.ids).map(({ state }) => state)).toEqual([
      "ready",
      "ready",
      "ready",
      "ready",
    ]),
  );
  expect(f.onError).not.toHaveBeenCalled();
});

it("degrades safely on incompatible post-loop consolidation (app=298) and lands in needs_you with every required question intact", async () => {
  const f = await setup(3, 3);
  preparation.notReadyToSend = true;
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");

  // Seed existing open choice card (app 1) and open text card (app 2).
  const first = f.applications.claimNext()!;
  const choiceCard = f.applications.needsYou.request(
    {
      applicationId: first.id,
      attempt: first.attempt,
      fieldKey: "region-choice",
      key: "canonical-region-choice",
      kind: "question",
      input: "choice",
      prompt: "Which region can you work from?",
      options: ["EMEA", "Americas", "APAC"],
      scope: { siteOrigin: "https://replica.test" },
    },
    { reuseAnswers: false },
  );
  const second = f.applications.claimNext()!;
  const textCard = f.applications.needsYou.request(
    {
      applicationId: second.id,
      attempt: second.attempt,
      fieldKey: "location-text",
      key: "canonical-location-text",
      kind: "question",
      input: "text",
      prompt: "Where are you currently located?",
      options: [],
      scope: { siteOrigin: "https://replica.test" },
    },
    { reuseAnswers: false },
  );
  if (choiceCard.status !== "needs_you" || textCard.status !== "needs_you")
    throw new Error("Expected two seeded open cards.");

  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  // Third application emits two questions: a grouped text item pointing to the incompatible choice card + text card, plus another required question.
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "group_location_region",
          prompt: "Which region and city are you located in?",
          existingQuestionId: choiceCard.task.id,
          consolidateQuestionIds: [textCard.task.id],
          answerControlType: "text",
          answerOptions: [],
          detectedAt: new Date().toISOString(),
        },
        {
          id: "math_grade",
          prompt: "What was your high school mathematics grade?",
          answerControlType: "text",
          answerOptions: [],
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );

  const thirdJobId = f.ids[2]!;
  await vi.waitFor(() => {
    expect(f.applications.forJobs([thirdJobId])[0]?.state).toBe("needs_you");
  });
  const thirdApp = f.applications.forJobs([thirdJobId])[0]!;
  expect(f.applications.needsYou.openFactQuestions(thirdApp.id)).toHaveLength(
    2,
  );
  // Pre-existing incompatible choice card and open text card remain untouched and separate.
  expect(
    f.applications.needsYou.details(choiceCard.task.id)?.applications,
  ).toHaveLength(1);
  expect(
    f.applications.needsYou.details(textCard.task.id)?.applications,
  ).toHaveLength(1);
  expect(f.onError).not.toHaveBeenCalled();
});

it("handles a post-loop concurrent-close stale-ID race cleanly and rolls back atomically on unexpected batch failure", async () => {
  const f = await setup(3, 1);
  preparation.notReadyToSend = true;
  f.applications.applyJobs(
    { selection: { ids: [f.ids[0]!] } },
    "autonomous_submit",
  );

  // Seed two open text cards on app 1 before app 2 runs.
  const first = f.applications.claimNext()!;
  const openA = f.applications.needsYou.request(
    {
      applicationId: first.id,
      attempt: first.attempt,
      fieldKey: "start-a",
      key: "start-date-a",
      kind: "question",
      input: "text",
      prompt: "When can you start?",
      options: [],
      scope: { siteOrigin: "https://replica.test" },
    },
    { reuseAnswers: false },
  );
  const openB = f.applications.needsYou.request(
    {
      applicationId: first.id,
      attempt: first.attempt,
      fieldKey: "start-b",
      key: "start-date-b",
      kind: "question",
      input: "text",
      prompt: "What is your earliest start date?",
      options: [],
      scope: { siteOrigin: "https://replica.test" },
    },
    { reuseAnswers: false },
  );
  if (openA.status !== "needs_you" || openB.status !== "needs_you")
    throw new Error("Expected seeded open tasks.");

  await f.service.start();
  f.applications.applyJobs(
    { selection: { ids: [f.ids[1]!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));

  // Concurrently close openA (survivor) and openB BEFORE app 2 finishes!
  f.applications.needsYou.answer({
    id: openA.task.id,
    answer: "Immediately",
    remember: false,
  });
  f.applications.needsYou.answer({
    id: openB.task.id,
    answer: "Immediately",
    remember: false,
  });

  // Release app 2 with a 2-question pendingBatch referencing the now-closed IDs.
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "start_q",
          prompt: "Earliest available start date?",
          existingQuestionId: openA.task.id,
          consolidateQuestionIds: [openB.task.id],
          answerControlType: "text",
          answerOptions: [],
          detectedAt: new Date().toISOString(),
        },
        {
          id: "portfolio_q",
          prompt: "Share a link to your portfolio.",
          answerControlType: "text",
          answerOptions: [],
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );

  await vi.waitFor(() => {
    const app2 = f.applications.forJobs([f.ids[1]!])[0];
    expect(app2?.state).toBe("needs_you");
  });
  const app2 = f.applications.forJobs([f.ids[1]!])[0]!;
  expect(f.applications.needsYou.openFactQuestions(app2.id)).toHaveLength(2);
  expect(f.onError).not.toHaveBeenCalled();

  // Finish resumed app 1 so only app 3 runs next.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.forJobs([f.ids[0]!])[0]?.state).toBe("ready"),
  );

  // Atomic rollback check: if an unexpected error throws mid-batch on app 3,
  // zero partial needs_you cards remain linked to the failed row.
  f.applications.applyJobs(
    { selection: { ids: [f.ids[2]!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const originalRequest = f.applications.needsYou.request.bind(
    f.applications.needsYou,
  );
  let calls = 0;
  const spy = vi
    .spyOn(f.applications.needsYou, "request")
    .mockImplementation((input, opts) => {
      calls += 1;
      if (calls === 2)
        throw new Error("Simulated unexpected mid-batch failure");
      return originalRequest(input, opts);
    });
  try {
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "paused",
        questions: [
          {
            id: "atomic_q1",
            prompt: "First required question for atomic test?",
            answerControlType: "text",
            answerOptions: [],
            detectedAt: new Date().toISOString(),
          },
          {
            id: "atomic_q2",
            prompt: "Second required question for atomic test?",
            answerControlType: "text",
            answerOptions: [],
            detectedAt: new Date().toISOString(),
          },
        ],
      }),
    );

    await vi.waitFor(() => {
      expect(f.applications.forJobs([f.ids[2]!])[0]?.state).toBe("failed");
    });
    const app3 = f.applications.forJobs([f.ids[2]!])[0]!;
    expect(f.applications.needsYou.openFactQuestions(app3.id)).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

it("tells a continue on the same page which files the attempt before it attached", async () => {
  const f = await setup(1);
  preparation.earlierFiles.length = 0;
  preparation.recordAttachmentIdentity = true;
  const waiting = () =>
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "phone",
          prompt: "Phone",
          kind: "personal_info",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(waiting());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const original = f.execute.mock.calls[0]![1].resumeArtifact;
  const replacementPath = path.join(
    path.dirname(f.pdfPath),
    "retry",
    original.fileName,
  );
  const replacementBytes = Buffer.from("%PDF-1.4 Replacement resume");
  const replacementSha = createHash("sha256")
    .update(replacementBytes)
    .digest("hex");
  await mkdir(path.dirname(replacementPath));
  await writeFile(replacementPath, replacementBytes);
  f.seed.profile.baseResume.textContent = "Updated synthetic resume";
  f.renderResumeArtifact.mockResolvedValueOnce({
    fileName: original.fileName,
    storagePath: replacementPath,
    format: "pdf",
    sha256: replacementSha,
  });
  const answer = () =>
    f.applications.needsYou.answer({
      id: f.applications.needsYou.list().rows[0]!.id,
      answer: "+44 20 0000 0000",
      remember: false,
    });
  answer();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]![1].resumeArtifact).toMatchObject({
    fileName: original.fileName,
    sha256: replacementSha,
  });
  // A page that could not be kept starts fresh, with nothing carried.
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  const refused = waiting();
  refused.questions[0]!.askReason = {
    kind: "page_refused",
    check: "text_retention",
    detail: "The page cleared the phone after it was written.",
  };
  f.releases.shift()!(refused);
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  answer();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  expect(preparation.earlierFiles).toEqual([
    [],
    [
      {
        field: "Resume",
        label: "Resume",
        fileName: original.fileName,
        documentId: `document_resume_${original.id}`,
        savedSha256: original.sha256,
        retained: true,
      },
    ],
    [],
  ]);
});

it("a picker choice the person answered in Needs you is not refused again on the continue", async () => {
  const f = await setup(1);
  preparation.pickerTries.length = 0;
  const waitingOnCountry = (tried: string[]) =>
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "country",
          prompt: "What country are you based in?",
          kind: "location",
          answerControlType: "single_choice",
          detectedAt: new Date().toISOString(),
        },
      ],
      pickerAttempts: [
        {
          question: "what country are you based in",
          tried,
          notOffered: [],
          offeredOptions: [],
        },
      ],
    });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  // The run's choice was refused (the fence held the list back then).
  f.releases.shift()!(waitingOnCountry(["kosovo"]));
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  f.applications.needsYou.answer({
    id: f.applications.needsYou.list().rows[0]!.id,
    answer: "Kosovo",
    remember: false,
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  // The person said it is there: the continue may choose it again.
  expect(preparation.pickerTries).toEqual([[], []]);
});

it("passes the job's current site notes and learned Apply instructions to preparation", async () => {
  const f = await setup(1);
  const sites = createJobSitesStore(f.jobs);
  sites.add({ text: "https://replica.test/board" });
  const site = sites.list().rows[0]!;
  sites.update({
    id: site.id,
    label: "Renamed source",
    customInstructions: "Use the guest application.",
  });
  sites.record(site.id, {
    draftInstructionId: "site-draft",
    instructionStatus: "draft",
  });
  f.jobs
    .sql("UPDATE job_sightings SET source_id=? WHERE job_id=?")
    .run(String(site.id), f.ids[0]!);
  const readInputs = f.deps.readInputs.bind(f.deps);
  f.deps.readInputs = async () => ({
    ...(await readInputs()),
    sourceInstructionArtifacts: [
      SourceInstructionArtifactSchema.parse({
        id: "site-draft",
        targetId: String(site.id),
        status: "draft",
        createdAt: "2026-10-26T00:00:00.000Z",
        updatedAt: "2026-10-26T00:00:00.000Z",
        basedOnRunId: "synthetic-run",
        applyGuidance: ["Upload the resume before continuing."],
        versionInfo: {
          promptProfileVersion: "test",
          toolsetVersion: "test",
          adapterVersion: "test",
        },
      }),
    ],
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(f.execute.mock.calls[0]![1].instructions).toEqual([
    "Use the guest application.",
    "[Apply] Upload the resume before continuing.",
  ]);
  expect(f.execute.mock.calls[0]![1].listingDiscovery).toEqual({
    label: "Replica",
    url: "https://replica.test/jobs/0",
  });
  expect(f.execute.mock.calls[0]![1].job.canonicalUrl).toBe(
    "https://replica.test/jobs/0",
  );
});

it("shows Apply the matching board profile, even before review, while leaving a different board out", async () => {
  const f = await setup(1);
  const sites = createJobSitesStore(f.jobs);
  sites.add({text:"https://replica.test/board\nhttps://other.test/board"});
  const date="2026-12-14T00:00:00.000Z";
  for (const site of sites.list().rows) {
    sites.setSiteProfile(site.id,site.url,{
      status:"finished",startedAt:date,reportedAt:date,reviewedAt:null,
      intendedEmail:"selected@example.test",
      originalFileName:"Original.pdf",error:null,
      report:{account:"created",profile:"partial",resume:"uploaded",summary:site.label,updatedFields:["Resume"],remaining:["Years of experience"],profileUrl:null},
    });
    if (site.url==="https://replica.test/board")
      f.jobs.sql("UPDATE job_sightings SET source_id=? WHERE job_id=?").run(String(site.id),f.ids[0]!);
  }
  await f.service.start();
  f.applications.applyJobs({selection:{ids:f.ids}});
  await vi.waitFor(()=>expect(f.execute).toHaveBeenCalledOnce());
  const facts = f.execute.mock.calls[0]![1].instructions?.join(" ");
  expect(facts).toContain("https://replica.test/board");
  expect(facts).toContain("Original.pdf");
  expect(facts).toContain("selected@example.test");
  expect(facts).toContain("Years of experience");
  expect(facts).not.toContain("other.test");
  const board = sites.list().rows.find(site=>site.url==="https://replica.test/board")!;
  const other = sites.list().rows.find(site=>site.id!==board.id)!;
  const binding=preparation.siteProfile!;
  expect(binding.url).toBe(board.url);
  const report={...board.siteProfile!.report!,profile:"saved" as const,remaining:[],summary:"Employment recorded."};
  expect(binding.save(report)).toBe(true);
  expect(sites.get(board.id)?.siteProfile).toMatchObject({report,reportedDuring:"application",reviewedAt:null});
  expect(sites.get(other.id)?.siteProfile).toEqual(other.siteProfile);
  sites.update({id:board.id,url:"https://changed.test/"});
  expect(binding.save(report)).toBe(false);
  expect(sites.get(board.id)?.siteProfile).toBeUndefined();
});

it.each(["saved from an open page", "found on another board"] as const)(
  "a job %s still reuses the account site on the host where it applies",
  async (how) => {
    const f = await setup(1);
    const sites = createJobSitesStore(f.jobs);
    sites.add({ text: "https://replica.test/board\nhttps://aggregator.test/" });
    const board = sites.list().rows.find((site) => site.url === "https://replica.test/board")!;
    const aggregator = sites.list().rows.find((site) => site.id !== board.id)!;
    const date = "2026-12-14T00:00:00.000Z";
    sites.setSiteProfile(board.id, board.url, {
      status: "finished", startedAt: date, reportedAt: date, reviewedAt: date,
      intendedEmail: "selected@example.test", originalFileName: "Original.pdf", error: null,
      report: { account: "created", profile: "saved", resume: "uploaded", summary: "Board profile ready.", updatedFields: ["Phone"], remaining: [], profileUrl: "https://replica.test/board/me" },
    });
    sites.update({ id: aggregator.id, customInstructions: "Aggregator note for this person." });
    f.jobs
      .sql("UPDATE job_sightings SET source_id=? WHERE job_id=?")
      .run(how === "saved from an open page" ? "page:replica.test" : String(aggregator.id), f.ids[0]!);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const facts = f.execute.mock.calls[0]![1].instructions?.join(" ") ?? "";
    expect(facts).toContain("Board profile ready.");
    expect(facts).toContain("https://replica.test/board");
    if (how === "found on another board") expect(facts).toContain("Aggregator note for this person.");
    expect(preparation.siteProfile?.url).toBe(board.url);
    const report = { ...sites.get(board.id)!.siteProfile!.report!, summary: "Updated during Apply." };
    expect(preparation.siteProfile!.save(report)).toBe(true);
    expect(sites.get(board.id)?.siteProfile).toMatchObject({ report, reportedDuring: "application" });
    expect(sites.get(aggregator.id)?.siteProfile).toBeUndefined();
  },
);

it("keeps the sighting's historical source after its configured site URL changes", async () => {
  const f = await setup(1),
    sites = createJobSitesStore(f.jobs);
  sites.add({ text: "https://original-board.test/" });
  const source = sites.list().rows[0]!;
  f.jobs
    .sql(
      "UPDATE job_sightings SET source_id=?, url=?, source_label=? WHERE job_id=?",
    )
    .run(
      String(source.id),
      "https://original-board.test/jobs/1",
      "Original job board",
      f.ids[0]!,
    );
  sites.update({
    id: source.id,
    url: "https://different-board.test/",
    label: "Different source",
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(f.execute.mock.calls[0]![1].listingDiscovery).toEqual({
    label: "Original job board",
    url: "https://original-board.test/jobs/1",
  });
  expect(f.execute.mock.calls[0]![1].job.canonicalUrl).toBe(
    "https://replica.test/jobs/0",
  );
});

it.each(["paused", "failed"] as const)(
  "a %s preparation never restarts on the same saved answer, including after restart",
  async (state) => {
    const f = await setup(1);
    const question = ApplyExecutionResultSchema.parse({
      ...ready(),
      state,
      questions: [
        {
          id: "source",
          prompt: "My Information — How did you hear about this job? *",
          kind: "other",
          answerControlType: "single_choice",
          answerOptions: ["Job board", "Company website", "Referral", "Other"],
          detectedAt: new Date().toISOString(),
        },
      ],
    }).questions[0]!;
    const job = f.jobs.getJob(f.ids[0]!)!;
    const known = describeFormQuestion(question, job);
    f.applications.needsYou.remember({
      key: known.key,
      input: known.input,
      options: known.options,
      prompt: question.prompt,
      answer: "Job board",
      kind: "other",
      scope: {},
    });
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect((await preparation.readAnswers!([question]))[0]?.answer).toBe(
      "Job board",
    );
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state,
        questions: [question],
      }),
    );
    const expectedState = state === "paused" ? "needs_you" : "failed";
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe(
        expectedState,
      ),
    );
    if (state === "paused")
      expect(f.applications.needsYou.list().rows[0]?.scope.siteOrigin).toBe(
        "https://replica.test",
      );
    f.service.stop();
    const restarted = createApplicationService(f.deps);
    cleanups.unshift(() => restarted.stop());
    await restarted.start();
    expect(f.applications.listApplications().rows[0]?.state).toBe(
      expectedState,
    );
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.applications.needsYou.list().total).toBe(
      state === "paused" ? 1 : 0,
    );
  },
);

const rejectedUpload = () =>
  ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    questions: [
      {
        id: "upload_repair",
        prompt: "Resume — upload failed",
        kind: "resume",
        answerControlType: "file",
        detectedAt: new Date().toISOString(),
      },
    ],
  });

it("keeps one upload item per refused form, reopening or refilling it without sending", async () => {
  const f = await setup(2);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!(rejectedUpload());
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(2));
  const row = f.applications.forJobs([f.ids[0]!])[0]!;
  expect(row.state).toBe("needs_you");
  expect(f.browser.releaseApplicationPageBinding).not.toHaveBeenCalled();
  f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
  expect((await f.service.open(row.id)).opened).toBe(true);
  expect(f.browser.handApplicationPageToPerson).toHaveBeenCalled();
  f.browser.focusRetainedApplicationPage.mockResolvedValue(false);
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("ready"),
  );
  expect(f.applications.needsYou.list().total).toBe(1);
  expect(f.applications.getApplication(row.id)?.mode).toBe(row.mode);
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("keeps Send for me through an upload repair and drops the upload item when the form stops on another question", async () => {
  const f = await setup(1);
  preparation.notReadyToSend = true;
  f.deps.instructionMode = () => Promise.resolve("autonomous_submit");
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit", {
    conversationId: "send-with-upload",
    mode: "autonomous_submit",
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const row = f.applications.listApplications().rows[0]!;
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.applications.getApplication(row.id)?.mode).toBe("autonomous_submit");
  // The refill Open asked for never sends, so it asks for no send.
  expect(f.authorizeSending).toHaveBeenCalledTimes(2);
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "salary",
          prompt: "Annual salary expectation",
          kind: "salary_expectation",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(
      f.applications.needsYou.list().rows.map((task) => task.prompt),
    ).toEqual(["Annual salary expectation"]),
  );
  expect(f.applications.getApplication(row.id)?.state).toBe("needs_you");
});

it("drops the upload item once the person's page shows the file arrived, and finishes the form", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const file = {
    index: 0,
    tagName: "input",
    inputType: "file",
    role: "",
    id: "resume",
    name: "resume",
    label: "Resume",
    groupLabel: "",
    placeholder: "",
    autocomplete: "",
    required: true,
    invalid: false,
    validationMessage: "",
    disabled: false,
    readOnly: false,
    visible: true,
    value: "resume.pdf",
    checked: false,
    multiple: false,
    options: [],
    selectedOptionLabel: "",
  };
  const form = (nearby: string): RawApplyPage => ({
    ...f.personPage,
    title: "Apply",
    bodyText: "Apply",
    controls: [{ ...file, upload: { described: "", nearby, shown: false } }],
  });
  f.browser.readApplicationPageWithPerson.mockResolvedValue({
    ...form("Resume Upload rejected by server"),
    controls: form("Resume Upload rejected by server").controls.map(
      (control) => ({
        ...control,
        upload: {
          described: "",
          nearby: "Resume Upload rejected by server",
          shown: false,
          network: "rejected" as const,
        },
      }),
    ),
  });
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(f.applications.needsYou.list().total).toBe(1);
  f.browser.readApplicationPageWithPerson.mockResolvedValue(
    form("Resume resume.pdf"),
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2), {
    timeout: 5_000,
  });
  expect(f.applications.needsYou.list().total).toBe(0);
});

it("keeps the upload item while the person's page shows only another field's file confirmed", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const file = (id: string, label: string, value: string) => ({
    index: id === "resume" ? 0 : 1,
    tagName: "input",
    inputType: "file",
    role: "",
    id,
    name: id,
    label,
    groupLabel: "",
    placeholder: "",
    autocomplete: "",
    required: true,
    invalid: false,
    validationMessage: "",
    disabled: false,
    readOnly: false,
    visible: true,
    value,
    checked: false,
    multiple: false,
    options: [],
    selectedOptionLabel: "",
  });
  // The cover letter arrived; the resume input is still empty.
  f.browser.readApplicationPageWithPerson.mockResolvedValue({
    ...f.personPage,
    title: "Apply",
    bodyText: "Apply",
    controls: [
      {
        ...file("resume", "Resume", ""),
        upload: { described: "", nearby: "", shown: false },
      },
      {
        ...file("letter", "Cover letter", "letter.pdf"),
        upload: {
          described: "",
          nearby: "letter.pdf",
          shown: false,
          network: "accepted",
        },
      },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(
    f.applications.needsYou.list().rows.map((task) => task.prompt),
  ).toEqual(["Resume — upload failed"]);
  expect(f.execute).toHaveBeenCalledTimes(1);
});

it("refills with the person's word when they say the file is attached on the site", async () => {
  const f = await setup(1);
  preparation.uploadsConfirmed.length = 0;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const row = f.applications.listApplications().rows[0]!;
  // An earlier attempt cannot settle the item.
  expect(
    f.applications.needsYou.dropQuestion(
      row.id,
      row.attempt + 1,
      "upload_repair",
    ),
  ).toBe(false);
  const task = f.applications.needsYou.list().rows[0]!;
  f.applications.needsYou.answer({
    id: task.id,
    answer: UPLOAD_ATTACHED_ANSWER,
    remember: false,
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(preparation.uploadsConfirmed).toEqual([false, true]),
  );
  // The word lasts that one refill: the next refusal asks again, and the
  // attempt after it does not inherit the earlier confirmation.
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  expect(preparation.uploadsConfirmed).toEqual([false, true, false]);
});

it("never makes Ready or sends a form whose refused upload is still open, whatever a later run saw", async () => {
  const f = await setup(1);
  preparation.notReadyToSend = true;
  f.deps.instructionMode = () => Promise.resolve("autonomous_submit");
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit", {
    conversationId: "send-with-open-upload",
    mode: "autonomous_submit",
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const row = f.applications.listApplications().rows[0]!;
  // The rerun resumes past the file's step and reports the form ready.
  preparation.attachedField = null;
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(f.applications.needsYou.list().total).toBe(1);
  expect(f.applications.beginSubmission(row.id, row.attempt + 1)).toBe(false);
  expect(f.browser.handApplicationPageToPerson).not.toHaveBeenCalled();
});

it("keeps the upload item when a later run attaches a different field's file", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(rejectedUpload());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const row = f.applications.listApplications().rows[0]!;
  // The rerun settles the cover letter, not the refused resume.
  preparation.attachedField = "Cover letter";
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(
    f.applications.needsYou.list().rows.map((task) => task.prompt),
  ).toEqual(["Resume — upload failed"]);
});

it("keeps every shared file question's key, and scopes only the upload item to its job", () => {
  const resume = {
    prompt: "Resume",
    kind: "resume" as const,
    answerControlType: "file" as const,
    answerOptions: [],
  };
  const one = { id: 1, location: "Remote" };
  const two = { id: 2, location: "Remote" };
  expect(describeFormQuestion(resume, one).key).toBe(
    describeFormQuestion(resume, two).key,
  );
  const repair = { ...resume, id: "upload_repair" };
  expect(describeFormQuestion(repair, one).key).not.toBe(
    describeFormQuestion(repair, two).key,
  );
  // Two forms waiting on the same button are two items.
  const step = {
    id: "step_handover",
    prompt: 'Press "Save and continue" on the site, then continue',
    kind: "other" as const,
    answerControlType: "text" as const,
    answerOptions: [],
  };
  expect(describeFormQuestion(step, one).key).not.toBe(
    describeFormQuestion(step, two).key,
  );
  expect(describeFormQuestion(step, one).reusePrompt).toBe(false);
});

it("asks a checkbox group as select-all-that-apply, apart from a single choice", () => {
  const job = { id: 1, location: "Remote" };
  const days = {
    prompt: "Which days could you work on site?",
    kind: "other" as const,
    answerControlType: "multi_choice" as const,
    answerOptions: ["Monday", "Tuesday"],
  };
  const multi = describeFormQuestion(days, job);
  expect(multi).toMatchObject({
    input: "multi_choice",
    options: ["Monday", "Tuesday"],
  });
  const single = describeFormQuestion(
    { ...days, answerControlType: "single_choice" },
    job,
  );
  expect(single.input).toBe("choice");
  expect(single.key).not.toBe(multi.key);
  // A Yes/No checkbox group still takes a list.
  expect(
    describeFormQuestion({ ...days, answerOptions: ["Yes", "No"] }, job).input,
  ).toBe("multi_choice");
});

it("opens a restored Ready form without preparing or authorizing a send again", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();
  f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
  const row = f.applications.listApplications().rows[0]!;
  expect((await restarted.open(row.id)).opened).toBe(true);
  expect(f.applications.getApplication(row.id)?.state).toBe("ready");
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("restores an evicted Ready form by its exact attempt key with no preparation or send", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  const resultId = `application_${row.id}_attempt_${row.attempt}`;
  const getApplicationPageState = vi.fn(() =>
    Promise.resolve({ resultId, state: "reopenable", reason: null } as const),
  );
  const reopenApplicationPage = vi.fn<
    NonNullable<BrowserSessionRuntime["reopenApplicationPage"]>
  >(() => Promise.resolve({ resultId, state: "open" as const, reason: null }));
  const reopenedStep = {
    saved: { index: 4, total: 4 },
    current: { index: 1, total: 4 },
  };
  reopenApplicationPage.mockResolvedValueOnce({
    resultId, state: "open", reason: null, reopenedStep,
  });
  Object.assign(f.browser, { getApplicationPageState, reopenApplicationPage });
  f.browser.handApplicationPageToPerson.mockClear();
  const results = await Promise.all([
    f.service.open(row.id),
    f.service.open(row.id),
  ]);
  expect(results).toEqual(
    Array(2).fill({ opened: true, retained: true, reopenedStep }),
  );
  expect(getApplicationPageState).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    resultId,
  );
  expect(reopenApplicationPage).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    resultId,
  );
  expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    resultId,
  );
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(f.applications.getApplication(row.id)).toEqual(row);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("never presents a blank URL or hands off a changed, unavailable or superseded saved form", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  const resultId = `application_${row.id}_attempt_${row.attempt}`;
  const getApplicationPageState = vi.fn<
    NonNullable<BrowserSessionRuntime["getApplicationPageState"]>
  >(() => Promise.resolve({ resultId, state: "reopenable" as const, reason: null }));
  const reopenApplicationPage =
    vi.fn<NonNullable<BrowserSessionRuntime["reopenApplicationPage"]>>();
  Object.assign(f.browser, { getApplicationPageState, reopenApplicationPage });
  f.browser.handApplicationPageToPerson.mockClear();
  getApplicationPageState.mockResolvedValueOnce({
    resultId,
    state: "needs_preparing",
    reason: "attachment_unavailable",
  });
  await expect(f.service.open(row.id)).rejects.toThrow(/attachment/i);
  expect(reopenApplicationPage).not.toHaveBeenCalled();
  reopenApplicationPage.mockResolvedValueOnce({
    resultId,
    state: "needs_preparing",
    reason: "form_changed",
  });
  await expect(f.service.open(row.id)).rejects.toThrow(/form changed/i);
  reopenApplicationPage.mockResolvedValueOnce({
    resultId,
    state: "reopenable",
    reason: "reopen_failed",
  });
  await expect(f.service.open(row.id)).rejects.toThrow(/try opening it again/i);
  for (const reason of ["unsupported_form", "no_snapshot"] as const) {
    reopenApplicationPage.mockResolvedValueOnce({
      resultId,
      state: "needs_preparing",
      reason,
    });
    await expect(f.service.open(row.id)).rejects.toThrow(/prepare.*again/i);
  }
  reopenApplicationPage.mockResolvedValueOnce({
    resultId: "another_attempt",
    state: "open",
    reason: null,
  });
  expect(await f.service.open(row.id)).toEqual({
    opened: false,
    retained: false,
  });
  getApplicationPageState.mockResolvedValueOnce({
    resultId,
    state: "needs_preparing",
    reason: "unsupported_form",
  });
  await expect(f.service.open(row.id)).rejects.toThrow(/prepare.*again/i);
  reopenApplicationPage.mockImplementationOnce(() => {
    f.jobs
      .sql("UPDATE applications SET state='submitting' WHERE id=?")
      .run(row.id);
    return Promise.resolve({ resultId, state: "open" as const, reason: null });
  });
  expect(await f.service.open(row.id)).toEqual({
    opened: false,
    retained: false,
  });
  expect(f.browser.handApplicationPageToPerson).not.toHaveBeenCalled();
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("a failed retained-page focus opens the URL without a saved form or starting work", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  f.browser.focusRetainedApplicationPage.mockRejectedValueOnce(
    new Error("Page gone"),
  );
  Object.assign(f.browser, {
    getApplicationPageState: (_source: string, resultId: string) => Promise.resolve({
      resultId,
      state: "needs_preparing",
      reason: "no_snapshot",
    }),
    reopenApplicationPage: vi.fn(),
  });
  expect(await f.service.open(row.id)).toEqual({
    opened: true,
    retained: false,
  });
  expect(f.applications.getApplication(row.id)).toEqual(row);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("a database-backed refill carries the actual Google selection checkpoint into the next caller", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  preparation.activities.length = 0;
  const checkpoint = {
    id: "selected",
    at: "2026-11-03T06:00:00.000Z",
    label: "Google account selected",
    detail:
      "Selected Google account robin@example.test. Sign-in completion has not been verified.",
    state: "in_progress" as const,
    visualEvidence: [],
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!({ ...ready(), checkpoints: [checkpoint] });
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();
  const row = f.applications.listApplications().rows[0]!;
  expect(restarted.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.activities.at(-1)).toEqual([checkpoint]);
  f.releases.shift()!();
});

it("eligibility answer storage shares a country or identical unresolved location but rejects changed facts, different places and limited permits", async () => {
  const f = await setup(2);
  const question = {
    prompt: "Are you authorized to work here?",
    kind: "work_authorization" as const,
    answerControlType: "boolean" as const,
    answerOptions: ["Yes", "No"],
  };
  const profile = CandidateProfileSchema.parse({
    ...f.seed.profile,
    workEligibility: {
      authorizedWorkCountries: ["Germany"],
      requiresVisaSponsorship: false,
    },
  });
  const remember = (job: { id: number; location: string }, facts = profile) => {
    const descriptor = describeFormQuestion(question, job, facts);
    f.applications.needsYou.remember({
      key: descriptor.key,
      input: descriptor.input,
      options: descriptor.options,
      prompt: question.prompt,
      answer: "Yes",
      kind: question.kind,
      scope: {},
    });
  };
  const read = (job: { id: number; location: string }, facts = profile) =>
    f.applications.needsYou.answersForQuestions(
      1,
      [
        {
          ...describeFormQuestion(question, job, facts),
          prompt: question.prompt,
        },
      ],
      "https://replica.test",
    );
  remember({ id: 1, location: "Berlin, Germany" });
  expect(read({ id: 2, location: "Munich, Germany" })[0]?.answer).toBe("Yes");
  expect(read({ id: 2, location: "Paris, France" })).toEqual([]);
  const changed = {
    ...profile,
    workEligibility: {
      ...profile.workEligibility,
      requiresVisaSponsorship: true,
    },
  };
  expect(read({ id: 2, location: "Munich, Germany" }, changed)[0]?.answer).toBe(
    "Yes",
  );
  remember({ id: 1, location: "Remote, Europe" });
  expect(read({ id: 2, location: "Remote, Europe" })[0]?.answer).toBe("Yes");
  expect(read({ id: 2, location: "Remote, Europe" }, changed)[0]?.answer).toBe(
    "Yes",
  );
  for (const location of ["Remote, Worldwide", "EMEA"])
    expect(read({ id: 2, location })).toEqual([]);
  const limited = CandidateProfileSchema.parse({
    ...profile,
    workEligibility: {
      ...profile.workEligibility,
      limitedWorkPermissions: [
        {
          country: "Germany",
          conditions: "20 hours",
          requiresFutureSponsorship: true,
        },
      ],
    },
  });
  remember({ id: 1, location: "Germany" }, limited);
  expect(read({ id: 2, location: "Germany" }, limited)).toEqual([]);
});

it.each([false, true])(
  "old local eligibility never directly fills without a verifiable eligibility context (changed=%s)",
  async (changed) => {
    const f = await setup(1);
    const question = ApplyExecutionResultSchema.parse({
      ...ready(),
      questions: [
        {
          id: "eligibility",
          prompt: "Are you authorized to work here?",
          kind: "work_authorization",
          answerControlType: "boolean",
          answerOptions: ["Yes", "No"],
          detectedAt: "2026-11-03T06:00:00.000Z",
        },
      ],
    }).questions[0]!;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
    );
    f.service.stop();
    const row = f.applications.listApplications().rows[0]!;
    const job = f.jobs.getJob(row.jobId)!;
    const old = describeLegacyFormQuestion(question, job);
    const requested = f.applications.needsYou.request({
      ...old,
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: question.id,
      kind: "question",
      scope: {},
      prompt: question.prompt,
    });
    expect(requested.status).toBe("needs_you");
    if (requested.status !== "needs_you")
      throw new Error("Expected old local question");
    f.applications.needsYou.answer({
      id: requested.task.id,
      answer: "Yes",
      remember: false,
    });
    if (changed)
      f.seed.profile.workEligibility.requiresVisaSponsorship =
        !f.seed.profile.workEligibility.requiresVisaSponsorship;
    const restarted = createApplicationService(f.deps);
    cleanups.unshift(() => restarted.stop());
    await restarted.start();
    await restarted.open(row.id);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    const answers = await preparation.readAnswers!([question]);
    expect(answers.some((answer) => answer.answer === "Yes")).toBe(false);
    const savedAt = preparation.earlierQuestionAnswers?.[0]?.savedAt;
    expect(savedAt).toBeTypeOf("number");
    expect(preparation.earlierQuestionAnswers).toEqual([
      {
        prompt: question.prompt,
        answer: "Yes",
        options: ["Yes", "No"],
        siteOrigin: "",
        country: "",
        savedAt,
      },
    ]);
    f.releases.shift()!();
  },
);

it("gives Apply another role's one-role answer at this employer with its original scope, not as a reusable answer", async () => {
  const f = await setup(2, 1, { sameSite: true });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: [f.ids[0]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const first = f.applications.listApplications().rows[0]!;
  const prompt =
    "This role is hired as an independent contractor. Which option matches how you want to proceed?";
  const options = [
    "I'd like to work as an independent contractor.",
    "I'd like to learn more about the contractor conditions.",
    "I'd only proceed under an employment contract.",
  ];
  const requested = f.applications.needsYou.request({
    applicationId: first.id,
    attempt: first.attempt,
    fieldKey: "contract",
    kind: "question",
    key: "contract",
    scope: { siteOrigin: "https://replica.test" },
    prompt,
    input: "choice",
    options,
  });
  if (requested.status !== "needs_you") throw new Error(requested.status);
  // Answered for that role alone: nothing saved for reuse.
  f.applications.needsYou.answer({
    id: requested.task.id,
    answer: options[1]!,
    remember: false,
  });
  expect(f.applications.needsYou.listAnswers({}).total).toBe(0);

  f.applications.applyJobs({ selection: { ids: [f.ids[1]!] } });
  // The answer first continues its own role, then the next role runs.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const given = preparation.earlierQuestionAnswers ?? [];
  expect(given).toEqual([
    {
      scope: "one_role_only",
      priorRole: { company: "Replica", title: "Engineer 0" },
      prompt,
      answer: options[1],
      options,
      country: "",
      siteOrigin: "https://replica.test",
      savedAt: expect.any(Number) as unknown,
    },
  ]);
  // No source to cite as an employer answer, and no reusable saved answer.
  expect(given[0]).not.toHaveProperty("storedFactId");
  expect(
    preparation.givenAnswers.at(-1)?.some((answer) => answer.answer === options[1]),
  ).toBe(false);
  f.releases.shift()!();
});

it("keeps the prior field and linked site distinct from a shared question on retry", async () => {
  const f = await setup(1);
  const field = {
    id: "office",
    prompt: "Preferred office for this role?",
    description: "Choose a location for the internship.",
    answerControlType: "single_choice",
    answerOptions: ["East", "West", "Remote"],
    isRequired: false,
    detectedAt: new Date().toISOString(),
    currentFieldBinding: {
      pageUrl: "https://form.example.test/apply?private=omit",
      targetHash: "a".repeat(64),
      instructionsHash: "b".repeat(64),
    },
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [field],
    }),
  );
  const memory = f.applications.needsYou;
  await vi.waitFor(() => expect(memory.list().total).toBe(1));
  const task = memory.list().rows[0]!;
  const row = f.applications.listApplications().rows[0]!;
  // Reproduce an older shared card with a separate per-application link.
  const scope = { siteOrigin: "https://linked.example.test", country: "DE" };
  const prompt = "Which office?";
  f.jobs
    .sql(
      "UPDATE application_needs_you SET question_context_json=? WHERE task_id=?",
    )
    .run(JSON.stringify({ ...scope, prompt }), task.id);
  f.jobs
    .sql("UPDATE needs_you SET site_origin=?, options_json=? WHERE id=?")
    .run("https://lead.example.test", JSON.stringify(["East", "West"]), task.id);
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.openNeedsYouQuestions).toMatchObject([
    { id: task.id, siteOrigin: "https://lead.example.test" },
  ]);
  expect(preparation.pendingQuestions).toMatchObject([
    {
      id: task.id,
      prompt,
      scope,
      openedAt: task.openedAt,
      options: ["East", "West"],
      description: field.description,
      previousField: {
        prompt: field.prompt,
        isRequired: false,
        answerControlType: field.answerControlType,
        answerOptions: field.answerOptions,
        siteOrigin: "https://form.example.test",
      },
    },
  ]);
  expect(JSON.stringify(preparation.pendingQuestions)).not.toContain("private=");
  f.releases.shift()!();
});

it("brings back a form waiting on a question after a restart, still waiting with the same item", async () => {
  const f = await setup(1);
  const waitingOnQuestion = () =>
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "office",
          prompt: "Which office would you work from?",
          kind: "other",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(waitingOnQuestion());
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const task = f.applications.needsYou.list().rows[0]!;
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();
  const row = f.applications.listApplications().rows[0]!;
  expect(row.state).toBe("needs_you");
  expect(f.applications.needsYou.list().rows.map((item) => item.id)).toEqual([
    task.id,
  ]);
  // The restart closed the page: Open refills the form.
  f.browser.focusRetainedApplicationPage.mockResolvedValue(false);
  expect((await restarted.open(row.id)).opened).toBe(true);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.applications.getApplication(row.id)).toEqual(row);
  expect(restarted.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!(waitingOnQuestion());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(f.applications.needsYou.list().rows.map((item) => item.id)).toEqual([
    task.id,
  ]);
  expect(f.applications.getApplication(row.id)?.mode).toBe(row.mode);
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it.each(["already authorized at startup", "authorized in Settings"])(
  "retires stale consent (%s) through the Apply model and keeps a missing personal fact",
  async (phase) => {
    const f = await setup(1);
    const preferences = createPreferencesStore(f.jobs);
    const readInputs = f.deps.readInputs.bind(f.deps);
    f.deps.readInputs = async () => ({
      ...(await readInputs()),
      settings: preferences.settings.read(),
    });
    const legacy = phase === "already authorized at startup";
    if (legacy) {
      const saveWork = f.applications.saveWork.bind(f.applications);
      vi.spyOn(f.applications, "saveWork").mockImplementationOnce((id, work) =>
        saveWork(id, {
          ...work,
          profileDigest: work.profileDigest.split(":")[0]!,
        }),
      );
    }
    const paused = (questions: object[]) =>
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "paused",
        questions,
      });
    const consent = "May we contact you about future opportunities?";
    const personal = "When can we call you?";
    const detectedAt = new Date().toISOString();
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!(
      paused([
        {
          id: "contact-consent",
          prompt: consent,
          answerControlType: "boolean",
          detectedAt,
        },
        {
          id: "contact-time",
          prompt: personal,
          answerControlType: "text",
          detectedAt,
        },
      ]),
    );
    await vi.waitFor(() =>
      expect(f.applications.needsYou.list().total).toBe(2),
    );
    const [consentTask, personalTask] = f.applications.needsYou.list().rows;
    const [row] = f.applications.forJobs(f.ids);
    preparation.settledQuestionIds = [consentTask!.id];
    const changedAt = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(changedAt);
    try {
      if (legacy) f.service.stop();
      const declarations =
        preferences.settings.read().aiBehavior!.applying.preApprovedDeclarations;
      preferences.settings.patch({
        fields: {},
        lists: {
          "aiBehavior.applying.preApprovedDeclarations": [
            ...declarations,
            "marketing_contact_consent",
          ],
        },
      });
      clock.mockReturnValue(changedAt + 11_000);
      if (legacy) {
        const restarted = createApplicationService(f.deps);
        cleanups.unshift(() => restarted.stop());
        await restarted.start();
      } else {
        f.service.wake();
      }
      await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    } finally {
      clock.mockRestore();
    }
    expect(f.execute.mock.calls[1]![1].preApprovedAttestationKinds).toContain(
      "marketing_contact_consent",
    );
    expect(preparation.pendingQuestions).toMatchObject([
      { id: consentTask!.id, prompt: consent },
      { id: personalTask!.id, prompt: personal },
    ]);
    expect(f.applications.needsYou.details(consentTask!.id)).not.toBeNull();
    f.releases.shift()!(paused([]));
    await vi.waitFor(() =>
      expect(f.applications.needsYou.list().rows).toMatchObject([
        { id: personalTask!.id, prompt: personal },
      ]),
    );
    expect(f.applications.getApplication(row!.id)).toMatchObject({
      attempt: 2,
      state: "needs_you",
    });
    expect(
      f.applications.needsYou.fieldAnswer(row!.id, "contact-consent"),
    ).toBeNull();
    expect(f.onError).not.toHaveBeenCalled();
  },
);

it("coalesces profile edits and keeps an unvisited card available after the model settles another", async () => {
  const f = await setup(1);
  const profiles = createProfileStore(f.jobs);
  const asks = (fields: string[]) =>
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: fields.map((field) => ({
        id: field,
        prompt: field,
        kind: "other",
        answerControlType: "text",
        detectedAt: new Date().toISOString(),
      })),
    });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(asks(["Postal code", "Contact time"]));
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(2));
  const [postal, contact] = f.applications.needsYou.list().rows;
  const row = f.applications.listApplications().rows[0]!;
  const firstEdit = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(firstEdit);
  try {
    profiles.patch({ fields: { streetAddress: "1 Test Street" } });
    clock.mockReturnValue(firstEdit + 1_000);
    profiles.patch({ fields: { postalCode: "01234" } });
    f.seed.profile.postalCode = "01234";
    clock.mockReturnValue(firstEdit + 10_999);
    f.service.wake();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you");
    preparation.settledQuestionIds = [postal!.id];
    clock.mockReturnValue(firstEdit + 11_000);
    f.service.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    expect(f.execute.mock.calls[1]![1].profile.postalCode).toBe("01234");
    expect(preparation.pendingQuestions?.map(({ id }) => id)).toEqual([
      postal!.id,
      contact!.id,
    ]);
    f.releases.shift()!(asks(["Preferred language"]));
    await vi.waitFor(() =>
      expect(
        f.applications.needsYou.list().rows.map(({ prompt }) => prompt),
      ).toEqual(["Contact time", "Preferred language"]),
    );
    expect(
      f.applications.needsYou.details(contact!.id)?.applications,
    ).toMatchObject([{ id: row.id }]);
    clock.mockReturnValue(firstEdit + 60_000);
    f.service.wake();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.applications.getApplication(row.id)).toMatchObject({
      attempt: 2,
      state: "needs_you",
      mode: row.mode,
    });
  } finally {
    clock.mockRestore();
  }
});

it("a refill of a closed form gets what the attempt before left, to bring it back without the model", async () => {
  const f = await setup(1);
  preparation.replays.length = 0;
  preparation.answers = [
    {
      question: "Full name",
      answer: "Robin Ashford",
      source: "your matching saved answer or profile fact",
      sourceId: "profile.fullName",
      written: false,
      groundedIn: ["profile.fullName"],
    },
  ];
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  // The page was closed to free memory: nothing to keep, so Open refills.
  f.browser.focusRetainedApplicationPage.mockResolvedValue(false);
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  const row = f.applications.listApplications().rows[0]!;
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.replays).toEqual([
    null,
    {
      answers: [
        expect.objectContaining({
          question: "Full name",
          answer: "Robin Ashford",
        }),
      ],
      attachments: [
        { label: "Resume", fileName: "resume.pdf", field: "Resume" },
      ],
      path: [],
      // The page the form was on: the refill may go back there.
      formUrl: "https://replica.test/jobs/0",
    },
  ]);
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("ready"),
  );
  // Fill always leaves the send to the person: a clean finish is Ready with
  // the run's summary, never an error.
  expect(f.applications.getApplication(row.id)?.error).toBeNull();
  expect(f.applications.getWork(row.id)?.execution.summary).toBeTruthy();
  preparation.answers = [];
});

it("an explicit Apply again keeps the selected mode and queues one new preparation", async () => {
  const f = await setup(1);
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  expect(f.service.retryPreparation(row.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.applications.getApplication(row.id)).toMatchObject({
    attempt: 2,
    mode: "autonomous_submit",
  });
  expect(f.execute.mock.calls[1]![1].applyAutomationMode).toBe(
    "autonomous_submit",
  );
  f.releases.shift()!();
});

it("concurrent Open calls share one URL open and never queue preparation", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  expect(
    await Promise.all([f.service.open(row.id), f.service.open(row.id)]),
  ).toEqual([
    { opened: true, retained: false },
    { opened: true, retained: false },
  ]);
  expect(f.browser.openSession).toHaveBeenCalledOnce();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.applications.getApplication(row.id)).toEqual(row);
});

it("checks two postings independently after one site sign-in", async () => {
  const f = await setup(2);
  preparation.blocker = {
    code: "site_login_required",
    requiresPerson: true,
    summary: "Sign in",
    detail: "Sign in",
    nextActionLabel: "Open browser",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.splice(0).forEach((release) => release());
  await vi.waitFor(() =>
    expect(
      f.applications.listApplications({ state: "needs_you" }).rows,
    ).toHaveLength(2),
  );
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();
  const task = f.applications.needsYou.list().rows[0]!;
  const row = f.applications.needsYou.details(task.id)!.applications[0]!;
  f.browser.reloadApplicationPageBinding.mockImplementation(() => {
    f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
    return Promise.resolve();
  });
  expect((await restarted.open(row.id)).opened).toBe(true);
  expect(f.browser.openSession).toHaveBeenCalledWith("target_site", {
    targetUrl: f.jobs.getJob(row.jobId)!.url,
  });
  expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledTimes(2);
  expect(f.applications.needsYou.list().total).toBe(2);
  expect(f.applications.needsYou.details(task.id)!.applications).toHaveLength(
    1,
  );
  preparation.blocker = null;
  f.browser.readApplicationPageBinding.mockResolvedValue({
    ...f.personPage,
    bodyText: "Application",
    links: [
      {
        index: 0,
        label: "Continue application",
        href: "https://replica.test/application",
        visible: true,
        target: "",
        topOffset: 0,
      },
    ],
  });
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  await restarted.checkAccess(task.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  expect(
    f.execute.mock.calls
      .slice(2)
      .every(([, input]) => input.startingUrl === undefined),
  ).toBe(true);
  f.releases.splice(0).forEach((release) => release());
  await vi.waitFor(() =>
    expect(
      f.applications.listApplications({ state: "ready" }).rows,
    ).toHaveLength(2),
  );
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("opens each same-site CAPTCHA handoff on its own retained page or saved form URL", async () => {
  const f = await setup(2, undefined, { sameSite: true });
  const postings = [
    {
      prompt: "Reattach the resume on the first form.",
      page: "https://replica.test/apply/first",
    },
    {
      prompt: "Restore the location on the second form.",
      page: "https://replica.test/apply/second",
    },
  ];
  for (const [index, posting] of postings.entries()) {
    preparation.blockersByListing.set(`https://replica.test/jobs/${index}`, {
      code: "security_challenge",
      requiresPerson: true,
      summary: posting.prompt,
      detail: posting.prompt,
      nextActionLabel: "Open the application",
    });
  }
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  for (let index = 0; index < postings.length; index += 1) {
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(index + 1));
    const input = f.execute.mock.calls[index]![1];
    const posting = postings.find((_, i) =>
      input.job.canonicalUrl.endsWith(`/jobs/${i}`),
    )!;
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "paused",
        detail: posting.prompt,
        replay: { lastUrl: posting.page },
      }),
    );
  }
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(2));
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();

  const tasks = f.applications.needsYou.list().rows;
  const first = f.applications.needsYou.details(
    tasks.find((task) => task.prompt === postings[0]!.prompt)!.id,
  )!;
  const second = f.applications.needsYou.details(
    tasks.find((task) => task.prompt === postings[1]!.prompt)!.id,
  )!;
  expect(first.applications).toMatchObject([{ title: "Engineer 0" }]);
  expect(second.applications).toMatchObject([{ title: "Engineer 1" }]);
  const firstApplication = f.applications.getApplication(
    first.applications[0]!.id,
  )!;
  const firstKey = `application_${firstApplication.id}_attempt_${firstApplication.attempt}`;
  f.browser.focusRetainedApplicationPage
    .mockClear()
    .mockResolvedValueOnce(true);
  expect(await restarted.open(firstApplication.id)).toEqual({
    opened: true,
    retained: true,
  });
  expect(f.browser.focusRetainedApplicationPage).toHaveBeenCalledWith(
    "target_site",
    firstKey,
  );
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(await restarted.open(second.applications[0]!.id)).toEqual({
    opened: true,
    retained: false,
  });
  expect(f.browser.openSession).toHaveBeenCalledExactlyOnceWith("target_site", {
    targetUrl: postings[1]!.page,
  });
  expect(f.execute).toHaveBeenCalledTimes(2);
});

it("defaults to four preparations and leaves additional applications queued", async () => {
  const f = await setup(5);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  expect(
    f.applications.listApplications({ state: "queued" }).rows,
  ).toHaveLength(1);
});

it("starts approved jobs immediately, caps preparation, and leaves Original forms for the person's click", async () => {
  const f = await setup(4, 2);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(
    f.applications.listApplications({ state: "queued" }).rows,
  ).toHaveLength(2);
  expect(f.execute.mock.calls[0]![1].resumeArtifact.fileName).toBe(
    "resume.pdf",
  );
  expect(f.execute.mock.calls[0]![1].applyAllowedOrigins).toEqual([
    "https://replica.test",
  ]);
  f.releases.shift()!();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const row = f.applications.forJobs([
    Number(f.execute.mock.calls[0]![1].job.id),
  ])[0]!;
  expect(row.state).toBe("ready");
  expect(f.jobs.getJob(row.jobId)?.stage).toBe("resume");
  expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledWith(
    "target_site",
    `application_${row.id}_attempt_1`,
  );
  expect(f.authorizeSending).not.toHaveBeenCalled();
  await f.service.stopApplication(row.id);
  expect(f.applications.getApplication(row.id)?.state).toBe("stopped");
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    `application_${row.id}_attempt_1`,
  );
});

it("a native send event is recorded immediately even when the page cannot be read afterwards", async () => {
  const f = await setup(1);
  let pressed:
    | Parameters<
        NonNullable<BrowserSessionRuntime["onApplicationSendPressed"]>
      >[0]
    | undefined;
  const unsubscribe = vi.fn();
  f.deps.browser.onApplicationSendPressed = (listener) => {
    pressed = listener;
    return unsubscribe;
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  const event = {
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    pressedAt: new Date().toISOString(),
    pageUrl: "https://replica.test/apply",
  };
  pressed!({ ...event, resultId: `application_${row.id}_attempt_0` });
  expect(f.applications.getApplication(row.id)?.state).toBe("ready");
  pressed!(event);
  const receipt = f.applications.getSubmissionReceipt(row.id);
  expect(receipt?.outcome).toBe("outcome_uncertain");
  pressed!(event);
  expect(f.applications.getSubmissionReceipt(row.id)).toEqual(receipt);
  expect(f.browser.readApplicationPageWithPerson).not.toHaveBeenCalled();
  f.service.stop();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each([true, false])(
  "the person's own send while online plans the delayed receipt check like Apply's own uncertain send (mailbox checks on: %s)",
  async (mailboxChecks) => {
    const f = await setup(1);
    let pressed:
      | Parameters<
          NonNullable<BrowserSessionRuntime["onApplicationSendPressed"]>
        >[0]
      | undefined;
    f.deps.browser.onApplicationSendPressed = (listener) => {
      pressed = listener;
      return () => undefined;
    };
    createReplyScheduleStore(f.jobs, "mailbox").setEnabled(
      mailboxChecks,
      Date.now(),
    );
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
    );
    const row = f.applications.listApplications().rows[0]!;
    const before = Date.now();
    pressed!({
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      pressedAt: new Date().toISOString(),
      pageUrl: "https://replica.test/apply",
    });
    const sent = f.applications.getApplication(row.id)!;
    expect(sent.state).toBe("uncertain");
    if (mailboxChecks) {
      // Not left Uncertain until the person clicks Check.
      expect(sent.receiptCheckPending).toBe(true);
      const checkAt = Date.parse(sent.receiptCheckAt!);
      expect(checkAt).toBeGreaterThanOrEqual(
        before + LATE_RECEIPT_CHECK_DELAY_MS,
      );
      expect(checkAt).toBeLessThanOrEqual(
        Date.now() + LATE_RECEIPT_CHECK_DELAY_MS,
      );
    } else {
      expect(sent.receiptCheckPending).toBeUndefined();
    }
    // The check reads the outcome; the send is never replayed.
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.authorizeSending).not.toHaveBeenCalled();
    f.service.stop();
  },
);

it("the person's own press is recorded once as uncertain and can be confirmed without another send", async () => {
  const f = await setup(1);
  vi.useFakeTimers();
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  f.browser.readApplicationPageWithPerson.mockResolvedValue({
    ...f.personPage,
    sendPressedAt: new Date().toISOString(),
  });
  await vi.advanceTimersByTimeAsync(2_000);
  const receipt = f.applications.getSubmissionReceipt(row.id)!;
  expect(f.applications.getApplication(row.id)?.state).toBe("uncertain");
  expect(receipt.outcome).toBe("outcome_uncertain");
  await vi.advanceTimersByTimeAsync(4_000);
  expect(f.applications.getSubmissionReceipt(row.id)).toEqual(receipt);
  expect(await f.service.reportSendByPerson(row.id, true)).toBe(true);
  expect(f.applications.getSubmissionReceipt(row.id)).toMatchObject({
    outcome: "submitted",
    attemptedAt: receipt.attemptedAt,
  });
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it.each([
  "ready",
  "stopped",
  "failed",
  "needs_you",
  "queued",
  "running",
  "uncertain",
  "closed",
  "skipped",
  "blocked",
] as const)(
  "the person's report settles %s as sent or not sent without browser actions",
  async (state) => {
    const f = await setup(2);
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    const rows = f.applications.forJobs(f.ids);
    for (const [index, row] of rows.entries()) {
      f.jobs
        .sql(
          "UPDATE applications SET state=?, disposition=?, posting_closed=? WHERE id=?",
        )
        .run(
          ["closed", "skipped", "blocked"].includes(state) ? "stopped" : state,
          state === "skipped" || state === "blocked" ? state : null,
          state === "closed" ? 1 : 0,
          row.id,
        );
      expect(await f.service.reportSendByPerson(row.id, index === 0)).toBe(
        true,
      );
      expect(f.applications.getApplication(row.id)).toMatchObject({
        state:
          index === 0 ? "submitted" : state === "closed" ? "closed" : "stopped",
        mode: "autonomous_submit",
        attempt: row.attempt,
      });
      expect(
        f.applications.getSubmissionReceipt(row.id)?.evidence[0],
      ).toMatchObject({ kind: "operator_confirmation" });
      expect(
        f.applications.getSubmissionReceipt(row.id)?.attemptedAt,
      ).toBeTruthy();
    }
    expect(await f.service.reportSendByPerson(rows[0]!.id, false)).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.browser.openSession).not.toHaveBeenCalled();
    expect(f.authorizeSending).not.toHaveBeenCalled();
  },
);

it("a press older than the application's own state is not the person's send", async () => {
  const f = await setup(1);
  vi.useFakeTimers();
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  f.browser.readApplicationPageWithPerson.mockResolvedValue({
    ...f.personPage,
    title: "Apply",
    bodyText: "Apply",
    sendPressedAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(f.applications.listApplications().rows[0]?.state).toBe("ready");
});

it("a run that fails after the ledger recorded its send shows the send, and a row stored Failed that way heals at start", async () => {
  const f = await setup(2);
  const at = new Date().toISOString();
  const receipt = (row: { id: number; jobId: number; attempt: number }) =>
    SubmissionOutcomeRecordSchema.parse({
      id: `receipt_${row.id}`,
      preflightId: `preflight_${row.id}`,
      idempotencyKey: `send_${row.id}`,
      authorityEnvelopeId: "permission",
      authorityRevision: 1,
      jobId: String(row.jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "employer",
          kind: "employer_site_state",
          observedAt: at,
          destination: { origin: "https://replica.test", safePath: "/thanks" },
          artifactRefId: null,
          summary: "Thank you for your interest.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
  const ledger = new Map<string, ReturnType<typeof receipt>>();
  vi.mocked(
    f.deps.authorityRepository.listSubmissionOutcomeRecords,
  ).mockImplementation(({ jobId } = {}) =>
    Promise.resolve([...ledger.values()].filter((r) => r.jobId === jobId)),
  );
  Object.assign(f.deps.authorityRepository, {
    getSubmissionIdempotencyRecord: (key: string) =>
      Promise.resolve({ outcomeId: key.replace("send_", "receipt_") }),
  });
  // R8 application 51: the site took the send, then the run's result could
  // not be saved and the row was stored Failed with that error.
  f.applications.applyJobs({ selection: { ids: [f.ids[0]!] } });
  const stored = f.applications.claimNext()!;
  ledger.set(String(stored.id), receipt(stored));
  f.applications.finishPreparation({
    id: stored.id,
    attempt: stored.attempt,
    state: "failed",
    error: '[{"code":"too_big","path":["questionContexts",1,"prompt"]}]',
  });
  await f.service.start();
  expect(f.applications.getApplication(stored.id)).toMatchObject({
    state: "submitted",
    error: null,
  });
  expect(f.jobs.getJob(stored.jobId)?.stage).toBe("applied");
  // A live run: the send is in the ledger, then saving its result fails.
  vi.spyOn(f.applications, "saveWork").mockImplementationOnce(() => {
    const live = f.applications
      .listApplications()
      .rows.find((row) => row.jobId === f.ids[1])!;
    ledger.set(String(live.id), receipt(live));
    throw new Error("The run's result could not be saved.");
  });
  f.applications.applyJobs({ selection: { ids: [f.ids[1]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(
      f.applications
        .listApplications()
        .rows.find((row) => row.jobId === f.ids[1])?.state,
    ).toBe("submitted"),
  );
  expect(f.onError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: "The run's result could not be saved.",
    }),
  );
});

it("a failed run whose settling also throws still settles Failed with the run's error", async () => {
  const f = await setup(1);
  f.execute.mockImplementationOnce(() =>
    Promise.reject(new Error("The browser closed during the run.")),
  );
  f.deps.isHoldingCurrent = () =>
    Promise.reject(new Error("The settings could not be read."));
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]).toMatchObject({
      state: "failed",
      error: "The browser closed during the run.",
    }),
  );
  expect(f.onError).toHaveBeenCalledWith(
    expect.objectContaining({ message: "The settings could not be read." }),
  );
});

it("a run that returns while its row still says running is settled Failed, not left running", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  // The run's own settle write does not take, so the run returns with the
  // row still Running and nothing left to finish it.
  vi.spyOn(f.applications, "finishPreparation").mockImplementationOnce(
    () => false,
  );
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "failed" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]).toMatchObject({
      state: "failed",
      error: "The application run ended without recording a result.",
    }),
  );
});

it.each([false, true])(
  "a run that returns while its row is still sending settles through the ledger (holding=%s)",
  async (holding) => {
    const f = await setup(1);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const row = f.applications.listApplications().rows[0]!;
    // The run leaves the row Sending with no receipt and returns. Held work
    // cannot go back to the queue from Sending.
    const leaveSending = () =>
      f.applications.beginSubmission(row.id, row.attempt);
    if (holding)
      f.deps.isHoldingCurrent = () => Promise.resolve(leaveSending() || true);
    else
      vi.spyOn(f.applications, "finishPreparation").mockImplementationOnce(
        () => leaveSending() && false,
      );
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({ ...ready(), state: "failed" }),
    );
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
    );
  },
);

it("a send still pressing when its run ends is stopped and recorded uncertain, never Failed", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const control = {
    identity: { ref: "submit", signature: "c".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: -1,
    action: { origin: "https://replica.test", safePath: "/jobs/0" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "a".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  let pressStarted!: () => void;
  const pressing = new Promise<void>((resolve) => (pressStarted = resolve));
  let pressSignal: AbortSignal | undefined;
  const action: NonNullable<
    BrowserSessionRuntime["executeExactlyOneFinalAction"]
  > = (_source, input) => {
    pressSignal = input.signal;
    pressStarted();
    // The browser never answers the press.
    return new Promise(() => undefined);
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  void preparation.submitApplication!(
    {
      callId: "press-without-answer",
      actionRef: "submit",
      actionLabel: "Submit",
    },
    undefined,
  );
  await pressing;
  // The run gives up and reports itself stuck while the press is open.
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "failed" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
  );
  expect(pressSignal?.aborted).toBe(true);
  const records = await guards.listSubmissionOutcomeRecords();
  expect(
    records.map((record) => [
      record.outcome,
      record.idempotencyKey.endsWith("press-without-answer"),
    ]),
  ).toEqual([["outcome_uncertain", true]]);
});

it("reuses the exact resume PDF after interruption before the form result is saved", async () => {
  const f = await setup(1, undefined, {
    onDisk: true,
    draft: { level: "tailored", approve: false },
  });
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  const first = f.execute.mock.calls[0]![1].resumeArtifact;
  const uploadedHash = createHash("sha256")
    .update(await readFile(first.filePath))
    .digest("hex");
  expect(first.sha256).toBe(uploadedHash);
  expect(f.applications.getResumeArtifact(row.id)).toEqual(first);
  expect(f.applications.getWork(row.id)).toBeNull();

  f.service.stop();
  f.jobs.close();
  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const restarted = createApplicationService({ ...f.deps, jobs, applications });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });
  await restarted.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(applications.getApplication(row.id)?.attempt).toBe(row.attempt + 1);
  expect(f.renderResumeArtifact).toHaveBeenCalledOnce();
  expect(f.execute.mock.calls[1]![1].resumeArtifact).toEqual(first);
  f.releases.pop()!();
  await vi.waitFor(() =>
    expect(applications.getApplication(row.id)?.state).toBe("ready"),
  );
  expect(applications.getResumeArtifact(row.id)).toEqual(first);
  expect(applications.getWork(row.id)?.resumeArtifact.sha256).toBe(
    uploadedHash,
  );
});

it("recovers interrupted preparation, settles an interrupted send from its saved outcome or holds it for confirmation, and a restart from disk resends nothing", async () => {
  const f = await setup(3, undefined, { onDisk: true });
  f.applications.applyJobs({ selection: { ids: f.ids } });
  const unknown = f.applications.claimNext()!;
  f.applications.beginSubmission(unknown.id, unknown.attempt);
  const confirmed = f.applications.claimNext()!;
  f.applications.beginSubmission(confirmed.id, confirmed.attempt);
  const filling = f.applications.claimNext()!;
  // The site confirmed one send before the app closed; its outcome was
  // saved. The other send has no saved outcome.
  const at = new Date().toISOString();
  vi.mocked(
    f.deps.authorityRepository.listSubmissionOutcomeRecords,
  ).mockImplementation(({ jobId } = {}) =>
    Promise.resolve(
      jobId === String(confirmed.jobId)
        ? [
            SubmissionOutcomeRecordSchema.parse({
              id: "receipt",
              preflightId: "preflight",
              idempotencyKey: "send",
              authorityEnvelopeId: "permission",
              authorityRevision: 1,
              jobId: String(confirmed.jobId),
              applicationRecordId: `application_${confirmed.id}`,
              runId: `application_run_${confirmed.id}`,
              resultId: `application_${confirmed.id}_attempt_${confirmed.attempt}`,
              outcome: "submitted",
              attemptedAt: at,
              verifiedAt: at,
              evidence: [
                {
                  id: "employer",
                  kind: "employer_site_state",
                  observedAt: at,
                  destination: {
                    origin: "https://replica.test",
                    safePath: "/thanks",
                  },
                  artifactRefId: null,
                  summary: "The employer confirmed receipt.",
                },
              ],
              retry: { eligible: false, blockReason: "submission_confirmed" },
            }),
          ]
        : [],
    ),
  );
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.applications.getApplication(unknown.id)).toMatchObject({
    state: "uncertain",
    attempt: 1,
    receiptCheckPending: true,
  });
  expect(f.applications.getApplication(confirmed.id)?.state).toBe("submitted");
  expect(f.applications.getApplication(filling.id)?.attempt).toBe(2);
  expect(
    f.execute.mock.calls.some(
      ([, input]) =>
        input.job.id === String(unknown.jobId) &&
        input.submitAuthorized === false &&
        input.instructions?.includes(UNCERTAIN_SEND_CHECK_INSTRUCTION),
    ),
  ).toBe(true);

  // The app closes mid-preparation and mid-receipt-check and opens again on the same file.
  f.service.stop();
  f.jobs.close();
  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const restarted = createApplicationService({ ...f.deps, jobs, applications });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });
  await restarted.start();
  // Interrupted preparation resumes and the unfinished receipt check resumes
  // verification-only. Neither send is replayed or re-authorized.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  expect(applications.getApplication(unknown.id)).toMatchObject({
    state: "uncertain",
    attempt: 1,
    receiptCheckPending: true,
  });
  expect(applications.getApplication(confirmed.id)?.state).toBe("submitted");
  expect(
    f.execute.mock.calls
      .filter(([, input]) => input.job.id === String(unknown.jobId))
      .every(
        ([, input]) =>
          input.submitAuthorized === false &&
          input.instructions?.includes(UNCERTAIN_SEND_CHECK_INSTRUCTION),
      ),
  ).toBe(true);
  expect(
    f.execute.mock.calls.filter(
      ([, input]) => input.job.id === String(confirmed.jobId),
    ),
  ).toHaveLength(0);
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it.each([
  {
    reported: "confirmed",
    outcome: "submitted",
    state: "submitted",
    later: null,
  },
  {
    reported: "failed",
    outcome: "not_submitted",
    state: "failed",
    later: null,
  },
  {
    reported: "confirmed",
    outcome: "submitted",
    state: "submitted",
    later: "failed",
  },
  {
    reported: "confirmed",
    outcome: "submitted",
    state: "submitted",
    later: "uncertain",
  },
] as const)(
  "restores the $outcome revision of a submitting application (later press: $later)",
  async ({ reported, outcome, state, later }) => {
    const f = await setup(1, undefined, { onDisk: true });
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    preparation.notReadyToSend = true;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const row = f.applications.forJobs(f.ids)[0]!;
    expect(f.applications.beginSubmission(row.id, row.attempt)).toBe(true);
    const pageUrl = "https://replica.test/form";
    expect(
      await preparation.recordSendOutcome!({
        sendCallId: "interrupted-press",
        outcome: "uncertain",
        evidence: "The press has no receipt yet.",
        pageUrl,
      }),
    ).toMatchObject({ recorded: true });
    const [original] = await guards.listSubmissionOutcomeRecords();
    expect(original?.outcome).toBe("outcome_uncertain");
    expect(
      await preparation.recordSendOutcome!({
        sendCallId: original!.idempotencyKey,
        outcome: reported,
        evidence: "The employer showed the result of the press.",
        pageUrl,
      }),
    ).toMatchObject({ recorded: true });
    const receipts = await guards.listSubmissionOutcomeRecords();
    expect(receipts).toMatchObject([
      { outcome: "outcome_uncertain" },
      {
        outcome,
        attemptedAt: original!.attemptedAt,
        idempotencyKey: original!.idempotencyKey,
      },
    ]);
    if (later) {
      await vi.waitFor(() =>
        expect(Date.now()).toBeGreaterThan(Date.parse(original!.attemptedAt)),
      );
      expect(
        await preparation.recordSendOutcome!({
          sendCallId: "later-press",
          outcome: later,
          evidence: "A later press did not confirm a send.",
          pageUrl,
        }),
      ).toMatchObject({ recorded: true });
      const latest = (await guards.listSubmissionOutcomeRecords()).at(-1)!;
      expect(latest.idempotencyKey).not.toBe(original!.idempotencyKey);
      expect(latest.attemptedAt > original!.attemptedAt).toBe(true);
      expect(latest.outcome).toBe(
        later === "failed" ? "not_submitted" : "outcome_uncertain",
      );
    }
    expect(f.applications.getApplication(row.id)?.state).toBe("submitting");
    f.service.stop();
    f.jobs.close();

    const jobs = openJobStore(f.dbPath);
    const applications = createApplicationStore(jobs);
    const restarted = createApplicationService({
      ...f.deps,
      jobs,
      applications,
      authorityRepository: createSendGuards(jobs),
    });
    cleanups.unshift(() => {
      restarted.stop();
      jobs.close();
    });
    await restarted.start();
    expect(applications.getApplication(row.id)?.state).toBe(state);
    expect(applications.getSubmissionReceipt(row.id)?.id).toBe(receipts[1]?.id);
    if (state === "submitted")
      expect(jobs.getJob(row.jobId)?.stage).toBe("applied");
    expect(f.execute).toHaveBeenCalledOnce();
  },
);

it.each([
  ["needs_you", "submitted", "missing", "needs_you"],
  ["needs_you", "not_submitted", "missing", "submitted"],
  ["needs_you", "not_submitted", "dangling", "submitted"],
  ["needs_you", "submitted", "valid", "submitted"],
  ["submitting", "submitted", "missing", "failed"],
  ["submitting", "not_submitted", "mismatched", "submitted"],
  ["submitting", "not_submitted", "valid", "failed"],
  ["submitting", "not_submitted", "preflight", "failed"],
] as const)(
  "recovers %s revisions from disk (first %s, pointer %s) as %s without replay",
  async (state, first, pointer, expected) => {
    const f = await setup(1, undefined, { onDisk: true });
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const row = f.applications.claimNext()!;
    f.jobs.sql("UPDATE applications SET state=? WHERE id=?").run(state, row.id);
    const at = "2026-12-01T10:00:00.000Z";
    const origin = "https://replica.test";
    const lineage = {
      ...applicationIdentity(row.id, row.attempt),
      jobId: String(row.jobId),
      authorityEnvelopeId: "permission",
      authorityRevision: 1,
      idempotencyKey: "call",
      preflightId: "intent",
    };
    const second = first === "submitted" ? "not_submitted" : "submitted";
    // ID order is deliberately the reverse of insertion order.
    for (const [id, outcome] of [
      ["z", first],
      ["a", second],
    ] as const) {
      // A valid pointer even outranks a later verification timestamp.
      const verifiedAt =
        id === "a" && pointer === "valid" ? "2026-12-01T10:01:00.000Z" : at;
      const receipt = SubmissionOutcomeRecordSchema.parse({
        ...lineage,
        id,
        outcome,
        attemptedAt: at,
        verifiedAt,
        evidence: [
          {
            id: "employer",
            kind: "employer_site_state",
            observedAt: verifiedAt,
            destination: { origin, safePath: "/jobs/1234" },
            artifactRefId: null,
            summary: `Employer result: ${outcome}.`,
          },
        ],
        browserAction: {
          reason: "model_observed_outcome",
          detail: `Employer result: ${outcome}.`,
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
        },
        retry:
          outcome === "submitted"
            ? { eligible: false, blockReason: "submission_confirmed" }
            : { eligible: true, blockReason: null },
      });
      f.jobs
        .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
        .run(id, lineage.jobId, JSON.stringify(receipt));
    }
    if (pointer !== "missing") {
      const key = {
        ...lineage,
        id: "key",
        idempotencyKey: pointer === "preflight" ? "legacy" : "call",
        status: "resolved",
        revision: 2,
        createdAt: at,
        updatedAt: at,
        armedAt: at,
        revokedAt: null,
        outcomeId: pointer === "dangling" ? "gone" : "z",
        outcome: pointer === "mismatched" ? second : first,
      };
      f.jobs
        .sql("INSERT INTO send_keys VALUES (?,?,?,?)")
        .run(key.id, key.idempotencyKey, key.preflightId, JSON.stringify(key));
    }
    f.jobs.close();
    const jobs = openJobStore(f.dbPath);
    const applications = createApplicationStore(jobs);
    const guards = createSendGuards(jobs);
    const restarted = createApplicationService({
      ...f.deps,
      jobs,
      applications,
      authorityRepository: guards,
    });
    cleanups.unshift(() => {
      restarted.stop();
      jobs.close();
    });
    const history = await guards.listSubmissionOutcomeRecords({
      jobId: lineage.jobId,
    });
    expect(history.map(({ id }) => id)).toEqual(["a", "z"]);
    const winner = pointer === "valid" || pointer === "preflight" ? "z" : "a";
    expect(await currentSendOutcomes(guards, history)).toMatchObject([
      { id: winner },
    ]);
    expect(await readPriorSiteSendOutcomes(guards, origin)).toMatchObject([
      { outcome: expected === "submitted" ? "submitted" : "not_submitted" },
    ]);
    await restarted.start();
    expect(applications.getApplication(row.id)?.state).toBe(expected);
    expect(applications.getSubmissionReceipt(row.id)?.id).toBe(
      expected === "needs_you" ? undefined : winner,
    );
    expect(jobs.getJob(row.jobId)?.stage === "applied").toBe(
      expected === "submitted",
    );
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.authorizeSending).not.toHaveBeenCalled();
  },
);

it.each(["running", "queued"] as const)(
  "restores a confirmed model send before restarting a %s application",
  async (state) => {
    const f = await setup(1, undefined, { onDisk: true });
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const row = f.applications.claimNext()!;
    if (state === "queued")
      f.applications.continuePreparation(row.id, row.attempt);
    const at = new Date().toISOString();
    const outcome = SubmissionOutcomeRecordSchema.parse({
      id: "confirmed-send",
      preflightId: "preflight",
      idempotencyKey: "model-send",
      authorityEnvelopeId: "permission",
      authorityRevision: 1,
      jobId: String(row.jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "employer",
          kind: "employer_site_state",
          observedAt: at,
          destination: { origin: "https://replica.test", safePath: "/thanks" },
          artifactRefId: null,
          summary: "The employer confirmed the application.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    Object.assign(f.deps.authorityRepository, {
      getSubmissionIdempotencyRecord: () =>
        Promise.resolve({ outcomeId: outcome.id }),
    });
    vi.mocked(
      f.deps.authorityRepository.listSubmissionOutcomeRecords,
    ).mockResolvedValue([outcome]);

    await f.service.start();

    expect(f.applications.getApplication(row.id)).toMatchObject({
      state: "submitted",
      attempt: row.attempt,
    });
    expect(f.applications.getSubmissionReceipt(row.id)).toEqual(outcome);
    expect(f.jobs.getJob(row.jobId)?.stage).toBe("applied");
    expect(f.execute).not.toHaveBeenCalled();
  },
);

it("reads partial form progress from disk after a restart without a completed work record", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const earlier = f.applications.listApplications().rows[0]!;
  const progress: ApplicationAttemptProgress = {
    pageUrl: "https://replica.test/jobs/0/apply",
    step: { label: "My experience", index: 2, total: 5 },
    filledFields: ["Telephone", "Employer"],
    filledValues: [
      { field: "Telephone", value: "+1 555 0100" },
      { field: "Employer", value: "Example Corp" },
    ],
    investigations: [{ channel: "mailbox", result: "no_receipt_observed" }],
    uploadedFiles: [
      { field: "Resume", fileName: "resume.pdf", documentId: "resume" },
    ],
  };
  const writeFromEarlierAttempt = preparation.saveProgress!;
  writeFromEarlierAttempt(progress);
  expect(f.applications.getWork(earlier.id)).toBeNull();
  f.service.stop();
  f.jobs.close();

  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  const restarted = createApplicationService({ ...f.deps, jobs, applications });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });
  await restarted.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.previousProgress).toEqual([
    { attempt: earlier.attempt, ...progress },
  ]);
  expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
  expect(f.execute.mock.calls[1]?.[1].startingUrl).toBeUndefined();
});

it.each([
  {
    observed: "https://apply.replica.test/c/new?token=one-use-secret#code",
    blockedPath: "/c/new",
  },
  {
    observed: "https://apply.replica.test/verify/ExampleToken123",
    blockedPath: "/posting/apply",
  },
  {
    observed: "https://apply.replica.test/16934380/apply/cv",
    blockedPath: "/posting/apply",
  },
])(
  "keeps the failed send and opens $blockedPath for an own-browser handoff",
  async ({ observed, blockedPath }) => {
    const applyUrl = "https://apply.replica.test/posting/apply";
    const f = await setup(1, undefined, { applyUrl });
    f.deps.authorityRepository = createSendGuards(f.jobs);
    preparation.notReadyToSend = true;
    preparation.finalUrl = observed;
    const instructions =
      "The site refused verification. Apply in your browser.";
    preparation.blocker = {
      code: "browser_blocked",
      requiresPerson: true,
      summary: instructions,
      detail: instructions,
      nextActionLabel: "Open in my browser",
    };
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    await expect(
      preparation.recordSendOutcome!({
        sendCallId: "refused-verification",
        inferSendCallId: true,
        outcome: "failed",
        evidence: "The site rejected verification.",
        pageUrl: "https://apply.replica.test/verify",
      }),
    ).resolves.toMatchObject({ recorded: true });
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "paused",
        replay: { lastUrl: "https://apply.replica.test/verify" },
      }),
    );
    const row = f.applications.listApplications().rows[0]!;
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
    );
    expect(f.applications.getSubmissionReceipt(row.id)?.outcome).toBe(
      "not_submitted",
    );
    const task = f.applications.needsYou.list().rows[0]!;
    expect(task).toMatchObject({
      prompt: instructions,
      blockedUrl: `https://apply.replica.test${blockedPath}`,
      pageUrl: `https://apply.replica.test${blockedPath}`,
    });
    await expect(f.service.checkAccess(task.id)).resolves.toBe(false);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.browser.focusRetainedApplicationPage).not.toHaveBeenCalled();
    await expect(f.service.open(row.id)).resolves.toEqual({
      opened: true,
      retained: false,
    });
    expect(f.browser.openSession).toHaveBeenCalledExactlyOnceWith(
      "target_site",
      {
        targetUrl: `https://apply.replica.test${blockedPath}`,
      },
    );
  },
);

it("falls back to the posting URL when own-browser handoff observes a redirected session ID on the same origin", async () => {
  const applyUrl = "https://apply.replica.test/jobs/16981876-engineer";
  const f = await setup(1, undefined, { applyUrl });
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  preparation.finalUrl = "https://apply.replica.test/16934380/apply";
  const instructions = "The site refused CV upload. Apply in your browser.";
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open in my browser",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      replay: { lastUrl: "https://apply.replica.test/16934380/apply/cv" },
    }),
  );
  const row = f.applications.listApplications().rows[0]!;
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );
  expect(f.applications.needsYou.list().rows[0]).toMatchObject({
    prompt: instructions,
    blockedUrl: applyUrl,
  });
});

it("keeps the recorded answer sheet when a failed send has an empty snapshot", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  preparation.answers = [
    {
      question: "Country",
      answer: "Canada",
      source: "your profile",
      written: false,
      groundedIn: ["profile.currentLocation"],
    },
  ];
  const instructions = "The site refused verification. Apply in your browser.";
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open in my browser",
  };
  preparation.finalUrl = "https://replica.test/jobs/0/verify";
  const pageUrl = "https://replica.test/jobs/0/apply";
  const control = {
    identity: { ref: "submit", signature: "c".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: -1,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "a".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  const action: NonNullable<
    BrowserSessionRuntime["executeExactlyOneFinalAction"]
  > = async (_source, input) => {
    expect(await input.veto({ observation, control })).toBe(true);
    return {
      outcome: "outcome_uncertain",
      reason: "action_issued",
      observation,
      control,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 0,
        requestsAfterClick: [],
      },
    };
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  const sent = await preparation.submitApplication!(
    {
      callId: "empty-send-snapshot",
      actionRef: "submit",
      actionLabel: "Submit",
    },
    {
      observation: {
        pageUrl,
        headings: [],
        step: { label: null, index: null, total: null },
        answeredFields: [],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: { reviewFilled: [], reviewAttachments: [] },
    },
  );
  expect(sent.outcome).toBe("outcome_uncertain");
  expect(sent.sendCallId).toBeDefined();
  expect(
    f.applications.getAttemptProgress(row.id, row.attempt)?.sends?.[0]?.review
      .answers,
  ).toEqual([]);
  await expect(
    preparation.recordSendOutcome!({
      sendCallId: sent.sendCallId!,
      outcome: "failed",
      evidence: instructions,
      pageUrl,
    }),
  ).resolves.toMatchObject({ recorded: true });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );
  expect(f.applications.getWork(row.id)?.reviewCard).toMatchObject({
    answers: [
      {
        question: "Full name",
        answer: "Alex Vanguard",
        source: "your profile",
        groundedIn: ["Profile full name"],
      },
      {
        question: "Email",
        answer: "alex@example.com",
        source: "your profile",
        groundedIn: ["Profile email"],
      },
      { question: "Country", answer: "Canada" },
    ],
    attachments: [{ field: "Resume", fileName: "resume.pdf" }],
  });
  expect(f.applications.needsYou.list().rows[0]?.blockedUrl).toBe(pageUrl);
});

it.each([
  ["security_challenge", "captcha"],
  ["site_login_required", "sign_in"],
  ["account_creation_required", "sign_in"],
  ["multi_factor_required", "mfa"],
  ["person_step_required", "other"],
] as const)(
  "shows the model-selected %s handoff once, then resumes when the person continues",
  async (code, kind) => {
    const f = await setup(1);
    const present = vi.fn();
    f.deps.presentAccessPage = present;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    preparation.blocker = {
      code,
      requiresPerson: true,
      summary: "This site needs you.",
      detail: "Complete this step in the browser.",
      nextActionLabel: "Open browser",
    };
    f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    f.releases.shift()!();
    const row = f.applications.listApplications().rows[0]!;
    const key = `application_${row.id}_attempt_${row.attempt}`;
    await vi.waitFor(() =>
      expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledWith(
        "target_site",
        key,
      ),
    );
    expect(
      f.browser.focusRetainedApplicationPage,
    ).toHaveBeenCalledExactlyOnceWith("target_site", key);
    expect(f.browser.focusApplicationPageBinding).not.toHaveBeenCalled();
    expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
    expect(f.applications.needsYou.list().rows).toMatchObject([{ kind }]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.browser.focusRetainedApplicationPage).toHaveBeenCalledOnce();

    preparation.blocker = null;
    f.browser.readApplicationPageWithPerson.mockResolvedValue({
      ...f.personPage,
      title: "Application",
      bodyText: "Application",
      links: [
        {
          index: 0,
          label: "Continue application",
          href: "https://replica.test/application",
          visible: true,
          target: "",
          topOffset: 0,
        },
      ],
    });
    const taskId = f.applications.needsYou.list().rows[0]!.id;
    expect(present.mock.calls).toMatchObject([
      [{ pageKey: key, task: { id: taskId, kind } }],
    ]);
    const solvedForm = "https://replica.test/apply/in-progress";
    f.browser.readApplicationPageBinding.mockResolvedValue({
      ...f.personPage,
      url: solvedForm,
    });
    if (kind === "other" || kind === "sign_in" || kind === "captcha") {
      f.service.continueBindings([key, key], "companion");
    } else {
      await f.service.checkAccess(taskId);
    }
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
    expect(f.execute.mock.calls[1]![1].startingUrl).toBe(solvedForm);
    expect(f.execute.mock.calls[1]![1].reopenFromAddress).not.toBe(true);
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.needsYou.list().total).toBe(0),
    );
    expect(f.browser.focusRetainedApplicationPage).toHaveBeenCalledOnce();
    expect(f.authorizeSending).not.toHaveBeenCalled();
  },
);

it("keeps a stalled Chrome application and reports the command failure outside Needs you", async () => {
  const f = await setup(1);
  Object.assign(f.browser, { hasApplicationPageBinding: () => Promise.resolve(true) });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const detail = "The paired browser did not respond. Page.navigate (request 12, tab 1, 30000 ms).";
  const failed = ApplyExecutionResultSchema.parse({
    ...ready(), state: "failed", companionBrowserId: "paired", companionCommandTimeout: detail, detail,
  });
  expect(f.execute.mock.calls[0]![1].shouldRetainFailedApplicationPage?.(failed)).toBe(true);
  f.releases.shift()!(failed);
  await vi.waitFor(() => expect(f.applications.listApplications().rows[0]?.state).toBe("failed"));
  const row = f.applications.listApplications().rows[0]!;
  expect(row.error).toContain(detail);
  expect(f.applications.getWork(row.id)?.execution).toMatchObject({
    companionBrowserId: "paired", companionCommandTimeout: detail,
  });
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(f.browser.releaseApplicationPageBinding).not.toHaveBeenCalled();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("keeps a blocked paired Chrome tab for Open without showing RPC diagnostics as a personal step", async () => {
  const f = await setup(1);
  vi.useFakeTimers();
  const url = "https://employer.replica.test/jobs/42/apply";
  const instructions = "Finish the security check on the application page.";
  const diagnostic = "Page.getFrameTree (request 166, tab 312, 30000 ms).";
  preparation.finalUrl = url;
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open browser",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      companionBrowserId: "paired",
      companionCommandTimeout: diagnostic,
      replay: { lastUrl: url },
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const row = f.applications.listApplications().rows[0]!;
  const task = f.applications.needsYou.list().rows[0]!;
  expect(row.state).toBe("needs_you");
  expect(task).toMatchObject({
    kind: "captcha",
    pageUrl: url,
    prompt: instructions,
  });
  expect(task.blockedUrl).toBeNull();
  expect(
    f.applications.getWork(row.id)?.execution.companionCommandTimeout,
  ).toBe(diagnostic);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.browser.readApplicationPageWithPerson).toHaveBeenCalledTimes(30);
  for (const call of f.browser.readApplicationPageWithPerson.mock.calls)
    expect(call).toEqual([
      "target_site",
      `application_${row.id}_attempt_${row.attempt}`,
      { onlyIfSendPressed: true },
    ]);
  expect(f.browser.releaseApplicationPageBinding).not.toHaveBeenCalled();
  expect(f.browser.focusRetainedApplicationPage).not.toHaveBeenCalled();
  f.browser.focusRetainedApplicationPage.mockResolvedValueOnce(true);
  expect(await f.service.open(row.id)).toEqual({
    opened: true,
    retained: true,
  });
  expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    `application_${row.id}_attempt_${row.attempt}`,
  );
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("announces a Chrome step in the background and reopens its own posting and profile on Open", async () => {
  const f = await setup(1);
  const present = vi.fn();
  f.deps.presentAccessPage = present;
  const openApplicationHandoff = vi.fn<NonNullable<BrowserSessionRuntime["openApplicationHandoff"]>>()
    .mockResolvedValue(true);
  Object.assign(f.browser, { openApplicationHandoff, isReopenedAccessPage: () => true });
  const instructions = "Finish the consent step in Chrome.";
  const url = "https://employer.replica.test/jobs/42/consent";
  preparation.finalUrl = url;
  preparation.blocker = {
    code: "person_step_required", requiresPerson: true,
    summary: instructions, detail: instructions, nextActionLabel: "Open browser",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(ApplyExecutionResultSchema.parse({
    ...ready(), state: "paused", companionBrowserId: "paired",
  }));
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const row = f.applications.listApplications().rows[0]!;
  const key = `application_${row.id}_attempt_${row.attempt}`;
  expect(f.browser.focusRetainedApplicationPage).not.toHaveBeenCalled();
  expect(openApplicationHandoff).not.toHaveBeenCalled();
  expect(await f.service.open(row.id)).toEqual({ opened: true, retained: false });
  expect(openApplicationHandoff).toHaveBeenCalledExactlyOnceWith("target_site", key, {
    url, detail: instructions, companionBrowserId: "paired",
  });
  f.browser.focusRetainedApplicationPage.mockResolvedValueOnce(true);
  expect(await f.service.open(row.id)).toEqual({ opened: true, retained: true });
  expect(openApplicationHandoff).toHaveBeenCalledOnce();
  expect(present).not.toHaveBeenCalled();
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledOnce();
  preparation.blocker = null;
  f.service.continueBindings([key], "companion");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]?.[1]).toMatchObject({
    companionBrowserId: "paired", startingUrl: url,
  });
  expect(f.execute.mock.calls[1]?.[1].instructions).toContain(
    "The person reopened this step and handed this tab back. Inspect the current page for their changes. Earlier answers and uploads may be missing.",
  );
  expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
  expect(f.authorizeSending).not.toHaveBeenCalled();
  f.releases.shift()!();
});

it("suppresses unattended BrowserPeek focus stealing for quietNeedsYou runs while preserving manual open()", async () => {
  const f = await setup(1);
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: "Complete the security check.",
    detail: "Complete the CAPTCHA.",
    nextActionLabel: "Open browser",
  };
  f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
  await f.service.start();
  f.applications.applyJobs({
    selection: { ids: f.ids },
    quietNeedsYou: true,
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("needs_you"),
  );
  // Parked in Needs you with badge/task, WITHOUT raising BrowserPeek or stealing focus.
  expect(f.applications.needsYou.list().rows).toMatchObject([
    { kind: "captcha" },
  ]);
  expect(f.browser.focusRetainedApplicationPage).not.toHaveBeenCalled();
  expect(f.browser.handApplicationPageToPerson).not.toHaveBeenCalled();

  // Manual open() by the person still raises the retained browser page cleanly.
  const row = f.applications.listApplications().rows[0]!;
  expect(await f.service.open(row.id)).toEqual({
    opened: true,
    retained: true,
  });
  expect(
    f.browser.focusRetainedApplicationPage,
  ).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    `application_${row.id}_attempt_${row.attempt}`,
  );
  expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    `application_${row.id}_attempt_${row.attempt}`,
  );
});

it("reopens a site step at the recorded checkout when its retained tab is gone", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const checkout = "https://replica.test/plans/checkout";
  const instructions = "Decide whether to subscribe before applying.";
  preparation.finalUrl = checkout;
  preparation.blocker = {
    code: "person_step_required",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open the application",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      replay: { lastUrl: "https://replica.test/onboarding" },
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.needsYou.list().rows).toMatchObject([
      {
        kind: "other",
        pageUrl: checkout,
        prompt: instructions,
      },
    ]),
  );
  const [task] = f.applications.needsYou.list().rows;
  expect(task?.blockedUrl).toBeFalsy();
  expect(f.applications.needsYou.counts()).toMatchObject({
    captcha: 0,
    other: 1,
  });
  const row = f.applications.listApplications().rows[0]!;
  await expect(f.service.open(row.id)).resolves.toEqual({
    opened: true,
    retained: false,
  });
  expect(f.browser.openSession).toHaveBeenCalledWith("target_site", {
    targetUrl: checkout,
  });
  const present = vi.fn();
  f.deps.presentAccessPage = present;
  await f.service.open(row.id, task!.id);
  expect(present.mock.calls).toMatchObject([
    [{ task: { id: task!.id }, reopenUrl: checkout }],
  ]);
  expect(f.browser.openSession).toHaveBeenCalledOnce();
  expect(f.applications.retryAccessForPerson(row.id, row.attempt)).toBe(true);
  expect(f.applications.needsYou.details(task!.id)?.checkPending).toBe(true);
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  await f.service.checkAccess(task!.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]?.[1].startingUrl).toBe(checkout);
  expect(f.execute.mock.calls[1]?.[1].reopenFromAddress).toBe(true);
  expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
});

it.each(["missing", "failed"] as const)(
  "keeps a CAPTCHA item usable when showing its page %s",
  async (outcome) => {
    const f = await setup(1);
    preparation.blocker = {
      code: "security_challenge",
      requiresPerson: true,
      summary: "The site is running a security check.",
      detail: "Complete the CAPTCHA.",
      nextActionLabel: "Open browser",
    };
    if (outcome === "failed")
      f.browser.focusRetainedApplicationPage.mockRejectedValueOnce(
        new Error("The page is unavailable."),
      );
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.browser.focusRetainedApplicationPage).toHaveBeenCalledOnce(),
    );
    expect(f.applications.listApplications().rows[0]?.state).toBe("needs_you");
    expect(f.applications.needsYou.list().rows).toMatchObject([
      { kind: "captcha" },
    ]);
    expect(f.browser.handApplicationPageToPerson).not.toHaveBeenCalled();
    expect(f.browser.reloadApplicationPageBinding).not.toHaveBeenCalled();
    f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
    const row = f.applications.listApplications().rows[0]!;
    expect((await f.service.open(row.id)).opened).toBe(true);
    expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledWith(
      "target_site",
      `application_${row.id}_attempt_${row.attempt}`,
    );
  },
);

it("keeps a live CAPTCHA wizard and falls back to its public employer entry after tab loss", async () => {
  const f = await setup(1);
  const posting = "https://careers.replica.test/job?gh_jid=4965522101";
  preparation.finalUrl = "https://careers.replica.test/job/apply/review?token=expired";
  preparation.handoffEntryUrl = posting;
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: "Complete verification on the form.",
    detail: "Complete verification on the form.",
    nextActionLabel: "Open browser",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }));
  await vi.waitFor(() =>
    expect(f.applications.needsYou.list().rows).toMatchObject([
      { kind: "captcha", pageUrl: posting },
    ]),
  );
  const row = f.applications.listApplications().rows[0]!;
  const task = f.applications.needsYou.list().rows[0]!;
  f.browser.focusRetainedApplicationPage.mockResolvedValueOnce(true);
  await expect(f.service.open(row.id, task.id)).resolves.toEqual({
    opened: true, retained: true,
  });
  expect(f.browser.openSession).not.toHaveBeenCalled();
  f.browser.focusRetainedApplicationPage.mockResolvedValue(false);
  await expect(f.service.open(row.id, task.id)).resolves.toEqual({
    opened: true, retained: false,
  });
  expect(f.browser.openSession).toHaveBeenCalledExactlyOnceWith("target_site", {
    targetUrl: posting,
  });
  expect(f.execute).toHaveBeenCalledOnce();
});

it("persists the sanitized full employer form URL on in-Nestor CAPTCHA Needs you cards and reopens it if the retained tab is gone", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const rawFormUrl =
    "https://careers.replica.test/apply/role-9876/fullstack-engineer?source=board&__cf_chl_tk=secret_chl&token=secret_tok#challenge";
  const expectedSanitizedUrl =
    "https://careers.replica.test/apply/role-9876/fullstack-engineer?source=board";
  const instructions =
    "Form fields and CV are ready; complete the reCAPTCHA on the open tab and press Check again.";
  preparation.finalUrl = rawFormUrl;
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open browser",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      replay: { lastUrl: rawFormUrl },
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.needsYou.list().rows).toMatchObject([
      {
        kind: "captcha",
        pageUrl: expectedSanitizedUrl,
        scope: { siteOrigin: "https://careers.replica.test" },
        prompt: instructions,
      },
    ]),
  );
  const [task] = f.applications.needsYou.list().rows;
  expect(task?.blockedUrl).toBeFalsy();

  const row = f.applications.listApplications().rows[0]!;
  const work = f.applications.getWork(row.id);
  expect(work?.reviewCard?.pageUrl).toBe(expectedSanitizedUrl);
  expect(work?.execution.replay.lastUrl).toBe(expectedSanitizedUrl);
  await expect(f.service.open(row.id)).resolves.toEqual({
    opened: true,
    retained: false,
  });
  expect(f.browser.openSession).toHaveBeenCalledWith("target_site", {
    targetUrl: expectedSanitizedUrl,
  });

  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  await f.service.checkAccess(task!.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]?.[1].startingUrl).toBe(expectedSanitizedUrl);
  expect(f.execute.mock.calls[1]?.[1].reopenFromAddress).toBe(true);
});

it.each(["signIn", "createAccounts", "solveCaptchas"] as const)(
  "resumes %s after new permission/input, without repeating an unchanged unsuccessful step",
  async (permission) => {
    const f = await setup(1);
    const allOff = {
      solveCaptchas: false,
      signIn: false,
      googleSignIn: false,
      createAccounts: false,
    };
    f.seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      browserPermissions: allOff,
    });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const captcha = permission === "solveCaptchas";
    const label = captcha ? "I am not a robot" : "Password";
    const action =
      permission === "createAccounts" ? "Create account" : "Sign in";
    const page: RawApplyPage = {
      ...f.personPage,
      title: action,
      bodyText: captcha ? label : action,
      controls: [
        {
          index: 0,
          tagName: "input",
          inputType: captcha ? "checkbox" : "password",
          role: "",
          id: "test-input",
          name: "test-input",
          label,
          groupLabel: "",
          placeholder: "",
          autocomplete: "",
          required: true,
          invalid: false,
          validationMessage: "",
          disabled: false,
          readOnly: false,
          visible: true,
          value: "",
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
        },
      ],
      actions: captcha
        ? []
        : [
            {
              index: 0,
              label: action,
              visible: true,
              disabled: false,
              submitsForm: true,
              formMethod: "POST",
              formAction: "https://replica.test/session",
            },
          ],
    };
    preparation.blocker = {
      code: captcha
        ? "security_challenge"
        : permission === "createAccounts"
          ? "account_creation_required"
          : "site_login_required",
      requiresPerson: true,
      summary: action,
      detail: action,
      nextActionLabel: "Open browser",
    };
    f.browser.readApplicationPageBinding.mockResolvedValue(page);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(
        f.applications.listApplications({ state: "needs_you" }).rows,
      ).toHaveLength(1),
    );
    const task = f.applications.needsYou.list().rows[0]!;
    await f.service.checkAccess(task.id);
    f.seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      browserPermissions: { ...allOff, [permission]: true },
    });
    if (!captcha) {
      await f.service.checkAccess(task.id);
      expect(f.execute).toHaveBeenCalledTimes(1);
      page.controls[0]!.value = "synthetic-password";
    }
    await f.service.checkAccess(task.id);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(
        f.applications.listApplications({ state: "needs_you" }).rows,
      ).toHaveLength(1),
    );
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.authorizeSending).not.toHaveBeenCalled();
  },
);

it("the person's word settles a send the app could not confirm, with or without its receipt", async () => {
  const f = await setup(2);
  f.applications.applyJobs({ selection: { ids: f.ids } });
  // The app closed during both sends, so neither left a receipt.
  const sent = f.applications.claimNext()!;
  f.applications.beginSubmission(sent.id, sent.attempt);
  const notSent = f.applications.claimNext()!;
  f.applications.beginSubmission(notSent.id, notSent.attempt);
  await f.service.start();
  expect(f.applications.getApplication(sent.id)?.state).toBe("uncertain");
  expect(f.applications.getSubmissionReceipt(sent.id)).toBeNull();

  expect(await f.service.resolveUncertainByPerson(sent.id, true)).toBe(true);
  expect(f.applications.getApplication(sent.id)?.state).toBe("submitted");
  expect(f.jobs.getJob(sent.jobId)?.stage).toBe("applied");
  expect(f.applications.getSubmissionReceipt(sent.id)).toMatchObject({
    outcome: "submitted",
    evidence: [expect.objectContaining({ kind: "operator_confirmation" })],
  });

  expect(await f.service.resolveUncertainByPerson(notSent.id, false)).toBe(
    true,
  );
  expect(f.applications.getApplication(notSent.id)?.state).toBe("stopped");
  expect(f.jobs.getJob(notSent.jobId)?.stage).toBe("resume");
  // A settled row takes no second word. Only the person's own Apply takes
  // the unsent one again; the sent one stays sent.
  expect(await f.service.resolveUncertainByPerson(sent.id, false)).toBe(false);
  expect(f.authorizeSending).not.toHaveBeenCalled();
  expect(f.applications.applyJobs({ selection: { ids: f.ids } }).queued).toBe(
    1,
  );
  expect(f.applications.getApplication(sent.id)?.state).toBe("submitted");
});

function sendEnvelope(jobId: number, sha256: string) {
  const content = {
    version: 1 as const,
    answerPolicy: {
      approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user" as const,
    },
  };
  return ApplicationAuthorityEnvelopeSchema.parse({
    id: "grounding-authority",
    mode: "confirm_before_submit",
    status: "active",
    revision: 1,
    scope: { campaignId: null, jobIds: [String(jobId)] },
    maxApplicationsPerRun: 1,
    intermediateMutationsAuthorized: true,
    revokedAt: null,
    allowedResumeSha256: [sha256],
    allowedOrigins: ["https://replica.test"],
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    decisionPolicy: {
      ...content,
      revision: 1,
      digest: createHash("sha256")
        .update(serializeApplicationAuthorityDecisionPolicyForDigest(content))
        .digest("hex"),
    },
  });
}

// Captured from the ledgerleaf replica (2026-11-03): a retained "Salary
// currency" and "Years of analysis experience" in a Compensation step, both
// answered by the person's saved form answers, were refused at Send and the
// application was silently stopped.

// Captured ledgerleaf receipt (candidate 2): two work-history rows held the
// same Profile record and were sent. Such a form is never sent; distinct
// records are (council D2).

it("Send for me resumes after two Needs-you answers and forwards only the final target once", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  f.deps.instructionMode = () => Promise.resolve("autonomous_submit");
  let authority: ReturnType<typeof sendEnvelope> | null = null;
  f.authorizeSending.mockImplementation(async ({ artifact, application }) => {
    if (!authority) {
      authority = {
        ...sendEnvelope(application.jobId, artifact.sha256!),
        mode: "autonomous_submit",
      };
      await guards.commitApplicationAuthorityEnvelope({
        envelope: authority,
        expectedRevision: null,
      });
    }
    return authority;
  });
  const observation = {
    identity: { id: "current-form", revision: 1, digest: "a".repeat(64) },
    page: { origin: "https://replica.test", safePath: "/jobs/0" },
    complete: true,
    controls: [
      {
        identity: { ref: "final-control-5", signature: "c".repeat(64) },
        ordinal: 5,
        kind: "button" as const,
        label: "Submit Application",
        formIndex: -1,
        action: { origin: "https://replica.test", safePath: "/jobs/0" },
      },
    ],
  };
  const observe = vi.fn<
    NonNullable<BrowserSessionRuntime["observeApplicationForm"]>
  >(() => Promise.resolve(observation));
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    const allowed = await input.veto({
      observation,
      control: observation.controls[0]!,
    });
    expect(allowed).toBe(true);
    return {
      outcome: "submitted",
      reason: "employer_confirmation",
      observation,
      control: observation.controls[0]!,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [],
      },
      confirmation: {
        observedAt: new Date().toISOString(),
        destination: observation.page,
        summary: "The employer confirmed receipt.",
      },
    };
  });
  Object.assign(f.browser, {
    observeApplicationForm: observe,
    executeExactlyOneFinalAction: action,
  });
  f.browser.readApplicationPageBinding.mockResolvedValue({
    ...f.personPage,
    bodyText: "Completed application",
    actions: [
      {
        ref: "a0",
        index: 0,
        label: "Upload file",
        visible: true,
        disabled: false,
      },
      {
        ref: "a5",
        index: 5,
        label: "Submit Application",
        visible: true,
        disabled: false,
      },
    ],
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "motivation",
          prompt: "Why do you want to join us?",
          kind: "other",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
        {
          id: "story",
          prompt: "Tell us about a time you solved a problem",
          kind: "other",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(2));
  for (const task of f.applications.needsYou.list().rows)
    f.applications.needsYou.answer({
      id: task.id,
      answer: "The person's unchanged recorded answer.",
      remember: true,
    });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("submitted"),
  );
  expect(observe).toHaveBeenCalledWith(
    "target_site",
    expect.objectContaining({
      finalActionTargets: [{ ref: "submit", label: "Apply" }],
    }),
  );
  expect(action).toHaveBeenCalledOnce();
  expect(f.applications.needsYou.list().total).toBe(0);
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();
  expect(action).toHaveBeenCalledOnce();
  expect(f.onError).not.toHaveBeenCalled();
});

it("opening an account child leaves the application record unchanged", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  const error =
    "An account window is open for this application; finish or close it first.";
  f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
  f.browser.handApplicationPageToPerson.mockResolvedValueOnce({
    ok: false,
    error,
  });
  await expect(f.service.open(row.id)).rejects.toThrow(error);
  expect(f.applications.getApplication(row.id)).toEqual(row);
  expect(f.authorizeSending).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(f.onError).not.toHaveBeenCalled();

  // Once the account child closes, Open hands off cleanly without leaving a stale lock.
  f.browser.handApplicationPageToPerson.mockResolvedValueOnce(undefined);
  expect(await f.service.open(row.id)).toEqual({
    opened: true,
    retained: true,
  });
  expect(f.applications.getApplication(row.id)).toEqual(row);
});

it("failed handoff on a Needs you access page surfaces the error without binding presentAccessPage or mutating the record", async () => {
  const f = await setup(1);
  const present = vi.fn();
  f.deps.presentAccessPage = present;
  const error =
    "An account window is open for this application; finish or close it first.";
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: "Complete the security check.",
    detail: "Complete the CAPTCHA.",
    nextActionLabel: "Open browser",
  };
  f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
  f.browser.handApplicationPageToPerson.mockResolvedValue({ ok: false, error });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("needs_you"),
  );
  await vi.waitFor(() =>
    expect(f.browser.handApplicationPageToPerson).toHaveBeenCalledTimes(1),
  );
  const row = f.applications.listApplications().rows[0]!;
  const task = f.applications.needsYou.accessForApplication(row.id)[0]!;
  expect(present).not.toHaveBeenCalled();

  await expect(f.service.open(row.id, task.id)).rejects.toThrow(error);
  expect(present).not.toHaveBeenCalled();
  expect(f.applications.getApplication(row.id)).toEqual(row);
  expect(f.onError).not.toHaveBeenCalled();

  // Once the account child closes, Open binds the requested access task.
  f.browser.handApplicationPageToPerson.mockResolvedValue(undefined);
  expect(await f.service.open(row.id, task.id)).toEqual({
    opened: true,
    retained: true,
  });
  expect(present).toHaveBeenCalledExactlyOnceWith({
    application: row,
    pageKey: `application_${row.id}_attempt_${row.attempt}`,
    task,
  });
});

it.each([false, true])(
  "recovers this application's older live owner past a failed attempt without its replay or attachment claims (newer tab closes=%s)",
  async (closes) => {
    const f = await setup(1);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
    );
    const first = f.applications.listApplications().rows[0]!;
    f.applications.reprepareForReview(first.id, first.attempt, "Recheck");
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "failed",
        detail: "A different attempt failed",
      }),
    );
    await vi.waitFor(() =>
      expect(f.applications.getApplication(first.id)?.state).toBe("failed"),
    );
    let newerLive = closes;
    const has = vi.fn((_source: string, key: string) =>
      Promise.resolve(
        key === `application_${first.id}_attempt_1` ||
          (newerLive && key === `application_${first.id}_attempt_2`),
      ),
    );
    Object.assign(f.browser, { hasApplicationPageBinding: has });
    f.browser.readApplicationPageBinding.mockResolvedValue({
      ...f.personPage,
      url: "https://replica.test/kept-step",
    });
    f.browser.transferApplicationPageBinding.mockClear();
    if (closes)
      f.browser.transferApplicationPageBinding.mockImplementation(
        (_source, key) => {
          if (key.endsWith("_attempt_2")) {
            newerLive = false;
            return Promise.resolve(false);
          }
          return Promise.resolve(true);
        },
      );
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
    expect(has.mock.calls.map(([, key]) => key)).toEqual(
      closes
        ? [
            `application_${first.id}_attempt_2`,
            `application_${first.id}_attempt_2`,
            `application_${first.id}_attempt_1`,
          ]
        : [
            `application_${first.id}_attempt_2`,
            `application_${first.id}_attempt_1`,
          ],
    );
    expect(f.browser.transferApplicationPageBinding).toHaveBeenLastCalledWith(
      "target_site",
      `application_${first.id}_attempt_1`,
      `application_${first.id}_attempt_3`,
    );
    expect(f.execute.mock.calls[2]![1].startingUrl).toBe(
      "https://replica.test/kept-step",
    );
    expect(preparation.replays.at(-1)).toBeNull();
    expect(preparation.earlierFiles.at(-1)).toEqual([]);
    expect(preparation.activities.at(-1)).toEqual([]);
    f.releases.shift()!();
  },
);

it("does not consider another application's live key when this application's prior keys are gone", async () => {
  const f = await setup(1);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "failed" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("failed"),
  );
  const row = f.applications.listApplications().rows[0]!;
  const has = vi.fn((_source: string, key: string) =>
    Promise.resolve(key === `application_${row.id + 1}_attempt_1`),
  );
  Object.assign(f.browser, { hasApplicationPageBinding: has });
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(has).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    `application_${row.id}_attempt_1`,
  );
  expect(f.browser.transferApplicationPageBinding).not.toHaveBeenCalled();
  f.releases.shift()!();
});

it.each(["submitted", "uncertain"] as const)(
  "a current %s result appearing during owner lookup is preserved without adoption or new execution",
  async (state) => {
    const f = await setup(1);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({ ...ready(), state: "failed" }),
    );
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("failed"),
    );
    const first = f.applications.listApplications().rows[0]!;
    const adopt = vi.fn(() => Promise.resolve(true));
    Object.assign(f.browser, {
      adoptApplicationPageOwnership: adopt,
      hasApplicationPageBinding: vi.fn(() => {
        f.jobs
          .sql("UPDATE applications SET state=? WHERE id=?")
          .run(state, first.id);
        return Promise.resolve(true);
      }),
    });
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() =>
      expect(f.applications.getApplication(first.id)?.state).toBe(state),
    );
    expect(adopt).not.toHaveBeenCalled();
    expect(f.browser.transferApplicationPageBinding).not.toHaveBeenCalled();
    expect(f.execute).toHaveBeenCalledOnce();
  },
);

it.each([false, true])(
  "unattachable live owner is adopted under the current attempt without execution; send-evidence refusal stops (refused=%s)",
  async (refused) => {
    const f = await setup(1);
    vi.useFakeTimers();
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({ ...ready(), state: "failed" }),
    );
    await vi.waitFor(() =>
      expect(f.applications.listApplications().rows[0]?.state).toBe("failed"),
    );
    const first = f.applications.listApplications().rows[0]!;
    let owner = `application_${first.id}_attempt_1`;
    const adopt = vi.fn((_source: string, old: string, next: string) => {
      expect(old).toBe(owner);
      if (refused) return Promise.resolve(false);
      owner = next;
      return Promise.resolve(true);
    });
    Object.assign(f.browser, {
      hasApplicationPageBinding: vi.fn((_source: string, key: string) =>
        Promise.resolve(key === owner),
      ),
      adoptApplicationPageOwnership: adopt,
    });
    f.browser.transferApplicationPageBinding.mockResolvedValue(false);
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() =>
      expect(f.applications.getApplication(first.id)).toMatchObject({
        attempt: 2,
        state: "failed",
      }),
    );
    expect(adopt).toHaveBeenCalledExactlyOnceWith(
      "target_site",
      `application_${first.id}_attempt_1`,
      `application_${first.id}_attempt_2`,
    );
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.applications.needsYou.list().total).toBe(0);
    expect(f.applications.getApplication(first.id)?.error).toContain(
      refused ? "send may have been pressed" : "could not attach automation",
    );
  },
);

it("Send for me passes submit_when_ready without dead recheck plumbing and deduplicates repeated confirmed send outcomes", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  f.authorizeSending.mockImplementation(async ({ artifact, application }) => {
    const envelope = {
      ...sendEnvelope(application.jobId, artifact.sha256!),
      mode: "autonomous_submit" as const,
      intermediateMutationsAuthorized: false,
    };
    await guards.commitApplicationAuthorityEnvelope({
      envelope,
      expectedRevision: null,
    });
    return envelope;
  });
  const pageUrl = "https://replica.test/jobs/0/apply";
  const control = {
    identity: { ref: "submit", signature: "c".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: -1,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "a".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  const action: NonNullable<
    BrowserSessionRuntime["executeExactlyOneFinalAction"]
  > = async (_source, input) => {
    expect(await input.veto({ observation, control })).toBe(true);
    return {
      outcome: "submitted",
      reason: "employer_confirmation",
      observation,
      control,
      confirmation: {
        observedAt: new Date().toISOString(),
        destination: {
          origin: "https://replica.test",
          safePath: "/jobs/0/thanks",
        },
        summary: "Application submitted",
      },
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: {
          origin: "https://replica.test",
          safePath: "/jobs/0/thanks",
        },
        urlChanged: true,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [],
      },
    };
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });

  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const input = f.execute.mock.calls[0]![1];
  expect(input.mode).toBe("submit_when_ready");
  expect(input.recheckIntermediateMutationAuthority).toBeUndefined();
  expect(input.intermediateMutationsAuthorized).toBeUndefined();

  // Browser click immediately records a submitted outcome.
  const sent = await preparation.submitApplication!({
    callId: "submit-once",
    actionRef: "submit",
    actionLabel: "Submit",
  });
  expect(sent.outcome).toBe("submitted");
  expect(sent.sendCallId).toBeDefined();

  // Model calling record_send_outcome(confirmed) for the same sendCallId must not insert a 2nd submitted row.
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: sent.sendCallId!,
      outcome: "confirmed",
      evidence: "Thank you for applying!",
      pageUrl,
    }),
  ).toMatchObject({ recorded: true, sendCallId: sent.sendCallId });

  // finish.sendOutcome with inferSendCallId: true must also reuse the existing submitted row instead of inserting a synthetic reported_ row.
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "finish-call",
      inferSendCallId: true,
      outcome: "confirmed",
      evidence: "Thank you for applying!",
      pageUrl,
    }),
  ).toMatchObject({ recorded: true, sendCallId: sent.sendCallId });

  const outcomes = await guards.listSubmissionOutcomeRecords({
    jobId: String(f.ids[0]!),
  });
  expect(
    outcomes.filter((entry) => entry.outcome === "submitted"),
  ).toHaveLength(1);
  expect(outcomes).toHaveLength(1);
});

it("a retryable raw classifier outage retains only its current page and creates no personal question", async () => {
  const f = await setup(1);
  preparation.technicalFailure = true;
  Object.assign(f.browser, {
    hasApplicationPageBinding: (_source: string, key: string) =>
      Promise.resolve(key.endsWith("_attempt_1")),
  });
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const first = f.applications.listApplications().rows[0]!;
  const failed = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "failed",
    summary: "Nestor could not read",
    detail: "Provider temporarily unavailable",
  });
  const retain = f.execute.mock.calls[0]![1].shouldRetainFailedApplicationPage;
  expect(retain?.(failed)).toBe(true);
  expect(retain?.({ ...failed, submittedAt: new Date().toISOString() })).toBe(
    false,
  );
  expect(retain?.({ ...failed, state: "submitted" })).toBe(false);
  f.releases.shift()!(failed);
  await vi.waitFor(() =>
    expect(f.applications.getApplication(first.id)?.state).toBe("failed"),
  );
  expect(f.applications.getApplication(first.id)?.error).toContain(
    "page and your answers are kept",
  );
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(f.browser.releaseApplicationPageBinding).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledOnce();
  // A completed failed attempt can no longer extend its own page lifetime.
  expect(retain?.(failed)).toBe(false);
  preparation.technicalFailure = false;
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.applications.getApplication(first.id)?.attempt).toBe(
    first.attempt + 1,
  );
  expect(f.browser.transferApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    `application_${first.id}_attempt_${first.attempt}`,
    `application_${first.id}_attempt_${first.attempt + 1}`,
  );
  f.releases.shift()!();
});

// Council D1: the Send caller hands the checker every card answer with its
// field key, this attempt's stored step receipts and the review page's rows.
// A step it cannot bind keeps the whole send Ready with nothing discarded.

// Council D1 positive at the Send caller: the native case-2 shape. Seven card
// answers bind through this attempt's persisted receipts, the review page's
// rows and current sources (Profile literals, the reporting answer, the
// site-prefilled referral and both read-only echoes), and the one final
// action goes out.
it("Send binds the seven earlier-step answers of a numbered form through its stored receipts and sends once", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  const resume =
    "Jamie Example\nEmail: jamie@clientnest.example\nFrontend Engineer (fictional)\nReporting routine: I submit weekly reports\n";
  Object.assign(f.seed.profile, {
    firstName: "Jamie",
    lastName: "Example",
    fullName: "Jamie Example",
    email: "jamie@clientnest.example",
    applicationIdentity: {
      ...f.seed.profile.applicationIdentity,
      preferredEmail: "jamie@clientnest.example",
    },
    baseResume: { ...f.seed.profile.baseResume, textContent: resume },
  });
  let envelope: ReturnType<typeof sendEnvelope> | null = null;
  f.authorizeSending.mockImplementation(async ({ artifact, application }) => {
    if (envelope) return envelope;
    envelope = {
      ...sendEnvelope(application.jobId, artifact.sha256!),
      mode: "autonomous_submit" as const,
    };
    await guards.commitApplicationAuthorityEnvelope({
      envelope,
      expectedRevision: null,
    });
    return envelope;
  });
  const url = "https://replica.test/jobs/0";
  const key = (step: number, prompt: string) =>
    `${url}|Step ${step} of 3|${prompt.toLowerCase()}|${prompt}`;
  const ECHO = (label: string) => `${label} (repeated question on step 2)`;
  const card = [
    [1, "First name", "Jamie"],
    [1, "Last name", "Example"],
    [1, "Email", "jamie@clientnest.example"],
    [1, "Referral code", "LOCAL-REFERRAL-27"],
    [2, ECHO("First name"), "Jamie"],
    [2, ECHO("Referral code"), "LOCAL-REFERRAL-27"],
    [2, "Describe your reporting routine", "I submit weekly reports"],
  ] as const;
  preparation.answers = card.map(([step, question, answer], index) => ({
    question,
    answer,
    source: index === 6 ? "Written for this application" : "Profile",
    written: index === 6,
    groundedIn: [],
    fieldKey: key(step, question),
  }));
  // Ready for the person's Send, as Send for me leaves a form it could not
  // confirm; the Send-time check is the same either way.
  preparation.notReadyToSend = true;
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const pending = f.applications.listApplications().rows[0]!;
  const resultId = `application_${pending.id}_attempt_${pending.attempt}`;
  const field = (
    step: number,
    label: string,
    value: string,
    provenance: "executor_write" | "site_unchanged",
    extra: Record<string, unknown> = {},
  ) => ({
    fieldKey: key(step, label),
    label,
    groupLabel: "",
    sectionPath: [],
    hint: "",
    placeholder: "",
    kind: "text" as const,
    answerControlType: "text" as const,
    choiceGroupKey: null,
    options: [],
    required: true,
    readOnly: false,
    questionKind: "other" as const,
    attestationKind: null,
    repeatedQuestion: null,
    telInput: false,
    urlInput: false,
    value,
    provenance,
    ...extra,
  });
  const echo = (label: string, value: string) =>
    field(2, ECHO(label), value, "site_unchanged", {
      readOnly: true,
      repeatedQuestion: { prompt: ECHO(label), step: "step 2" },
      ...(label === "Referral code" ? { required: false } : {}),
    });
  const receipt = (stepIndex: number, fields: ReturnType<typeof field>[]) => ({
    kind: "advance" as const,
    resultId,
    url,
    origin: "https://replica.test",
    stepIndex,
    stepTotal: 3,
    stepLabel: `Step ${stepIndex} of 3`,
    frame: null,
    instructions: `Step ${stepIndex} of 3`,
    fields,
    at: "2026-11-04T01:00:00.000Z",
  });
  const receipts = [
    receipt(1, [
      field(1, "First name", "Jamie", "executor_write"),
      field(1, "Last name", "Example", "executor_write"),
      field(1, "Email", "jamie@clientnest.example", "executor_write"),
      field(1, "Referral code", "LOCAL-REFERRAL-27", "site_unchanged", {
        required: false,
      }),
    ]),
    receipt(2, [
      echo("First name", "Jamie"),
      echo("Referral code", "LOCAL-REFERRAL-27"),
      field(
        2,
        "Describe your reporting routine",
        "I submit weekly reports",
        "executor_write",
        { kind: "long_text" },
      ),
    ]),
  ];
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "ready",
      summary: "Ready",
      detail: "Filled form",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Open form",
      stepReceipts: receipts,
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  // The receipts survive the store exactly as the run recorded them.
  expect(f.applications.getWork(row.id)?.execution.stepReceipts).toEqual(
    receipts,
  );
  f.browser.readApplicationPageBinding.mockResolvedValue({
    ...f.personPage,
    url,
    title: "Review",
    bodyText: "Step 3 of 3\nReview your application",
    summaryRows: [
      { label: "First name", value: "Jamie" },
      { label: "Last name", value: "Example" },
      { label: "Email", value: "jamie@clientnest.example" },
      { label: "Referral code", value: "LOCAL-REFERRAL-27" },
      { label: "Reporting routine", value: "I submit weekly reports" },
    ],
    actions: [
      {
        ref: "a0",
        index: 0,
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ],
  });
  const reads: string[] = [];
  f.deps.aiClient = {
    ...f.deps.aiClient,
    chatWithTools: vi.fn<
      NonNullable<ApplicationServiceDeps["aiClient"]["chatWithTools"]>
    >((messages, tools) => {
      const name = tools[0]!.function.name;
      const payload = JSON.parse(
        String(messages.find((message) => message.role === "user")?.content),
      ) as unknown;
      if (name === "report_question_kinds") {
        const questions = payload as { index: number; question: string }[];
        reads.push(...questions.map((question) => question.question));
        return Promise.resolve({
          toolCalls: [
            {
              id: "read",
              type: "function" as const,
              function: {
                name,
                arguments: JSON.stringify({
                  plainIndexes: questions.map((question) => question.index),
                  flagged: [],
                  tags: questions.map(({ index, question }) => ({
                    index,
                    kind: /reporting/iu.test(question)
                      ? "factual_summary"
                      : "other",
                    country: null,
                    sourceId: /^first name/iu.test(question)
                      ? "profile.firstName"
                      : /^last name/iu.test(question)
                        ? "profile.lastName"
                        : /^email/iu.test(question)
                          ? "profile.email"
                          : /reporting/iu.test(question)
                            ? "resume.text"
                            : null,
                  })),
                }),
              },
            },
          ],
        });
      }
      const answers =
        (payload as { answers?: { proposedAnswer: string }[] }).answers ?? [];
      return Promise.resolve({
        toolCalls: [
          {
            id: "check",
            type: "function" as const,
            function: {
              name,
              arguments: JSON.stringify({
                checks: answers.map((answer, index) => ({
                  index,
                  supported:
                    answer.proposedAnswer === "I submit weekly reports",
                  reason: "The resume states this.",
                  evidence: [
                    {
                      kind: "applicant_fact",
                      claim: answer.proposedAnswer,
                      source: "resume",
                      path: "",
                      quote: "Reporting routine: I submit weekly reports",
                    },
                  ],
                })),
              }),
            },
          },
        ],
      });
    }),
  };
  const observation = {
    identity: { id: "review-form", revision: 1, digest: "a".repeat(64) },
    page: { origin: "https://replica.test", safePath: "/jobs/0" },
    complete: true,
    controls: [
      {
        identity: { ref: "final-control-0", signature: "c".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Submit application",
        formIndex: -1,
        action: { origin: "https://replica.test", safePath: "/jobs/0" },
      },
    ],
  };
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    expect(
      await input.veto({ observation, control: observation.controls[0]! }),
    ).toBe(true);
    return {
      outcome: "submitted",
      reason: "employer_confirmation",
      observation,
      control: observation.controls[0]!,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [],
      },
      confirmation: {
        observedAt: new Date().toISOString(),
        destination: observation.page,
        summary: "Application received.",
      },
    };
  });
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });
  // The person's Send runs the model on the retained page with every
  // earlier-step answer as the reviewed state, and it sends once.
  preparation.notReadyToSend = false;
  const sent = f.service.sendPrepared(row.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(
    (preparation.replays.at(-1) as { answers: unknown[] }).answers,
  ).toHaveLength(7);
  f.releases.shift()!();
  expect(await sent).toBe(true);
  expect(action).toHaveBeenCalledOnce();
  expect(f.applications.getApplication(row.id)?.state).toBe("submitted");
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(reads).toEqual([]);
  expect(f.onError).not.toHaveBeenCalled();
});

it("carries the original current-field binding through a remembered local answer on continuation", async () => {
  const f = await setup(1);
  const question = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    questions: [
      {
        id: "availability",
        prompt: "Saturday hours 09:00–17:00",
        kind: "other",
        answerControlType: "text",
        answerOptions: [],
        detectedAt: new Date().toISOString(),
        currentFieldBinding: {
          pageUrl: "https://replica.test/jobs/0",
          targetHash: "a".repeat(64),
          instructionsHash: "b".repeat(64),
        },
      },
    ],
  }).questions[0]!;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [question],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("needs_you"),
  );
  const task = f.applications.needsYou.list().rows[0]!;
  f.applications.needsYou.answer({ id: task.id, answer: "8", remember: true });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const answers = await preparation.readAnswers!([
    { ...question, prompt: "Saturday hours 09:00 — 17:00" },
  ]);
  expect(
    answers.find((a) => a.id.startsWith("application_"))?.applicationScope
      ?.currentFieldBinding,
  ).toEqual(question.currentFieldBinding);
  f.releases.shift()!();
});

it("a technical failure keeps Try again visible while a separate genuine question stays open", async () => {
  const f = await setup(1);
  preparation.technicalFailure = true;
  Object.assign(f.browser, {
    hasApplicationPageBinding: (_source: string, key: string) =>
      Promise.resolve(key.endsWith("_attempt_1")),
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const paused = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    questions: [
      {
        id: "missing-contact",
        prompt: "Preferred contact time",
        kind: "other",
        answerControlType: "text",
        answerOptions: [],
        detectedAt: new Date().toISOString(),
      },
    ],
  });
  expect(
    f.execute.mock.calls[0]![1].shouldRetainFailedApplicationPage?.(paused),
  ).toBe(true);
  f.releases.shift()!(paused);
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("failed"),
  );
  expect(f.applications.needsYou.list().rows.map((q) => q.prompt)).toEqual([
    "Preferred contact time",
  ]);
  expect(f.browser.releaseApplicationPageBinding).not.toHaveBeenCalled();
});

it("hands application and tracker interview history to the apply preparer", async () => {
  const f = await setup(2);
  f.applications.applyJobs({ selection: { ids: f.ids } });
  f.jobs
    .sql(
      "INSERT INTO tracker_events (job_id,kind,at,title,body) VALUES (?,'interview',?,'Prior interview','Spoke with the team')",
    )
    .run(f.ids[1]!, Date.now());
  preparation.histories.length = 0;
  await f.service.start();
  await vi.waitFor(() =>
    expect(preparation.histories.length).toBeGreaterThan(0),
  );
  const { history } = await preparation.histories[0]!(
    "https://apply.replica.test",
  );
  expect(
    history?.applications.some(
      (entry) => entry.source === "applications" && entry.jobId === f.ids[1],
    ),
  ).toBe(true);
  const tracked = history?.tracker.find((entry) => entry.jobId === f.ids[1]);
  expect(tracked?.source).toBe("tracker");
  expect(tracked?.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        title: "Prior interview",
        body: "Spoke with the team",
      }),
    ]),
  );
});

it.each(["light", "tailored", "aggressive"] as const)(
  "%s rewrites an approved legacy draft before Apply can attach its old PDF",
  async (level) => {
    const f = await setup(1, undefined, { draft: { level, approve: true } });
    const id = f.ids[0]!;
    const legacy = f.resumes.get(id)!;
    const draft = { ...legacy.draft!, writerVersion: undefined };
    draft.sections.push(
      ResumeDraftSectionSchema.parse({
        id: "legacy_skills",
        kind: "skills",
        label: "Core skills",
        origin: "ai_generated",
        sortOrder: 8,
        updatedAt: draft.updatedAt,
        bullets: [
          {
            id: "section_skills_listing_skill_1",
            text: "Old Customer Incorporated",
            included: true,
            origin: "ai_generated",
            updatedAt: draft.updatedAt,
          },
        ],
      }),
    );
    f.jobs
      .sql("UPDATE resumes SET draft_json=? WHERE job_id=?")
      .run(JSON.stringify(draft), id);
    f.jobs
      .sql("UPDATE job_details SET facts_json=? WHERE job_id=?")
      .run(JSON.stringify({ fullListingRead: true }), id);
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      async (input: Parameters<typeof base.createResumeDraft>[0]) => ({
        ...(await base.createResumeDraft(input)),
        summary: "Freshly written for this replica job.",
        coreSkills: ["TypeScript"],
      }),
    );
    f.deps.aiClient = { ...base, createResumeDraft };
    f.deps.documentManager.listResumeTemplates = () => [];
    f.applications.applyJobs(
      { selection: { ids: [id] } },
      "confirm_before_submit",
    );
    await f.service.start();
    if (level === "aggressive") {
      await vi.waitFor(() =>
        expect(
          f.applications.getApplication(
            f.applications.listApplications().rows[0]!.id,
          )?.state,
        ).toBe("stopped"),
      );
      expect(createResumeDraft).toHaveBeenCalledOnce();
      expect(
        createResumeDraft.mock.calls[0]?.[0].searchPreferences.tailoringMode,
      ).toBe("aggressive");
      const rewritten = f.resumes.get(id)!;
      expect(rewritten.draft?.writerVersion).toBe(RESUME_WRITER_VERSION);
      expect(rewritten.level).toBe("aggressive");
      expect(rewritten.approvedAt).toBeNull();
      expect(JSON.stringify(rewritten.draft)).not.toContain(
        "Old Customer Incorporated",
      );
      expect(JSON.stringify(rewritten.draft)).toContain(
        "Freshly written for this replica job.",
      );
      expect(f.jobs.getJob(id)?.stage).toBe("shortlisted");
      // Aggressive rewrites must await personal review and never attach an old or unapproved PDF.
      expect(f.renderResumeArtifact).not.toHaveBeenCalled();
      expect(f.execute).not.toHaveBeenCalled();
      expect(
        f.applications.getApplication(
          f.applications.listApplications().rows[0]!.id,
        )?.error,
      ).toBe(AGGRESSIVE_APPROVAL_REQUIRED_ERROR);
      expect(f.onError).not.toHaveBeenCalled();

      // Approving the rewritten Aggressive draft unlocks recovery and attaches the newly approved PDF.
      const freshPdfPath = path.join(
        path.dirname(f.pdfPath),
        "rewritten-approved.pdf",
      );
      const freshPdfBytes = Buffer.from("%PDF-1.4\nrewritten aggressive\n");
      await writeFile(freshPdfPath, freshPdfBytes);
      const freshPdfSha = createHash("sha256")
        .update(freshPdfBytes)
        .digest("hex");
      const approved = f.resumes.approve(
        id,
        freshPdfPath,
        freshPdfSha,
        rewritten.updatedAt,
      );
      expect(
        f.applications.applyJobs(
          { selection: { ids: [id] }, bulk: true },
          "confirm_before_submit",
        ),
      ).toMatchObject({ queued: 1, notReady: 0 });
      await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
      const attached = f.execute.mock.calls[0]![1].resumeArtifact;
      expect(attached.approvedAt).toBe(approved.approvedAt);
      expect(attached.sha256).toBe(freshPdfSha);
      expect(attached.exportArtifactId).toBe(
        `job_resume:${id}:${approved.approvedAt}:${freshPdfSha}`,
      );
      expect(attached.exportArtifactId).not.toBe(
        `job_resume:${id}:${legacy.approvedAt}:${f.pdfSha256}`,
      );
      f.releases[0]?.();
      await vi.waitFor(() =>
        expect(
          f.applications.getApplication(
            f.applications.listApplications().rows[0]!.id,
          )?.state,
        ).toBe("ready"),
      );
      expect(f.onError).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect(createResumeDraft).toHaveBeenCalledOnce();
    expect(
      createResumeDraft.mock.calls[0]?.[0].searchPreferences.tailoringMode,
    ).toBe(level === "light" ? "conservative" : "balanced");
    const rewritten = f.resumes.get(id)!;
    expect(rewritten.draft?.writerVersion).toBe(RESUME_WRITER_VERSION);
    expect(rewritten.level).toBe(level);
    expect(rewritten.approvedAt).toBeNull();
    expect(JSON.stringify(rewritten.draft)).not.toContain(
      "Old Customer Incorporated",
    );
    expect(JSON.stringify(rewritten.draft)).toContain(
      "Freshly written for this replica job.",
    );
    expect(f.renderResumeArtifact).toHaveBeenCalled();
    const attached = f.execute.mock.calls[0]![1].resumeArtifact;
    expect(attached.approvedAt).toBeNull();
    expect(attached.exportArtifactId).not.toBe(
      `job_resume:${id}:${legacy.approvedAt}:${f.pdfSha256}`,
    );
    f.releases[0]?.();
    await vi.waitFor(() =>
      expect(
        f.applications.getApplication(
          f.applications.listApplications().rows[0]!.id,
        )?.state,
      ).toBe("ready"),
    );
    expect(f.onError).not.toHaveBeenCalled();
  },
);

it.each(["tailored", "aggressive"] as const)(
  "a %s legacy rewrite of a title-only job reads its posting in Nestor's browser first",
  async (level) => {
    const f = await setup(1, undefined, {
      draft: { level, approve: true },
    });
    const id = f.ids[0]!;
    const legacy = f.resumes.get(id)!;
    f.jobs
      .sql("UPDATE resumes SET draft_json=? WHERE job_id=?")
      .run(JSON.stringify({ ...legacy.draft, writerVersion: undefined }), id);
    f.jobs
      .sql("UPDATE job_details SET description=?, facts_json=? WHERE job_id=?")
      .run("Engineer 0", JSON.stringify({ fullListingRead: true }), id);
    const body =
      "Build the replica's Workday integration in TypeScript and own its release pipeline.";
    const runAgentDiscovery = vi.fn(
      (_source: string, options: { requestedListing?: { url: string } }) =>
        Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-11-07T03:47:11.000Z",
            completedAt: "2026-11-07T03:47:40.000Z",
            querySummary: "Requested listing",
            warning: null,
            jobs: [
              {
                ...f.seed.savedJobs[0]!,
                canonicalUrl: options.requestedListing!.url,
                title: "Engineer 0",
                description: body,
                listingDetailFetch: {
                  attemptedAt: "2026-11-07T03:47:40.000Z",
                  outcome: "enriched",
                  method: "page_text",
                  detail: "Read this listing page in full.",
                },
              },
            ],
          }),
        ),
    );
    Object.assign(f.browser, { runAgentDiscovery });
    const base = createDeterministicJobFinderAiClient();
    const createResumeDraft = vi.fn(
      (input: Parameters<typeof base.createResumeDraft>[0]) =>
        base.createResumeDraft(input),
    );
    f.deps.aiClient = { ...base, createResumeDraft };
    f.deps.documentManager.listResumeTemplates = () => [];
    f.applications.applyJobs(
      { selection: { ids: [id] } },
      "confirm_before_submit",
    );
    await f.service.start();
    if (level === "aggressive") {
      await vi.waitFor(() =>
        expect(
          f.applications.getApplication(
            f.applications.listApplications().rows[0]!.id,
          )?.state,
        ).toBe("stopped"),
      );
      expect(runAgentDiscovery).toHaveBeenCalledOnce();
      expect(runAgentDiscovery.mock.calls[0]?.[1].requestedListing?.url).toBe(
        "https://replica.test/jobs/0",
      );
      expect(createResumeDraft.mock.calls[0]?.[0].job.description).toBe(body);
      expect(f.jobs.getJob(id)?.description).toBe(body);
      expect(f.resumes.get(id)?.approvedAt).toBeNull();
      expect(f.execute).not.toHaveBeenCalled();
      expect(f.onError).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect(runAgentDiscovery).toHaveBeenCalledOnce();
    expect(runAgentDiscovery.mock.calls[0]?.[1].requestedListing?.url).toBe(
      "https://replica.test/jobs/0",
    );
    expect(createResumeDraft.mock.calls[0]?.[0].job.description).toBe(body);
    expect(f.jobs.getJob(id)?.description).toBe(body);
    f.releases[0]?.();
  },
);

it("a legacy rewrite reads the posting first and writes nothing for a closed one", async () => {
  const f = await setup(1, undefined, {
    draft: { level: "aggressive", approve: true },
  });
  const id = f.ids[0]!;
  const legacy = f.resumes.get(id)!;
  f.jobs
    .sql("UPDATE resumes SET draft_json=? WHERE job_id=?")
    .run(JSON.stringify({ ...legacy.draft, writerVersion: undefined }), id);
  f.jobs
    .sql("UPDATE job_details SET facts_json=? WHERE job_id=?")
    .run(JSON.stringify({ fullListingRead: true }), id);
  const runAgentDiscovery = vi.fn(
    (_source: string, options: { requestedListing?: { url: string } }) =>
      Promise.resolve(
        DiscoveryRunResultSchema.parse({
          source: "target_site",
          startedAt: "2026-11-07T03:47:11.000Z",
          completedAt: "2026-11-07T03:47:40.000Z",
          querySummary: "Requested listing",
          warning: null,
          jobs: [
            {
              ...f.seed.savedJobs[0]!,
              canonicalUrl: options.requestedListing!.url,
              title: "Engineer 0",
              description:
                "Sorry, we couldn't find anything here. The job posting might have closed, or it has been removed.",
              searchRejection: {
                category: "closed",
                reason: "The board shows a 404 page for this posting.",
              },
              listingDetailFetch: {
                attemptedAt: "2026-11-07T03:47:40.000Z",
                outcome: "enriched",
                method: "page_text",
                detail: "Read this listing page in full.",
              },
            },
          ],
        }),
      ),
  );
  Object.assign(f.browser, { runAgentDiscovery });
  const createResumeDraft = vi.fn();
  f.deps.aiClient = {
    ...createDeterministicJobFinderAiClient(),
    createResumeDraft,
  };
  f.deps.documentManager.listResumeTemplates = () => [];
  f.applications.applyJobs(
    { selection: { ids: [id] } },
    "confirm_before_submit",
  );
  await f.service.start();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("closed"),
  );
  // Saved posting text no longer skips the read when Apply would write.
  expect(runAgentDiscovery).toHaveBeenCalledOnce();
  expect(createResumeDraft).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.renderResumeArtifact).not.toHaveBeenCalled();
  expect(
    f.applications.getApplication(f.applications.listApplications().rows[0]!.id)
      ?.error,
  ).toContain("The board shows a 404 page for this posting.");
  expect(f.onError).not.toHaveBeenCalled();
});

it("a failed legacy rewrite reports our error and never opens the browser with the old file", async () => {
  const f = await setup(1, undefined, {
    draft: { level: "aggressive", approve: true },
  });
  const id = f.ids[0]!;
  const legacy = f.resumes.get(id)!;
  f.jobs
    .sql("UPDATE resumes SET draft_json=? WHERE job_id=?")
    .run(JSON.stringify({ ...legacy.draft, writerVersion: undefined }), id);
  f.jobs
    .sql("UPDATE job_details SET facts_json=? WHERE job_id=?")
    .run(JSON.stringify({ fullListingRead: true }), id);
  f.deps.documentManager.listResumeTemplates = () => [];
  f.deps.aiClient = {
    ...createDeterministicJobFinderAiClient(),
    createResumeDraft: () =>
      Promise.reject(new Error("Writer service unavailable")),
  };
  f.applications.applyJobs(
    { selection: { ids: [id] } },
    "confirm_before_submit",
  );
  await f.service.start();
  await vi.waitFor(() =>
    expect(
      f.applications.getApplication(
        f.applications.listApplications().rows[0]!.id,
      )?.state,
    ).toBe("failed"),
  );
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.renderResumeArtifact).not.toHaveBeenCalled();
  expect(
    f.applications.getApplication(f.applications.listApplications().rows[0]!.id)
      ?.error,
  ).toContain("Writer service unavailable");
});

/** The AI account as the scripted transport leaves it, driven by the test. */
type ScriptedAiStatus = "unknown" | "available" | "blocked";
function scriptedAiAccess() {
  let status: ScriptedAiStatus = "unknown";
  const changes = new Set<(status: ScriptedAiStatus) => void>();
  const rechecks: Array<() => boolean> = [];
  return {
    watch: {
      status: () => status,
      onChange: (listener: (next: ScriptedAiStatus) => void) => {
        changes.add(listener);
        return () => changes.delete(listener);
      },
      onRefused: () => () => undefined,
      onRecheck: (recheck: () => boolean) => {
        rechecks.push(recheck);
        return () => rechecks.splice(rechecks.indexOf(recheck), 1);
      },
      letCallsThrough: vi.fn(),
    },
    set(next: ScriptedAiStatus) {
      status = next;
      for (const listener of changes) listener(next);
    },
    recheck: () => rechecks.some((recheck) => recheck()),
  };
}

it("an application the AI account refused fails with the person's step, then is prepared again once, by itself, when calls go through", async () => {
  const f = await setup(1);
  const access = scriptedAiAccess();
  f.deps.aiAccess = access.watch;
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "failed",
      summary: "Not finished",
      detail: AI_ACCESS_MESSAGES.funding,
      submittedAt: null,
      outcome: null,
      nextActionLabel: null,
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]).toMatchObject({
      state: "failed",
      error: AI_ACCESS_MESSAGES.funding,
    }),
  );
  access.set("blocked");

  access.set("available");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  // A later recovery does not prepare it again.
  access.set("available");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(f.execute).toHaveBeenCalledTimes(2);
});

it("Stop cancels a pending account retry without changing an ordinary failure", async () => {
  const f = await setup(2);
  const access = scriptedAiAccess();
  f.deps.aiAccess = access.watch;
  access.set("blocked");
  f.applications.applyJobs({ selection: { ids: f.ids } });
  const fail = (error: string) => {
    const row = f.applications.claimNext()!;
    f.applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "failed",
      error,
    });
    return row;
  };
  const refused = fail(AI_ACCESS_MESSAGES.funding);
  const failed = fail("The form would not load");
  await f.service.start();
  expect(await f.service.stopApplication(refused.id, "person")).toBe(true);
  expect(await f.service.stopApplication(failed.id, "person")).toBe(false);
  access.set("available");
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.applications.getApplication(refused.id)).toMatchObject({
    state: "stopped",
    attempt: 1,
  });
  expect(f.applications.getApplication(failed.id)?.state).toBe("failed");
});

it("after restart only one previously refused application checks access until a call succeeds", async () => {
  const f = await setup(3, 3, { onDisk: true });
  preparation.notReadyToSend = true;
  f.applications.applyJobs({ selection: { ids: f.ids } });
  const prior = f.ids.map(() => {
    const row = f.applications.claimNext()!;
    f.applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "failed",
      error: AI_ACCESS_MESSAGES.funding,
    });
    return row;
  });
  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const access = scriptedAiAccess();
  const service = createApplicationService({
    ...f.deps,
    aiAccess: access.watch,
    jobs,
    applications,
  });
  cleanups.unshift(() => {
    service.stop();
    jobs.close();
  });
  await service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const stillFailed = () => applications.listWorkInState("failed");
  expect(stillFailed().map((row) => row.id)).toEqual(prior.slice(1).map((row) => row.id));
  expect(stillFailed().every((row) => row.error === AI_ACCESS_MESSAGES.funding && row.attempt === 1)).toBe(true);
  access.set("available");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  for (const release of f.releases.splice(0)) release();
  await vi.waitFor(() => expect(applications.listWorkInState("ready")).toHaveLength(3));
  expect(applications.listWorkInState("ready").every((row) => row.attempt === 2)).toBe(true);
  expect(f.onError).not.toHaveBeenCalled();
});

it.each(["unconfigured", "paused", "blocked", "other work"] as const)(
  "keeps a cold refusal intact when %s prevents a separate access check",
  async (reason) => {
    const f = await setup(2, 2);
    preparation.notReadyToSend = true;
    const access = scriptedAiAccess();
    f.deps.aiAccess = access.watch;
    if (reason === "paused") f.deps.isPaused = () => Promise.resolve(true);
    if (reason === "unconfigured") {
      const status = f.deps.aiClient.getStatus();
      f.deps.aiClient.getStatus = (stage) => ({ ...status, ready: stage !== "apply" });
    }
    if (reason === "blocked") access.set("blocked");
    f.applications.applyJobs({
      selection: { ids: reason === "other work" ? f.ids : [f.ids[0]!] },
    });
    const failed = f.applications.claimNext()!;
    f.applications.finishPreparation({
      id: failed.id, attempt: failed.attempt,
      state: "failed", error: AI_ACCESS_MESSAGES.funding,
    });
    await f.service.start();
    if (reason === "other work") {
      await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
      f.releases.shift()!();
      await vi.waitFor(() => expect(f.applications.listWorkInState("ready")).toHaveLength(1));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(f.execute).not.toHaveBeenCalled();
    }
    expect(f.applications.getApplication(failed.id)).toMatchObject({
      state: "failed", error: AI_ACCESS_MESSAGES.funding, attempt: 1,
    });
  },
);

it("while the AI account refuses calls, queued applications wait in the queue and the check takes one", async () => {
  const f = await setup(2);
  const access = scriptedAiAccess();
  f.deps.aiAccess = access.watch;
  access.set("blocked");
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(f.execute).not.toHaveBeenCalled();
  expect(
    f.applications
      .listApplications()
      .rows.every((row) => row.state === "queued"),
  ).toBe(true);

  expect(access.recheck()).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(f.execute).toHaveBeenCalledOnce();

  access.set("available");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
});

it("keeps a rejected AI request queued, then retries it once after restart", async () => {
  const f = await setup(2, 1, { onDisk: true });
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "paused",
      requestRejected: true,
      summary: "Nestor paused this application",
      detail: NESTOR_REQUEST_REJECTED_MESSAGE,
      submittedAt: null,
      outcome: null,
      nextActionLabel: null,
    }),
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.forJobs(f.ids)).toEqual([
      expect.objectContaining({
        jobId: f.ids[0],
        state: "queued",
        attempt: 1,
        error: NESTOR_REQUEST_REJECTED_MESSAGE,
      }),
      expect.objectContaining({ jobId: f.ids[1], state: "ready" }),
    ]),
  );
  expect(createActivityStore(f.jobs).feed()).toMatchObject({
    running: 0,
    requestRejected: true,
  });
  expect(f.applications.needsYou.list().total).toBe(0);

  f.service.stop();
  const reopened = openJobStore(f.dbPath);
  const applications = createApplicationStore(reopened);
  const service = createApplicationService({
    ...f.deps,
    jobs: reopened,
    applications,
  });
  cleanups.unshift(() => {
    service.stop();
    reopened.close();
  });
  await service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(applications.forJobs(f.ids)[0]).toMatchObject({
      state: "ready",
      attempt: 2,
      error: null,
    }),
  );
  expect(createActivityStore(reopened).feed().requestRejected).toBeUndefined();
});

it("awaits browser readiness before claiming startup resumed applications and skips it when idle", async () => {
  const f = await setup(1, 1, { onDisk: true });
  let resolveReady!: () => void;
  const waitForBrowserReady = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveReady = resolve;
      }),
  );
  const idleService = createApplicationService({
    ...f.deps,
    waitForBrowserReady,
  });
  cleanups.unshift(() => idleService.stop());
  await idleService.start();
  await new Promise((resolve) => setTimeout(resolve, 25));
  // Idle startup with no claimable work must not eagerly wake the browser.
  expect(waitForBrowserReady).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();

  // Queue an application (as after restart recovery) and verify claim waits on readiness.
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(waitForBrowserReady).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.applications.forJobs(f.ids)[0]).toMatchObject({
    state: "queued",
    attempt: 0,
  });

  resolveReady();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.forJobs(f.ids)[0]).toMatchObject({
      state: "ready",
      attempt: 1,
    }),
  );
});

it("does not claim a queued application if stop() is called while waiting for browser readiness", async () => {
  const f = await setup(1, 1, { onDisk: true });
  let resolveReady!: () => void;
  const waitForBrowserReady = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveReady = resolve;
      }),
  );
  const service = createApplicationService({
    ...f.deps,
    waitForBrowserReady,
  });
  cleanups.unshift(() => service.stop());
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await service.start();
  await vi.waitFor(() => expect(waitForBrowserReady).toHaveBeenCalledOnce());

  service.stop();
  resolveReady();
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.applications.forJobs(f.ids)[0]).toMatchObject({
    state: "queued",
    attempt: 0,
  });
});

it("persists the employer's residence rule on settlement while keeping the open ready application's fit locked", async () => {
  const f = await setup(1);
  const jobId = f.ids[0]!;
  f.jobs.sql("UPDATE jobs SET fit_stale=0 WHERE id=?").run(jobId);
  const original = f.jobs.getJob(jobId)!;
  preparation.employerPageLocation = {
    pageUrl: "https://replica.test/jobs/0/apply?session=private#residency",
    quote: "You must currently live in Northern Ireland.",
    location: "Northern Ireland",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  expect(
    f.jobs.sql("SELECT fit_stale FROM jobs WHERE id=?").get(jobId),
  ).toMatchObject({ fit_stale: 0 });
  expect(f.jobs.getJob(jobId)?.location).toBe("Northern Ireland");
  expect(f.jobs.getJob(jobId)?.facts.listingLocation).toBe(original.location);
  expect(f.jobs.getJob(jobId)?.facts.employerPageLocation).toEqual({
    pageUrl: "https://replica.test/jobs/0/apply",
    quote: preparation.employerPageLocation.quote,
    location: "Northern Ireland",
  });
  expect(f.jobs.getJobForFit(jobId)).toBeNull();
});

it("startup recovery reconciles >16 submitting rows and watches >16 ready and needs_you rows", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const f = await setup(54, 1);
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const rows = f.applications.forJobs(f.ids);
    expect(rows).toHaveLength(54);
    const submittingRows = rows.slice(0, 18);
    const readyRows = rows.slice(18, 36);
    const needsYouRows = rows.slice(36, 54);
    const now = Date.now();
    for (const [index, row] of submittingRows.entries()) {
      f.jobs
        .sql(
          "UPDATE applications SET state='submitting', attempt=1, updated_at=? WHERE id=?",
        )
        .run(now + index, row.id);
    }
    for (const [index, row] of readyRows.entries()) {
      f.jobs
        .sql(
          "UPDATE applications SET state='ready', attempt=1, updated_at=? WHERE id=?",
        )
        .run(now + index, row.id);
    }
    for (const [index, row] of needsYouRows.entries()) {
      f.jobs
        .sql(
          "UPDATE applications SET state='needs_you', attempt=1, updated_at=? WHERE id=?",
        )
        .run(now + index, row.id);
    }

    const row18Submitting = submittingRows[17]!;
    const row18Ready = readyRows[17]!;
    const row18NeedsYou = needsYouRows[17]!;
    const at = new Date().toISOString();
    const row18Outcome = SubmissionOutcomeRecordSchema.parse({
      id: `confirmed_${row18Submitting.id}`,
      preflightId: `preflight_${row18Submitting.id}`,
      idempotencyKey: `key_${row18Submitting.id}`,
      authorityEnvelopeId: `env_${row18Submitting.id}`,
      authorityRevision: 1,
      jobId: String(row18Submitting.jobId),
      applicationRecordId: `application_${row18Submitting.id}`,
      runId: `application_run_${row18Submitting.id}`,
      resultId: `application_${row18Submitting.id}_attempt_1`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: `ev_${row18Submitting.id}`,
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://replica.test",
            safePath: "/jobs/17/apply",
          },
          artifactRefId: null,
          summary: "Confirmed receipt on employer page.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    vi.mocked(
      f.deps.authorityRepository.listSubmissionOutcomeRecords,
    ).mockImplementation(({ jobId } = {}) =>
      Promise.resolve(jobId === row18Outcome.jobId ? [row18Outcome] : []),
    );

    const watchedKeys = new Set<string>();
    f.browser.readApplicationPageWithPerson.mockImplementation(
      (_source, resultId) => {
        watchedKeys.add(resultId);
        return Promise.resolve(null);
      },
    );

    await f.service.start();

    // Every submitting row past #16 is reconciled (row #18 against the ledger, others to uncertain).
    expect(f.applications.getApplication(row18Submitting.id)?.state).toBe(
      "submitted",
    );
    expect(f.applications.getApplication(submittingRows[16]!.id)?.state).toBe(
      "uncertain",
    );
    expect(f.applications.listWorkInState("submitting")).toHaveLength(0);

    // Trigger watch() interval and verify row #18 of both ready and needs_you is actively watched.
    vi.advanceTimersByTime(2_000);
    await vi.waitFor(() => {
      expect(watchedKeys.has(`application_${row18Ready.id}_attempt_1`)).toBe(
        true,
      );
      expect(watchedKeys.has(`application_${row18NeedsYou.id}_attempt_1`)).toBe(
        true,
      );
    });
  } finally {
    vi.useRealTimers();
  }
});

it("persists the human-readable failure reason into applications.error when a failed send is recorded", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "cooling-limit-send",
      inferSendCallId: true,
      outcome: "failed",
      evidence:
        "ElevenLabs cooling-off limit: you already applied within the last 30 days.",
      pageUrl: "https://replica.test/jobs/0/apply",
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.forJobs(f.ids)[0]?.state).toBe("failed"),
  );
  expect(f.applications.forJobs(f.ids)[0]?.error).toBe(
    "ElevenLabs cooling-off limit: you already applied within the last 30 days.",
  );
});

it("saves a deliberately declined blank application as stopped instead of ready and closes the page", async () => {
  const f = await setup(1);
  preparation.notReadyToSend = true;
  preparation.attachedField = null;
  preparation.answers = [];
  preparation.employerPageLocation = {
    pageUrl: "https://replica.test/jobs/0",
    quote: "Canada residence required",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const declineReason =
    "Did not apply: employer requires Canadian residence, which conflicts with the applicant's residence.";
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "cancelled",
      summary: "Application not sent",
      detail: declineReason,
      submittedAt: null,
      outcome: null,
      nextActionLabel: null,
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.forJobs(f.ids)[0]?.state).toBe("stopped"),
  );
  expect(f.applications.forJobs(f.ids)[0]?.error).toBe(declineReason);
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalled();
});

it("retains the separate board and employer geography in the facts for Apply", async () => {
  const f = await setup(1);
  const saved = f.jobs.getJob(f.ids[0]!)!;
  const facts = {
    ...saved.facts,
    listingLocation: "Remote, UK",
    listingCardText: 'Remote within "Greater London". Two office days per week.',
    employerPageLocation: {
      pageUrl: "https://example.test/role",
      quote: "Applicants must work within the United Kingdom.",
      location: "United Kingdom",
    },
  };
  const evidence = jobFitFactsInstruction({ ...saved, facts });
  expect(evidence).toContain(JSON.stringify(facts.listingLocation));
  expect(evidence).toContain(JSON.stringify(facts.listingCardText));
  expect(evidence).toContain(JSON.stringify(facts.employerPageLocation));
  expect(
    jobFitFactsInstruction({
      fitScore: null,
      fitShort: null,
      fitSummary: null,
      facts: {
        ...saved.facts,
        listingLocation: "Worldwide",
        listingCardText: "Home based",
      },
    }),
  ).toContain("Worldwide");
});

it("passes stored fitScore, fitSummary, fitShort, and employerPageLocation into apply facts", async () => {
  const f = await setup(1);
  const jobId = f.ids[0]!;
  f.jobs.setFit([
    {
      id: jobId,
      score: 24,
      short: "Canada residence required",
      summary:
        "Employer page states this role is open only to residents of Canada.",
      reasons: [],
      gaps: ["Canada residence"],
    },
  ]);
  f.jobs.recordEmployerPageLocation(jobId, {
    pageUrl: "https://careers.jane.app/jobs/4540",
    quote: "Must reside in Canada",
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: [jobId] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const instructions = f.execute.mock.calls[0]![1].instructions ?? [];
  const fitLine = instructions.find((line) =>
    line.startsWith("Stored job fit and location facts"),
  );
  expect(fitLine).toContain("fitScore=24");
  expect(fitLine).toContain('"Canada residence required"');
  expect(fitLine).toContain(
    '"Employer page states this role is open only to residents of Canada."',
  );
  expect(fitLine).toContain("https://careers.jane.app/jobs/4540");
  expect(fitLine).toContain("Must reside in Canada");
  expect(
    jobFitFactsInstruction({
      fitScore: null,
      fitShort: null,
      fitSummary: null,
      facts: f.jobs.getJob(jobId)!.facts,
    }),
  ).toContain("Must reside in Canada");
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.forJobs([jobId])[0]?.state).toBe("ready"),
  );
});

it("preserves interrupted attempt-1 model call and token usage across restart recovery", async () => {
  const f = await setup(1);
  const jobId = f.ids[0]!;
  f.applications.applyJobs({ selection: { ids: [jobId] } });
  const attempt1 = f.applications.claimNext()!;
  // Attempt 1 recorded 7 calls and 542k input tokens before an unexpected crash.
  f.applications.saveAttemptProgress(attempt1.id, attempt1.attempt, {
    pageUrl: "https://replica.test/jobs/0",
    step: { label: "Experience", index: 1, total: 3 },
    filledFields: ["Full Name"],
    uploadedFiles: [],
    usage: {
      calls: 7,
      unreportedCalls: 0,
      inputTokens: 542_000,
      outputTokens: 9_200,
      cachedInputTokens: 410_000,
      reasoningTokens: 3_100,
    },
  });
  // Restart recovery re-queues attempt 1 and runs attempt 2.
  f.applications.recoverPreparation();
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  // Usage stays out of the model-facing earlierAttemptProgress payload.
  expect(preparation.previousProgress?.[0]).not.toHaveProperty("usage");
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(attempt1.id)?.state).toBe("ready"),
  );
  const work = f.applications.getWork(attempt1.id);
  expect(work?.execution.applyUsageTotals).toMatchObject({
    calls: 7,
    inputTokens: 542_000,
    outputTokens: 9_200,
    cachedInputTokens: 410_000,
    reasoningTokens: 3_100,
    preparationAttempts: 2,
  });
});

it("avoids duplicating a long run summary across multi-question Needs You siblings and disables prompt reuse on named_* questions", async () => {
  const f = await setup(1);
  const jobId = f.ids[0]!;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: [jobId] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const longSummary = `${"Stopped to ask the person for employer-specific details. ".repeat(24)}End.`;
  expect(longSummary.length).toBeGreaterThan(1_000);
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "paused",
      summary: "Waiting for answers",
      detail: longSummary,
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Answer in Needs you",
      questions: [
        {
          id: "named_aaaaaaaaaaaaaaaaaaaaaaaa",
          prompt: "Which product team on this posting interests you most?",
          kind: "other",
          answerControlType: "text",
          isRequired: true,
          detectedAt: new Date().toISOString(),
          answerOptions: [],
          suggestedAnswers: [],
          submittedAnswer: null,
          status: "detected",
        },
        {
          id: "q_github_link",
          prompt: "Portfolio password for this case study",
          kind: "other",
          answerControlType: "text",
          isRequired: true,
          detectedAt: new Date().toISOString(),
          answerOptions: [],
          suggestedAnswers: [],
          submittedAnswer: null,
          status: "detected",
          askReason: { kind: "no_source", detail: longSummary },
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.forJobs([jobId])[0]?.state).toBe("needs_you"),
  );
  const tasks = f.applications.needsYou.list().rows;
  expect(tasks).toHaveLength(2);
  for (const task of tasks) {
    expect(task.askReason?.detail.length).toBeLessThan(260);
    expect(task.askReason?.detail).not.toBe(longSummary);
  }
  const namedRow = f.jobs
    .sql(
      "SELECT reuse_prompt FROM needs_you WHERE prompt LIKE '%product team%'",
    )
    .get() as { reuse_prompt: number };
  expect(namedRow.reuse_prompt).toBe(0);
});

it("keeps send_outcomes.id on a single _model_<uuid> suffix across repeated model status updates", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());

  // Record initial send without prior intent (waiting), then update to uncertain, then confirmed.
  const first = await preparation.recordSendOutcome!({
    sendCallId: "multi-update-call",
    inferSendCallId: true,
    outcome: "waiting",
    evidence: "Verification code email sent.",
    pageUrl: "https://replica.test/verify",
  });
  expect(first.recorded).toBe(true);
  const second = await preparation.recordSendOutcome!({
    sendCallId: "multi-update-call",
    outcome: "uncertain",
    evidence: "Page reloaded while checking verification.",
    pageUrl: "https://replica.test/verify",
  });
  expect(second.recorded).toBe(true);
  const third = await preparation.recordSendOutcome!({
    sendCallId: "multi-update-call",
    outcome: "confirmed",
    evidence: "Confirmation page shown.",
    pageUrl: "https://replica.test/thanks",
  });
  expect(third.recorded).toBe(true);

  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("submitted"),
  );
  const receipt = f.applications.getSubmissionReceipt(
    f.applications.listApplications().rows[0]!.id,
  )!;
  const modelSuffixes = receipt.id.match(/_model_[0-9a-f-]{36}/gu) ?? [];
  expect(modelSuffixes).toHaveLength(1);
});

it("instructs reviewed Ready-to-Send runs not to mutate fields or optional checkboxes before submitting", () => {
  expect(PERSON_SEND_INSTRUCTION).toContain(
    "Send the exact form the person reviewed as it stands — DO NOT tick, untick, fill, or edit ANY field or optional checkbox unless the site reports a blocking validation error or requests a post-send verification code.",
  );
});

it("checkUncertainSend runs a verification-only AI pass, never replays a send, and settles confirmed/not_submitted/uncertain", async () => {
  const f = await setup(3);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });

  // Wait for all 3 initial attempts to start, then make each one uncertain via the ledger.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const [appConfirmed, appNotSent, appStillUncertain] =
    f.applications.listApplications().rows;
  expect(appConfirmed).toBeTruthy();
  expect(appNotSent).toBeTruthy();
  expect(appStillUncertain).toBeTruthy();

  // Put all 3 into `uncertain` with recorded receipts (simulating unconfirmed sends).
  for (const row of [appConfirmed!, appNotSent!, appStillUncertain!]) {
    f.applications.beginSubmission(row.id, row.attempt);
    const identity = applicationIdentity(row.id, row.attempt);
    const receipt = SubmissionOutcomeRecordSchema.parse({
      id: `uncertain_${row.id}`,
      preflightId: `pre_${row.id}`,
      idempotencyKey: `send_call_${row.id}`,
      authorityEnvelopeId: `env_${row.id}`,
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: "outcome_uncertain",
      attemptedAt: "2026-12-01T10:00:00.000Z",
      verifiedAt: null,
      evidence: [
        {
          id: `ev_${row.id}`,
          kind: "employer_site_state",
          observedAt: "2026-12-01T10:00:05.000Z",
          destination: { origin: "https://replica.test", safePath: "/apply" },
          artifactRefId: null,
          summary: "Send pressed; receipt not confirmed.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    f.applications.recordSubmission(row.id, row.attempt, receipt);
  }
  while (f.releases.length) f.releases.shift()!();
  await vi.waitFor(() =>
    expect(
      f.applications.listApplications({ state: "uncertain" }).rows,
    ).toHaveLength(3),
  );
  const initialExecutions = f.execute.mock.calls.length;

  // 1) After restart, verify in a fresh tab and settle the confirmed send.
  const hasApplicationPageBinding = vi.fn(() => Promise.resolve(false));
  Object.assign(f.browser, { hasApplicationPageBinding });
  const confirmedIdentity = applicationIdentity(
    appConfirmed!.id,
    appConfirmed!.attempt,
  );
  const confirmPromise = f.service.checkUncertainSend(appConfirmed!.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledTimes(initialExecutions + 1),
  );
  const confirmCall = f.execute.mock.calls.at(-1)![1];
  expect(hasApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    confirmedIdentity.resultId,
  );
  expect(confirmCall.mode).toBe("prepare_only");
  expect(confirmCall.submitAuthorized).toBe(false);
  expect(confirmCall.restorableByRefill).toBe(true);
  expect(confirmCall.applicationPageBindingKey).toMatch(
    new RegExp(`^${confirmedIdentity.resultId}_check_[0-9a-f-]{36}$`, "u"),
  );
  expect(confirmCall.startingUrl).toBeUndefined();
  expect(confirmCall.instructions).toContain(UNCERTAIN_SEND_CHECK_INSTRUCTION);

  // Even if the model tries submit_application during verification, it is strictly refused.
  const refusedSubmit = await preparation.submitApplication!({
    callId: "should-never-send",
    actionRef: "submit",
    actionLabel: "Submit Application",
  });
  expect(refusedSubmit.outcome).toBeNull();
  expect(refusedSubmit.content).toContain("Verification-only check");
  expect(f.authorizeSending).not.toHaveBeenCalled();

  const confirmRecord = await preparation.recordSendOutcome!({
    sendCallId: `send_call_${appConfirmed!.id}`,
    outcome: "confirmed",
    evidence: "Confirmation email in Gmail confirmed application receipt.",
    pageUrl: "https://replica.test/applied",
  });
  expect(confirmRecord.recorded).toBe(true);
  f.releases.shift()!();
  const confirmResult = await confirmPromise;
  expect(confirmResult).toEqual({
    checked: true,
    state: "submitted",
    outcome: "submitted",
    summary: "Confirmation email in Gmail confirmed application receipt.",
  });
  expect(f.applications.getApplication(appConfirmed!.id)?.state).toBe(
    "submitted",
  );
  expect(f.jobs.getJob(appConfirmed!.jobId)?.stage).toBe("applied");
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    confirmCall.applicationPageBindingKey,
  );

  // Checking an already settled row returns checked: false without touching the browser.
  expect(await f.service.checkUncertainSend(appConfirmed!.id)).toEqual({
    checked: false,
    state: "submitted",
    outcome: "submitted",
    summary: null,
  });

  // 2) With the original tab still open, verify there and settle as failed.
  hasApplicationPageBinding.mockResolvedValueOnce(true);
  const notSentPromise = f.service.checkUncertainSend(appNotSent!.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledTimes(initialExecutions + 2),
  );
  expect(f.execute.mock.calls.at(-1)![1]).toMatchObject({
    applicationPageBindingKey: applicationIdentity(
      appNotSent!.id,
      appNotSent!.attempt,
    ).resultId,
    restorableByRefill: false,
    submitAuthorized: false,
  });
  await preparation.recordSendOutcome!({
    sendCallId: `send_call_${appNotSent!.id}`,
    outcome: "failed",
    evidence:
      "Employer portal lists this role as an unsubmitted draft; no Gmail receipt.",
    pageUrl: "https://replica.test/portal",
  });
  f.releases.shift()!();
  const notSentResult = await notSentPromise;
  expect(notSentResult).toEqual({
    checked: true,
    state: "failed",
    outcome: "not_submitted",
    summary:
      "Employer portal lists this role as an unsubmitted draft; no Gmail receipt.",
  });
  expect(f.applications.getApplication(appNotSent!.id)?.state).toBe("failed");
  expect(f.applications.getSubmissionReceipt(appNotSent!.id)?.outcome).toBe(
    "not_submitted",
  );

  // 3) Still uncertain -> stays uncertain with updated findings.
  const uncertainPromise = f.service.checkUncertainSend(appStillUncertain!.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledTimes(initialExecutions + 3),
  );
  const progressBeforeCheck = f.applications.getAttemptProgress(
    appStillUncertain!.id, appStillUncertain!.attempt,
  );
  preparation.saveProgress!({
    pageUrl: "https://replica.test/status",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    investigations: [
      {channel: "auxiliary_tab", result: "visited"},
      {channel: "employer_site", result: "inconclusive"},
      {channel: "mailbox", result: "no_receipt_observed"},
    ],
  });
  await preparation.recordSendOutcome!({
    sendCallId: `send_call_${appStillUncertain!.id}`,
    outcome: "uncertain",
    evidence:
      "Checked Gmail and employer site; no confirmation or draft status found yet.",
    pageUrl: "https://replica.test/status",
  });
  f.releases.shift()!();
  const uncertainResult = await uncertainPromise;
  expect(uncertainResult).toEqual({
    checked: true,
    state: "uncertain",
    outcome: "outcome_uncertain",
    summary:
      "Checked Gmail and employer site; no confirmation or draft status found yet.",
  });
  expect(f.applications.getApplication(appStillUncertain!.id)?.state).toBe(
    "uncertain",
  );
  expect(f.applications.getAttemptProgress(
    appStillUncertain!.id, appStillUncertain!.attempt,
  )).toEqual(progressBeforeCheck);
  expect(f.applications.listApplications({ state: "uncertain" }).rows.find(
    (item) => item.id === appStillUncertain!.id,
  )?.receiptCheck).toEqual({
    automatic: false,
    investigations: [
      {channel: "employer_site", result: "inconclusive"},
      {channel: "mailbox", result: "no_receipt_observed"},
    ],
  });
  expect(
    f.applications.getSubmissionReceipt(appStillUncertain!.id)?.evidence[0]
      ?.summary,
  ).toBe(
    "Checked Gmail and employer site; no confirmation or draft status found yet.",
  );
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("compacts stored legacy raw HTML responseText in earlierAttemptProgress and uncertainSendObservations", async () => {
  const f = await setup(2);
  const [uncertainJobId, settledJobId] = f.ids as [number, number];
  const legacyHtml = `<!DOCTYPE html><html><head><title>Verification Error</title><script data-apikey="bugsnag-stored-key">${"y".repeat(90_000)}</script></head><body><div role="alert">Submission verification refused.</div></body></html>`;
  f.applications.applyJobs({
    selection: { ids: [uncertainJobId, settledJobId] },
  });
  const attemptUncertain = f.applications.claimNext()!;
  const attemptSettled = f.applications.claimNext()!;
  const identity1 = applicationIdentity(
    attemptUncertain.id,
    attemptUncertain.attempt,
  );
  const sendCallId = `send_legacy_html_${attemptUncertain.id}`;
  const uncertainReceipt = SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${sendCallId}`,
    preflightId: `pre_${sendCallId}`,
    idempotencyKey: sendCallId,
    authorityEnvelopeId: `env_${sendCallId}`,
    authorityRevision: 1,
    ...identity1,
    jobId: String(uncertainJobId),
    outcome: "outcome_uncertain",
    attemptedAt: "2026-12-01T10:00:00.000Z",
    verifiedAt: null,
    evidence: [
      {
        id: `ev_${sendCallId}`,
        kind: "employer_site_state",
        summary: "Uncertain send",
        observedAt: "2026-12-01T10:00:00.000Z",
        destination: {
          origin: "https://replica.test",
          safePath: "/jobs/0/apply",
        },
        artifactRefId: null,
      },
    ],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  Object.assign(f.deps.authorityRepository, {
    listSubmissionOutcomeRecords: ({ jobId }: { jobId?: string } = {}) =>
      Promise.resolve(
        !jobId || jobId === String(uncertainJobId) ? [uncertainReceipt] : [],
      ),
    getSubmissionIdempotencyRecord: (key: string) =>
      Promise.resolve(
        key === sendCallId ? { outcomeId: uncertainReceipt.id } : null,
      ),
  });
  f.applications.saveAttemptProgress(
    attemptUncertain.id,
    attemptUncertain.attempt,
    {
      pageUrl: "https://replica.test/jobs/0/apply",
      step: { label: null, index: null, total: null },
      filledFields: ["Full name"],
      uploadedFiles: [],
      sends: [
        {
          sendCallId,
          observation: {
            pageUrl: "https://replica.test/jobs/0/apply",
            headings: ["Apply"],
            step: { label: null, index: null, total: null },
            answeredFields: ["Full name"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: ApplicationReviewCardSchema.parse({
            siteLabel: "Replica",
            pageUrl: "https://replica.test/jobs/0/apply",
            answers: [],
            attachments: [],
            letter: null,
            preparedAt: "2026-12-01T10:00:00.000Z",
          }),
          afterPress: [
            {
              tool: "submit_application",
              requests: [
                {
                  method: "POST",
                  host: "replica.test",
                  path: "/jobs/0/apply",
                  status: 400,
                  failure: null,
                  finalSubmit: true,
                  responseText: legacyHtml,
                },
              ],
              headings: ["Apply"],
              sendControlPresent: true,
            },
          ],
        },
      ],
    },
  );
  f.applications.saveAttemptProgress(
    attemptSettled.id,
    attemptSettled.attempt,
    {
      pageUrl: "https://replica.test/jobs/1/apply",
      step: { label: null, index: null, total: null },
      filledFields: ["Full name"],
      uploadedFiles: [],
      sends: [
        {
          sendCallId: "settled_legacy_html",
          observation: {
            pageUrl: "https://replica.test/jobs/1/apply",
            headings: ["Apply"],
            step: { label: null, index: null, total: null },
            answeredFields: ["Full name"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: ApplicationReviewCardSchema.parse({
            siteLabel: "Replica",
            pageUrl: "https://replica.test/jobs/1/apply",
            answers: [],
            attachments: [],
            letter: null,
            preparedAt: "2026-12-01T09:50:00.000Z",
          }),
          afterPress: [
            {
              tool: "submit_application",
              requests: [
                {
                  method: "POST",
                  host: "replica.test",
                  path: "/jobs/1/apply",
                  status: 400,
                  failure: null,
                  finalSubmit: true,
                  responseText: legacyHtml,
                },
              ],
              headings: ["Apply"],
              sendControlPresent: true,
            },
          ],
        },
      ],
    },
  );
  f.applications.recoverPreparation();
  await f.service.start();
  // Only the settled row resumes automatically; the uncertain row settles to uncertain.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  expect(f.applications.getApplication(attemptUncertain.id)?.state).toBe(
    "uncertain",
  );
  const settledResponse =
    preparation.previousProgress?.[0]?.sends?.[0]?.afterPress?.[0]
      ?.requests?.[0]?.responseText ?? "";
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(attemptSettled.id)?.state).toBe(
      "ready",
    ),
  );

  // Verification-only check on the uncertain row compacts uncertainSendObservations.
  const checkPromise = f.service.checkUncertainSend(attemptUncertain.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const uncertainResponse =
    preparation.uncertainSendObservations?.[0]?.afterPress?.[0]?.requests?.[0]
      ?.responseText ?? "";
  for (const responseText of [uncertainResponse, settledResponse]) {
    expect(responseText).toContain("Submission verification refused.");
    expect(responseText).not.toContain("<script");
    expect(responseText).not.toContain("bugsnag-stored-key");
    expect(responseText.length).toBeLessThan(1_000);
  }
  f.releases.shift()!();
  await checkPromise;
  expect(f.applications.getApplication(attemptUncertain.id)?.state).toBe(
    "uncertain",
  );
});

it("preserves Full Name and Email from final reviewCard alongside a partial Location-only send snapshot on own_browser handoff", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  preparation.answers = [
    {
      question: "Full Name",
      answer: "Robin Ashford",
      source: "your profile",
      written: true,
      groundedIn: ["profile.fullName"],
    },
    {
      question: "Email",
      answer: "robin@example.test",
      source: "your profile",
      written: true,
      groundedIn: ["profile.email"],
    },
  ];
  const instructions = "The site refused verification. Apply in your browser.";
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open in my browser",
  };
  const pageUrl = "https://replica.test/jobs/0/apply";
  preparation.finalUrl = pageUrl;
  const control = {
    identity: { ref: "submit", signature: "d".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: -1,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "b".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: () =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        reason: "action_issued",
        observation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 0,
          requestsAfterClick: [],
        },
      }),
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  // Partial send snapshot contains ONLY Location.
  const sent = await preparation.submitApplication!(
    {
      callId: "partial-send-snapshot",
      actionRef: "submit",
      actionLabel: "Submit",
    },
    {
      observation: {
        pageUrl,
        headings: [],
        step: { label: null, index: null, total: null },
        answeredFields: ["Location"],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: {
        reviewFilled: [
          {
            ref: "c2",
            label: "Location",
            control: "text",
            questionKind: "other",
            at: "2026-12-03T10:00:00.000Z",
            answer: {
              value: "Austin, TX",
              kind: "other",
              sourceId: "profile.currentLocation",
              sourceKind: "profile",
              provenanceLabel: "your profile",
              groundedIn: ["profile.currentLocation"],
            },
          },
        ],
        reviewAttachments: [],
      },
    },
  );
  await preparation.recordSendOutcome!({
    sendCallId: sent.sendCallId!,
    outcome: "failed",
    evidence: instructions,
    pageUrl,
  });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );
  const answers =
    f.applications
      .getWork(row.id)
      ?.reviewCard?.answers.map(({ question, answer }) => [question, answer]) ??
    [];
  expect(answers).toContainEqual(["Location", "Austin, TX"]);
  expect(answers).toContainEqual(["Full Name", "Robin Ashford"]);
  expect(answers).toContainEqual(["Email", "robin@example.test"]);
});

it("readPriorSiteSendOutcomes strips long HTML script blocks before truncating prior-site evidence", async () => {
  const origin = "https://apply.replica.test";
  const longScriptEvidence = `HTTP 400: <html><head><script>${"var bugsnag='huge';".repeat(500)}</script></head><body><div role="alert">Verification failed</div></body></html>`;
  const repository = {
    listSubmissionOutcomeRecords: () =>
      Promise.resolve([
        SubmissionOutcomeRecordSchema.parse({
          id: "outcome_html_script_1",
          preflightId: "preflight_html_script_1",
          idempotencyKey: "send_html_script_1",
          authorityEnvelopeId: "env_html_script_1",
          authorityRevision: 1,
          runId: "run_html_script_1",
          applicationRecordId: "application_1",
          jobId: "1",
          resultId: "result_1",
          outcome: "not_submitted",
          attemptedAt: "2026-12-03T10:00:00.000Z",
          verifiedAt: "2026-12-03T10:00:05.000Z",
          evidence: [
            {
              id: "ev_1",
              kind: "employer_site_state",
              observedAt: "2026-12-03T10:00:05.000Z",
              destination: { origin, safePath: "/jobs/1/apply" },
              artifactRefId: null,
              summary: longScriptEvidence,
            },
          ],
          retry: { eligible: false, blockReason: "policy_decision" },
        }),
      ]),
    getSubmissionPreflightRecord: () => Promise.resolve(null),
  };
  const outcomes = await readPriorSiteSendOutcomes(repository, origin);
  expect(outcomes).toHaveLength(1);
  expect(outcomes[0]?.evidence).toEqual(["HTTP 400: Verification failed"]);
});

it("readPriorSiteSendOutcomes matches submitted applications missing applyUrl via recordedUrls", async () => {
  const origin = "https://soundsnap.careers-page.test";
  const recordedUrl = `${origin}/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply`;
  const repository = {
    listSubmissionOutcomeRecords: () => Promise.resolve([]),
    getSubmissionPreflightRecord: () => Promise.resolve(null),
  };
  const outcomes = await readPriorSiteSendOutcomes(repository, origin, {
    company: "Soundsnap",
    applications: [
      {
        source: "applications",
        id: 46,
        jobId: 5161,
        mode: "autonomous_submit",
        title: "Senior Full-Stack Engineer / Technical Lead",
        company: "Soundsnap",
        location: "Remote",
        state: "submitted",
        attempt: 2,
        queuedAt: "2026-11-27T02:20:00.000Z",
        updatedAt: "2026-11-27T02:28:08.000Z",
        submittedAt: "2026-11-27T02:28:08.000Z",
        error: null,
        url: "https://himalayas.test/companies/soundsnap/jobs/tech-lead",
        applyUrl: null,
        recordedUrls: [recordedUrl],
        submissionOutcome: null,
      },
    ],
  });
  expect(outcomes).toEqual([
    expect.objectContaining({
      outcome: "submitted",
      applicationId: 46,
      company: "Soundsnap",
      postingUrl: recordedUrl,
    }),
  ]);
});

it("readPriorSiteSendOutcomes detects multi-employer origins order-independently and prefers authoritative sanitized postingUrl", async () => {
  const origin = "https://shared-ats.test";
  const at = "2026-12-01T12:00:00.000Z";
  const alphaApp = {
    source: "applications" as const,
    id: 1,
    jobId: 11,
    mode: "autonomous_submit" as const,
    title: "Engineer",
    company: "Alpha",
    location: "Remote",
    state: "submitted" as const,
    attempt: 1,
    queuedAt: at,
    updatedAt: at,
    submittedAt: at,
    error: null,
    url: `${origin}/jobs/11`,
    applyUrl: null,
    submissionOutcome: null,
  };
  const alphaCloudApp = {
    ...alphaApp,
    id: 2,
    jobId: 12,
    company: "Alpha Cloud",
    url: `${origin}/jobs/12`,
  };
  const alphaHealthApp = {
    ...alphaApp,
    id: 3,
    jobId: 13,
    company: "Alpha Health",
    url: "https://board.test/jobs/13",
    recordedUrls: [
      "https://user:pw@other-board.test/intermediate/999?token=secret",
      `${origin}/jobs/2000/apply?token=tok123&id=2000`,
    ],
    submissionOutcome: {
      outcome: "submitted" as const,
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          kind: "employer_site_state" as const,
          observedAt: at,
          destination: { origin, safePath: "/jobs/2000/apply" },
          summary: "Confirmed.",
        },
      ],
    },
  };
  const repository = {
    listSubmissionOutcomeRecords: () => Promise.resolve([]),
    getSubmissionPreflightRecord: () => Promise.resolve(null),
  };

  // Both orders (Alpha first vs Alpha Health first) MUST detect multi-employer
  // origin pairwise and exclude Alpha Cloud while returning Alpha Health's
  // authoritative sanitized postingUrl (never the intermediate recordedUrls[0]).
  for (const order of [
    [alphaApp, alphaCloudApp, alphaHealthApp],
    [alphaHealthApp, alphaCloudApp, alphaApp],
  ]) {
    const outcomes = await readPriorSiteSendOutcomes(repository, origin, {
      company: "Alpha Health",
      applications: order,
    });
    expect(outcomes.map((entry) => entry.applicationId)).not.toContain(2);
    expect(outcomes).toContainEqual(
      expect.objectContaining({
        applicationId: 3,
        company: "Alpha Health",
        postingUrl: `${origin}/jobs/2000/apply`,
      }),
    );
  }
});

it("readPriorSiteSendOutcomes omits postingUrl when applyUrl, recordedUrls, and url are all rejected by sanitizeRecordedUrl", async () => {
  const origin = "https://apply.rejected-url.test";
  const at = "2026-12-02T10:00:00.000Z";
  const rejectedApps = [
    {
      source: "applications" as const,
      id: 91,
      jobId: 901,
      mode: "autonomous_submit" as const,
      title: "JS URL Role",
      company: "Rejected URL Co",
      location: "Remote",
      state: "submitted" as const,
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: at,
      error: null,
      url: "javascript:alert(1)",
      applyUrl: "file:///etc/passwd",
      recordedUrls: ["https://mail.google.com/mail/u/0/#inbox/secret"],
      submissionOutcome: null,
    },
    {
      source: "applications" as const,
      id: 92,
      jobId: 902,
      mode: "autonomous_submit" as const,
      title: "Mailbox URL Role",
      company: "Rejected URL Co",
      location: "Remote",
      state: "submitted" as const,
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: at,
      error: null,
      url: "https://mail.google.com/mail/u/0/#inbox/abc",
      applyUrl: "mailto:jobs@rejected-url.test",
      recordedUrls: ["javascript:void(0)"],
      submissionOutcome: null,
    },
  ];
  const repository = {
    listSubmissionOutcomeRecords: () =>
      Promise.resolve([
        {
          id: "outcome-91",
          preflightId: "preflight-91",
          idempotencyKey: "application_91_attempt_1",
          applicationRecordId: "application_91",
          jobId: "901",
          runId: "application_run_91",
          resultId: "application_91_attempt_1",
          outcome: "submitted" as const,
          attemptedAt: at,
          verifiedAt: at,
          evidence: [
            {
              kind: "employer_site_state" as const,
              observedAt: at,
              destination: { origin, safePath: "/" },
              summary: "Application submitted.",
            },
          ],
        },
      ]),
    getSubmissionPreflightRecord: () => Promise.resolve(null),
  };

  const outcomes = await readPriorSiteSendOutcomes(repository, origin, {
    company: "Rejected URL Co",
    applications: rejectedApps,
  });

  expect(outcomes).toHaveLength(2);
  for (const outcome of outcomes) {
    expect(outcome.postingUrl).toBeUndefined();
    expect("postingUrl" in outcome).toBe(false);
  }
  const serialized = JSON.stringify(outcomes);
  expect(serialized).not.toContain("javascript:");
  expect(serialized).not.toContain("file:///");
  expect(serialized).not.toContain("mail.google.com");
  expect(serialized).not.toContain("mailto:");
});

it("readPriorSiteSendOutcomes honors effective send_keys revisions, keeps distinct effective uncertain keys visible, and prefers receipt evidence URL", async () => {
  const origin = "https://jobs.ashby.test";
  const t1 = "2026-12-01T10:00:00.000Z";
  const t2 = "2026-12-01T10:02:00.000Z";
  const t3 = "2026-12-01T10:05:00.000Z";

  const makeOutcome = (
    id: string,
    idempotencyKey: string,
    preflightId: string,
    outcome: "submitted" | "not_submitted" | "outcome_uncertain",
    safePath: string,
    summary: string,
    attemptedAt: string,
    verifiedAt: string | null,
  ) => ({
    id,
    preflightId,
    idempotencyKey,
    authorityEnvelopeId: "auth_1",
    authorityRevision: 1,
    runId: "run_1",
    jobId: "700",
    resultId: "application_700_attempt_1",
    applicationRecordId: "application_700",
    outcome,
    attemptedAt,
    verifiedAt,
    evidence: [
      {
        id: `ev_${id}`,
        kind: "employer_site_state" as const,
        observedAt: verifiedAt ?? attemptedAt,
        destination: { origin, safePath },
        artifactRefId: null,
        summary,
      },
    ],
    retry:
      outcome === "submitted"
        ? { eligible: false, blockReason: "submission_confirmed" as const }
        : outcome === "outcome_uncertain"
          ? { eligible: false, blockReason: "outcome_uncertain" as const }
          : { eligible: true, blockReason: null },
  });

  // Key 1: submitted -> not_submitted (superseded confirmation must NOT leak)
  const k1Old = makeOutcome(
    "out_k1_old",
    "idem_k1",
    "pf_k1",
    "submitted",
    "/acme/role-1/application",
    "Premature confirmation.",
    t1,
    t1,
  );
  const k1New = makeOutcome(
    "out_k1_new",
    "idem_k1",
    "pf_k1",
    "not_submitted",
    "/acme/role-1/application",
    "Revised to not submitted.",
    t1,
    t2,
  );
  // Key 2: submitted -> outcome_uncertain (must surface outcome_uncertain, not old submitted)
  const k2Old = makeOutcome(
    "out_k2_old",
    "idem_k2",
    "pf_k2",
    "submitted",
    "/acme/role-2/application",
    "Old unverified submit.",
    t1,
    t1,
  );
  const k2New = makeOutcome(
    "out_k2_new",
    "idem_k2",
    "pf_k2",
    "outcome_uncertain",
    "/acme/role-2/application",
    "Revised to uncertain after site check.",
    t1,
    null,
  );
  // Key 3: distinct confirmed submitted send on the same job (must stay confirmed AND not hide Key 2)
  const k3Confirmed = makeOutcome(
    "out_k3_ok",
    "idem_k3",
    "pf_k3",
    "submitted",
    "/acme/role-3/application",
    "Confirmed on employer portal.",
    t3,
    t3,
  );

  const keyPointers = new Map<
    string,
    {
      outcomeId: string;
      outcome: "submitted" | "not_submitted" | "outcome_uncertain";
    }
  >([
    ["idem_k1", { outcomeId: "out_k1_new", outcome: "not_submitted" }],
    ["idem_k2", { outcomeId: "out_k2_new", outcome: "outcome_uncertain" }],
    ["idem_k3", { outcomeId: "out_k3_ok", outcome: "submitted" }],
  ]);

  const repository = {
    listSubmissionOutcomeRecords: () =>
      Promise.resolve([k1Old, k1New, k2Old, k2New, k3Confirmed]),
    getSubmissionPreflightRecord: () => Promise.resolve(null),
    getSubmissionIdempotencyRecord: (idempotencyKey: string) => {
      const pointer = keyPointers.get(idempotencyKey);
      return Promise.resolve(
        pointer
          ? ({
              id: `key_${idempotencyKey}`,
              idempotencyKey,
              preflightId: `pf_${idempotencyKey}`,
              authorityEnvelopeId: "auth_1",
              authorityRevision: 1,
              runId: "run_1",
              jobId: "700",
              resultId: "application_700_attempt_1",
              applicationRecordId: "application_700",
              status:
                pointer.outcome === "outcome_uncertain"
                  ? "outcome_uncertain"
                  : "resolved",
              revision: 2,
              createdAt: t1,
              updatedAt: t3,
              armedAt: t1,
              revokedAt: null,
              outcomeId: pointer.outcomeId,
              outcome: pointer.outcome,
            } as const)
          : null,
      );
    },
  };

  const outcomes = await readPriorSiteSendOutcomes(repository, origin, {
    company: "Acme",
    applications: [
      {
        source: "applications" as const,
        id: 700,
        jobId: 700,
        mode: "autonomous_submit" as const,
        title: "Staff Engineer",
        company: "Acme",
        location: "Remote",
        state: "submitted" as const,
        attempt: 3,
        queuedAt: t1,
        updatedAt: t3,
        submittedAt: t3,
        error: null,
        url: "https://board.test/jobs/700",
        applyUrl: `${origin}/acme/current-other-form/application`,
        submissionOutcome: null,
      },
    ],
  });

  expect(outcomes.map((o) => [o.outcome, o.evidence[0]])).toEqual([
    ["not_submitted", "Revised to not submitted."],
    ["outcome_uncertain", "Revised to uncertain after site check."],
    ["submitted", "Confirmed on employer portal."],
  ]);
  expect(outcomes.find((o) => o.outcome === "submitted")?.postingUrl).toBe(
    `${origin}/acme/role-3/application`,
  );
});

it("resumed own_browser handoff does not resurrect a field cleared in the resumed run from the prior send snapshot", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  const pageUrl = "https://replica.test/jobs/0/apply";
  preparation.finalUrl = pageUrl;
  const control = {
    identity: { ref: "submit", signature: "d".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: -1,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "b".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: () =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        reason: "action_issued",
        observation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 0,
          requestsAfterClick: [],
        },
      }),
  });

  // Attempt 1: send snapshot contains Location, Full Name, and Additional note; pauses for person.
  preparation.answers = [
    {
      question: "Full Name",
      answer: "Robin Ashford",
      source: "your profile",
      written: true,
      groundedIn: ["profile.fullName"],
    },
    {
      question: "Additional note",
      answer: "Old cover note",
      source: "chosen for this application",
      written: true,
      groundedIn: [],
    },
  ];
  preparation.blocker = {
    code: "security_challenge",
    requiresPerson: true,
    summary: "Complete verification.",
    detail: "Complete verification.",
    nextActionLabel: "Open the application",
  };
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const row = f.applications.listApplications().rows[0]!;
  const sent = await preparation.submitApplication!(
    {
      callId: "prior-run-send-snapshot",
      actionRef: "submit",
      actionLabel: "Submit",
    },
    {
      observation: {
        pageUrl,
        headings: [],
        step: { label: null, index: null, total: null },
        answeredFields: ["Location", "Full Name", "Additional note"],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: {
        reviewFilled: [
          {
            ref: "c0",
            label: "Full Name",
            control: "text",
            questionKind: "other",
            at: "2026-12-03T10:00:00.000Z",
            answer: {
              value: "Robin Ashford",
              kind: "other",
              sourceId: "profile.fullName",
              sourceKind: "profile",
              provenanceLabel: "your profile",
              groundedIn: ["profile.fullName"],
            },
          },
          {
            ref: "c1",
            label: "Location",
            control: "text",
            questionKind: "other",
            at: "2026-12-03T10:00:00.000Z",
            answer: {
              value: "Austin, TX",
              kind: "other",
              sourceId: "profile.currentLocation",
              sourceKind: "profile",
              provenanceLabel: "your profile",
              groundedIn: ["profile.currentLocation"],
            },
          },
          {
            ref: "c2",
            label: "Additional note",
            control: "text",
            questionKind: "other",
            at: "2026-12-03T10:00:00.000Z",
            answer: {
              value: "Old cover note",
              kind: "other",
              sourceId: "chosen.c2",
              sourceKind: "generated",
              provenanceLabel: "chosen for this application",
              groundedIn: [],
            },
          },
          {
            ref: "c3",
            fieldKey: "step1_city",
            label: "City",
            control: "text",
            questionKind: "other",
            at: "2026-12-03T10:00:00.000Z",
            answer: {
              value: "Prishtina",
              kind: "other",
              sourceId: "profile.currentLocation",
              sourceKind: "profile",
              provenanceLabel: "your profile",
              groundedIn: ["profile.currentLocation"],
            },
          },
          {
            ref: "c4",
            fieldKey: "step2_city",
            label: "City",
            control: "text",
            questionKind: "other",
            at: "2026-12-03T10:00:00.000Z",
            answer: {
              value: "London",
              kind: "other",
              sourceId: "chosen.c4",
              sourceKind: "generated",
              provenanceLabel: "chosen for this application",
              groundedIn: [],
            },
          },
        ],
        reviewAttachments: [],
      },
    },
  );
  await preparation.recordSendOutcome!({
    sendCallId: sent.sendCallId!,
    outcome: "waiting",
    evidence:
      "Site requested verification challenge before confirming submission.",
    pageUrl,
  });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  const handoffInstructions =
    "Site still refuses verification. Finish in your own browser.";
  preparation.answers = [
    {
      question: "Full Name",
      answer: "Robin Ashford",
      source: "your profile",
      written: true,
      groundedIn: ["profile.fullName"],
    },
  ];
  preparation.postSendClearedFieldKeys = ["step2_city"];
  preparation.postSendClearedLabels = ["city", "additional note"];
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: handoffInstructions,
    detail: handoffInstructions,
    nextActionLabel: "Open in my browser",
  };
  const taskId = f.applications.needsYou.list().rows[0]!.id;
  await f.service.checkAccess(taskId);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.attempt).toBe(2),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );

  const answers =
    f.applications
      .getWork(row.id)
      ?.reviewCard?.answers.map(({ question, answer }) => [question, answer]) ??
    [];
  expect(answers).toContainEqual(["Full Name", "Robin Ashford"]);
  expect(answers).toContainEqual(["Location", "Austin, TX"]);
  expect(answers).toContainEqual(["City", "Prishtina"]);
  expect(answers).not.toContainEqual(["City", "London"]);
  expect(answers.some(([question]) => question === "Additional note")).toBe(
    false,
  );
});

it("preserves Gmail dispositions, Needs you handoffs, and appliedDate untouched while redacting raw mailbox headers, URLs, and observed excerpts in place", async () => {
  const f = await setup(4);
  await f.service.start();

  // 1. Negative/waitlist skip mentioning Gmail preserves exact disposition (never rewritten to "already submitted").
  f.applications.applyJobs({ selection: { ids: [f.ids[0]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const waitlistSkip = "Gmail had no receipt, employer says waitlisted";
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail: waitlistSkip,
    summary: waitlistSkip,
    skipReason: waitlistSkip,
  });

  // 2. Needs you pause/blocker mentioning Gmail preserves full explanation.
  const gmailHandoff =
    "Please check Gmail for the employer's magic link and continue in your browser.";
  preparation.notReadyToSend = true;
  preparation.blocker = {
    code: "site_login_required",
    requiresPerson: true,
    summary: gmailHandoff,
    detail: gmailHandoff,
    nextActionLabel: "Open the application",
  };
  f.applications.applyJobs({ selection: { ids: [f.ids[1]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.releases.shift()!({
    ...ready(),
    state: "paused",
    detail: gmailHandoff,
    summary: gmailHandoff,
    blocker: {
      code: "site_login_required",
      summary: gmailHandoff,
      detail: gmailHandoff,
      url: "https://replica.test/verify",
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
    },
  });
  await vi.waitFor(() => {
    const row = f.applications
      .listApplications()
      .rows.find((entry) => entry.jobId === f.ids[1]);
    expect(row?.state).toBe("needs_you");
  });
  preparation.notReadyToSend = false;
  preparation.blocker = null;

  // 3. Explicit raw email headers + mailbox URL redact sensitive values in place while preserving appliedDate untouched.
  f.applications.applyJobs({ selection: { ids: [f.ids[2]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail:
      "Checked https://mail.google.com/mail/u/0/#inbox/abc123; From: apply@lemon.io | Subject: Application to Lemon.io platform",
    summary: "From: apply@lemon.io | Subject: Application to Lemon.io platform",
    alreadyApplied: {
      evidence:
        "From: apply@lemon.io | Subject: Application to Lemon.io platform (applied November 28, 2026)",
      appliedDate: "November 28, 2026",
    },
  });

  // 4. Clean employer-page evidence (including contact email) stays verbatim.
  f.applications.applyJobs({ selection: { ids: [f.ids[3]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  const employerPageEvidence =
    "Already applied on jobs.employer.test; contact recruiting@employer.test";
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail: employerPageEvidence,
    alreadyApplied: {
      evidence: employerPageEvidence,
      appliedDate: "2026-11-28",
    },
  });

  await vi.waitFor(() =>
    expect(
      f.applications.listApplications({ state: "skipped" }).rows,
    ).toHaveLength(3),
  );

  const rows = f.applications.listApplications().rows;
  const waitlistRow = rows.find((entry) => entry.jobId === f.ids[0])!;
  const needsYouRow = rows.find((entry) => entry.jobId === f.ids[1])!;
  const mailboxRow = rows.find((entry) => entry.jobId === f.ids[2])!;
  const employerRow = rows.find((entry) => entry.jobId === f.ids[3])!;

  expect(waitlistRow.error).toBe(waitlistSkip);
  expect(f.applications.getWork(waitlistRow.id)?.execution.skipReason).toBe(
    waitlistSkip,
  );
  expect(waitlistRow.error).not.toContain("already submitted");

  const needsYouWork = f.applications.getWork(needsYouRow.id);
  expect(needsYouWork?.execution.summary).toBe(gmailHandoff);
  expect(needsYouWork?.execution.detail).toBe(gmailHandoff);
  expect(needsYouWork?.execution.blocker?.summary).toBe(gmailHandoff);
  expect(needsYouWork?.execution.blocker?.detail).toBe(gmailHandoff);
  expect(
    f.applications.needsYou.accessForApplication(needsYouRow.id)[0]?.prompt,
  ).toBe(gmailHandoff);

  const mailboxWork = f.applications.getWork(mailboxRow.id);
  const serializedMailbox = JSON.stringify({ mailboxRow, mailboxWork });
  expect(serializedMailbox).not.toContain("apply@lemon.io");
  expect(serializedMailbox).not.toContain("Application to Lemon.io platform");
  expect(serializedMailbox).not.toContain("mail.google.com");
  expect(mailboxRow.error).toBe(
    "From: @lemon.io | Subject: [mailbox text omitted] (applied November 28, 2026)",
  );
  expect(mailboxWork?.execution.alreadyApplied?.appliedDate).toBe(
    "November 28, 2026",
  );
  expect(mailboxWork?.execution.detail).toContain("[mailbox address omitted]");

  expect(employerRow.error).toBe(employerPageEvidence);
  expect(
    f.applications.getWork(employerRow.id)?.execution.alreadyApplied?.evidence,
  ).toBe(employerPageEvidence);
  expect(
    f.applications.getWork(employerRow.id)?.execution.alreadyApplied
      ?.appliedDate,
  ).toBe("2026-11-28");
});

it("redacts observed mailbox sender, subject, and body excerpts in place across alreadyApplied, skipReason, error, and send-ledger evidence while keeping surrounding prose and clean employer evidence verbatim", async () => {
  const f = await setup(5);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();

  const bareSender = "apply@lemon.io";
  const bareSubject = "Application to Lemon.io platform";
  const bareBody =
    "Thank you for applying to Lemon.io. Your profile is under review.";
  const mailboxBody = [
    `From: ${bareSender}`,
    `Subject: ${bareSubject}`,
    bareBody,
  ].join("\n");

  // 1. Observed sender address in prose is redacted to its domain while preserving surrounding disposition.
  f.applications.applyJobs({ selection: { ids: [f.ids[0]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  await withVerificationPrivacy(async () => {
    rememberPrivateMailboxText(mailboxBody);
    await preparation.onProgress?.({
      step: 1,
      note: "checking mailbox",
      progressSteps: 1,
      elapsedMs: 10,
    });
  });
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail: `Already applied on 2026-11-10 per email from ${bareSender}.`,
    summary: `Confirmed via ${bareSender}`,
    alreadyApplied: {
      evidence: `Already applied on 2026-11-10 per email from ${bareSender}.`,
      appliedDate: "2026-11-10",
    },
    skipReason: `Already applied per ${bareSender}`,
  });

  // 2. Observed bare subject in alreadyApplied.evidence, skipReason, and error is redacted in place; appliedDate stays untouched.
  f.applications.applyJobs({ selection: { ids: [f.ids[1]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  await withVerificationPrivacy(async () => {
    rememberPrivateMailboxText(mailboxBody);
    await preparation.onProgress?.({
      step: 1,
      note: "checking mailbox",
      progressSteps: 1,
      elapsedMs: 10,
    });
  });
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail: `Found receipt "${bareSubject}" on 2026-11-10.`,
    summary: bareSubject,
    alreadyApplied: {
      evidence: `Found receipt "${bareSubject}" on 2026-11-10.`,
      appliedDate: "2026-11-10",
    },
    skipReason: bareSubject,
  });

  // 3. Observed body excerpt in failed run error and send-ledger evidence is redacted in place.
  f.applications.applyJobs({ selection: { ids: [f.ids[2]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  await withVerificationPrivacy(async () => {
    rememberPrivateMailboxText(mailboxBody);
    await preparation.recordSendOutcome!({
      sendCallId: "send-bare-body",
      outcome: "failed",
      evidence: `Submission failed after seeing ${bareBody}`,
      pageUrl: "https://jobs.example.test/apply/2",
    });
  });
  f.releases.shift()!({
    ...ready(),
    state: "failed",
    detail: `Failed after reading: ${bareBody}`,
    summary: bareBody,
  });

  // 4. Clean employer-page evidence (including non-mailbox employer email) survives verbatim even after mailbox read.
  f.applications.applyJobs({ selection: { ids: [f.ids[3]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  const cleanEmployerAlreadyApplied =
    "Already applied on jobs.employer.test; contact recruiting@employer.test";
  const cleanEmployerSendEvidence =
    'Lever returned HTTP 400 "There was an error verifying your application."';
  await withVerificationPrivacy(async () => {
    rememberPrivateMailboxText(mailboxBody);
    await preparation.recordSendOutcome!({
      sendCallId: "send-clean-employer",
      outcome: "failed",
      evidence: cleanEmployerSendEvidence,
      pageUrl: "https://jobs.example.test/apply/3",
    });
  });
  f.releases.shift()!({
    ...ready(),
    state: "cancelled",
    detail: cleanEmployerAlreadyApplied,
    alreadyApplied: {
      evidence: cleanEmployerAlreadyApplied,
      appliedDate: "2026-11-10",
    },
  });

  // 5. Confirmed send-ledger evidence redacts observed sender/subject in place while preserving disposition.
  f.applications.applyJobs({ selection: { ids: [f.ids[4]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(5));
  await withVerificationPrivacy(async () => {
    rememberPrivateMailboxText(mailboxBody);
    await preparation.recordSendOutcome!({
      sendCallId: "send-confirmed-bare-sender",
      outcome: "uncertain",
      evidence: `Checked mail from ${bareSender}`,
      pageUrl: "https://jobs.example.test/apply/4",
    });
    await preparation.recordSendOutcome!({
      sendCallId: "send-confirmed-bare-subject",
      outcome: "confirmed",
      evidence: `Confirmed by receipt "${bareSubject}"`,
      pageUrl: "https://jobs.example.test/apply/4",
    });
  });
  f.releases.shift()!({
    ...ready(),
    state: "ready",
    detail: `Receipt seen: ${bareBody}`,
    summary: bareBody,
  });

  await vi.waitFor(() => {
    const all = f.applications.listApplications().rows;
    expect(
      all.filter(
        (r) =>
          r.state === "skipped" ||
          r.state === "failed" ||
          r.state === "submitted",
      ),
    ).toHaveLength(5);
  });

  const rows = f.applications.listApplications().rows;
  const senderRow = rows.find((entry) => entry.jobId === f.ids[0])!;
  const subjectRow = rows.find((entry) => entry.jobId === f.ids[1])!;
  const bodyRow = rows.find((entry) => entry.jobId === f.ids[2])!;
  const employerRow = rows.find((entry) => entry.jobId === f.ids[3])!;
  const confirmedRow = rows.find((entry) => entry.jobId === f.ids[4])!;

  for (const [label, row] of [
    ["sender", senderRow],
    ["subject", subjectRow],
    ["body", bodyRow],
    ["confirmed", confirmedRow],
  ] as const) {
    const work = f.applications.getWork(row.id);
    const serialized = JSON.stringify({ row, work });
    expect(serialized, label).not.toContain(bareSender);
    expect(serialized, label).not.toContain(bareSubject);
    expect(serialized, label).not.toContain(
      "Thank you for applying to Lemon.io",
    );
    expect(serialized, label).not.toContain("Your profile is under review");
  }

  expect(senderRow.error).toBe(
    "Already applied on 2026-11-10 per email from @lemon.io.",
  );
  expect(
    f.applications.getWork(senderRow.id)?.execution.alreadyApplied?.evidence,
  ).toBe("Already applied on 2026-11-10 per email from @lemon.io.");
  expect(f.applications.getWork(senderRow.id)?.execution.skipReason).toBe(
    "Already applied per @lemon.io",
  );
  expect(subjectRow.error).toBe(
    'Found receipt "[mailbox text omitted]" on 2026-11-10.',
  );
  expect(
    f.applications.getWork(subjectRow.id)?.execution.alreadyApplied?.evidence,
  ).toBe('Found receipt "[mailbox text omitted]" on 2026-11-10.');
  expect(
    f.applications.getWork(subjectRow.id)?.execution.alreadyApplied
      ?.appliedDate,
  ).toBe("2026-11-10");
  expect(f.applications.getWork(subjectRow.id)?.execution.skipReason).toBe(
    "[mailbox text omitted]",
  );
  expect(bodyRow.error).toBe(
    "Submission failed after seeing [mailbox text omitted]",
  );
  expect(f.applications.getWork(bodyRow.id)?.execution.detail).toBe(
    "Failed after reading: [mailbox text omitted]",
  );

  // Verify send-ledger evidence records in-place redacted mailbox items and preserved employer evidence.
  const allOutcomes = await guards.listSubmissionOutcomeRecords();
  const outcomesFor = (jobId: number) =>
    allOutcomes.filter((entry) => entry.jobId === String(jobId));

  expect(outcomesFor(f.ids[2]!)[0]?.evidence[0]?.summary).toBe(
    "Submission failed after seeing [mailbox text omitted]",
  );
  expect(outcomesFor(f.ids[3]!)[0]?.evidence[0]?.summary).toBe(
    cleanEmployerSendEvidence,
  );
  expect(
    outcomesFor(f.ids[4]!).map((entry) => entry.evidence[0]?.summary),
  ).toEqual([
    "Checked mail from @lemon.io",
    'Confirmed by receipt "[mailbox text omitted]"',
  ]);

  // Clean employer-page already-applied evidence survives verbatim.
  expect(
    f.applications.getWork(employerRow.id)?.execution.alreadyApplied?.evidence,
  ).toBe(cleanEmployerAlreadyApplied);
  // The model's finish says the site shows an earlier application: the row
  // is skipped with that evidence, and the not-sent send keeps its own
  // evidence in the ledger (checked above).
  expect(employerRow.state).toBe("skipped");
  expect(employerRow.error).toBe(cleanEmployerAlreadyApplied);
  expect(f.applications.getSubmissionReceipt(employerRow.id)?.outcome).toBe(
    "not_submitted",
  );
});

it("missing phone dialing-code policy answered on Site A can be free-text, is supplied to Site B, and ordinary employer-specific answers stay site-scoped", async () => {
  const f = await setup(5);
  const [siteA, siteB, empA1, empA2, empB] = f.ids;
  f.jobs
    .sql("UPDATE jobs SET url=?, apply_url=? WHERE id=?")
    .run(
      "https://company-a.factorial.es/jobs/1",
      "https://company-a.factorial.es/apply/1",
      siteA!,
    );
  f.jobs
    .sql("UPDATE jobs SET url=?, apply_url=? WHERE id=?")
    .run(
      "https://company-b.example.com/jobs/2",
      "https://company-b.example.com/apply/2",
      siteB!,
    );
  f.jobs
    .sql("UPDATE jobs SET url=?, apply_url=? WHERE id=?")
    .run(
      "https://emp-a.example.com/jobs/1",
      "https://emp-a.example.com/apply/1",
      empA1!,
    );
  f.jobs
    .sql("UPDATE jobs SET url=?, apply_url=? WHERE id=?")
    .run(
      "https://emp-a.example.com/jobs/2",
      "https://emp-a.example.com/apply/2",
      empA2!,
    );
  f.jobs
    .sql("UPDATE jobs SET url=?, apply_url=? WHERE id=?")
    .run(
      "https://emp-b.example.com/jobs/3",
      "https://emp-b.example.com/apply/3",
      empB!,
    );
  const policyPrompt =
    "When a phone dialing-code picker omits Kosovo (+383) and offers Albania (+355) or Spain (+34), what should I do?";
  const policyAnswer =
    "Skip applications whenever Kosovo (+383) is missing from the phone dialing-code picker.";
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: [siteA!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "paused",
      summary: "Phone dialing-code picker omits +383.",
      detail: "Asked person for reusable dialing-code policy.",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Answer in Needs you",
      questions: [
        {
          id: "named_missing_dialing_code_383",
          prompt: policyPrompt,
          kind: "other",
          answerControlType: "text",
          isRequired: true,
          detectedAt: new Date().toISOString(),
          answerOptions: [],
          suggestedAnswers: [],
          submittedAnswer: null,
          status: "detected",
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.needsYou.list().rows).toHaveLength(1),
  );
  const taskA = f.applications.needsYou.list().rows[0]!;
  expect(taskA.input).toBe("text");
  expect(taskA.options).toEqual([]);

  // Person saves an explicitly reusable free-text policy (not trapped in picker options)
  const answered = f.applications.needsYou.answer({
    id: taskA.id,
    answer: policyAnswer,
    remember: true,
  });
  expect(answered.resolved).toBe(true);
  // Stop siteA so only siteB runs next
  const appA = f.applications.listApplications().rows[0]!;
  f.applications.stop(appA.id);

  // Site B receives that saved policy in reusableAnswers and follows it without opening another Needs you card
  const beforeSiteB = preparation.givenAnswers.length;
  const beforeExecuteCalls = f.execute.mock.calls.length;
  f.applications.applyJobs({ selection: { ids: [siteB!] } });
  await vi.waitFor(() =>
    expect(f.execute.mock.calls.length).toBeGreaterThan(beforeExecuteCalls),
  );
  const siteBApp = f.applications
    .listApplications()
    .rows.find((row) => row.jobId === siteB)!;
  expect(siteBApp).toBeDefined();
  const siteBExecuteInput = f.execute.mock.calls.at(-1)?.[1];
  expect(siteBExecuteInput?.job.id).toBe(String(siteB));
  expect(siteBExecuteInput?.job.canonicalUrl).toBe(
    "https://company-b.example.com/jobs/2",
  );
  expect(preparation.givenAnswers.length).toBeGreaterThan(beforeSiteB);
  const siteBReusable = preparation.givenAnswers.at(-1) ?? [];
  const hasSavedPolicy = siteBReusable.some(
    (saved) => saved.question === policyPrompt && saved.answer === policyAnswer,
  );
  expect(hasSavedPolicy).toBe(true);
  // Model follows the supplied reusable policy directly (declines without opening a second Needs you card)
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse(
      hasSavedPolicy
        ? {
            state: "cancelled",
            summary: "Application not sent",
            detail:
              "Phone dialing-code picker omitted +383; followed saved policy to skip.",
            submittedAt: null,
            outcome: null,
            nextActionLabel: null,
            questions: [],
          }
        : ready(),
    ),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(siteBApp.id)?.state).toBe("stopped"),
  );
  expect(f.applications.needsYou.list().rows).toHaveLength(0);

  // Ordinary employer-specific Needs you cards created through the service:
  // answering Employer A's card resumes Employer A's second posting on the same
  // origin while Employer B on a different origin stays paused.
  const motivationQuestion = (id: string) =>
    ApplyExecutionResultSchema.parse({
      state: "paused",
      summary: "Employer motivation needed.",
      detail: "Asked employer-specific motivation.",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Answer in Needs you",
      questions: [
        {
          id,
          prompt: "Why do you want to work here?",
          kind: "other",
          answerControlType: "text",
          isRequired: true,
          detectedAt: new Date().toISOString(),
          answerOptions: [],
          suggestedAnswers: [],
          submittedAnswer: null,
          status: "detected",
        },
      ],
    });
  for (const [idx, jobId] of [empA1!, empA2!, empB!].entries()) {
    const prevCount = f.execute.mock.calls.length;
    f.applications.applyJobs({ selection: { ids: [jobId] } });
    await vi.waitFor(() =>
      expect(f.execute.mock.calls.length).toBeGreaterThan(prevCount),
    );
    f.releases.shift()!(motivationQuestion(`q_motivation_${idx}`));
  }
  const appEmpA1 = f.applications
    .listApplications()
    .rows.find((row) => row.jobId === empA1)!;
  const appEmpA2 = f.applications
    .listApplications()
    .rows.find((row) => row.jobId === empA2)!;
  const appEmpB = f.applications
    .listApplications()
    .rows.find((row) => row.jobId === empB)!;
  await vi.waitFor(() => {
    expect(f.applications.getApplication(appEmpA1.id)?.state).toBe("needs_you");
    expect(f.applications.getApplication(appEmpA2.id)?.state).toBe("needs_you");
    expect(f.applications.getApplication(appEmpB.id)?.state).toBe("needs_you");
  });
  const empA1Task = f.applications.needsYou.forApplication(appEmpA1.id)[0]!;
  expect(empA1Task).toBeDefined();

  // Pause background claiming before answering so we observe exact queued wakeups
  f.service.stop();
  const resolvedA = f.applications.needsYou.answer({
    id: empA1Task.id,
    answer: "I love Employer A's mission.",
    remember: true,
  });
  expect(resolvedA).toEqual({ resolved: true, queued: 2 });
  expect(f.applications.getApplication(appEmpA1.id)?.state).toBe("queued");
  expect(f.applications.getApplication(appEmpA2.id)?.state).toBe("queued");
  expect(f.applications.getApplication(appEmpB.id)?.state).toBe("needs_you");
});

it("startup reconciliation during service.start() keeps a reworded different-key Needs you card paused on the same site", async () => {
  const f = await setup(2);
  f.service.stop();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  const appA = f.applications.claimNext()!;
  const appB = f.applications.claimNext()!;
  const askA = f.applications.needsYou.request(
    {
      applicationId: appA.id,
      attempt: appA.attempt,
      kind: "question",
      fieldKey: "notice_a",
      key: "notice_period_a",
      scope: { siteOrigin: "https://replica.test" },
      prompt: "What is your notice period?",
      input: "text",
      options: [],
      reusePrompt: true,
    },
    { reuseAnswers: false },
  );
  if (askA.status !== "needs_you") throw new Error("Expected card A.");
  const askB = f.applications.needsYou.request(
    {
      applicationId: appB.id,
      attempt: appB.attempt,
      kind: "question",
      fieldKey: "notice_b",
      key: "notice_period_b",
      scope: { siteOrigin: "https://replica.test" },
      prompt: "How much notice do you need to give?",
      input: "text",
      options: [],
      reusePrompt: true,
    },
    { reuseAnswers: false },
  );
  if (askB.status !== "needs_you") throw new Error("Expected card B.");

  // Answering + remembering Card A wakes only appA and leaves reworded Card B paused.
  expect(
    f.applications.needsYou.answer({
      id: askA.task.id,
      answer: "30 days",
      remember: true,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(f.applications.getApplication(appB.id)?.state).toBe("needs_you");

  // Starting the service runs startup reconciliation (reconcileSavedQuestions);
  // Card B must stay paused and never execute.
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(f.applications.getApplication(appB.id)?.state).toBe("needs_you");
  expect(f.applications.needsYou.details(askB.task.id)).not.toBeNull();
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(appA.id)?.state).not.toBe("running"),
  );
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.applications.getApplication(appB.id)?.state).toBe("needs_you");
});

it("readPriorSiteSendOutcomes loads send_keys once via listSubmissionIdempotencyRecords and matches Fit on missing/wrong-key fallbacks", async () => {
  const origin = "https://jobs.ashby.test";
  const makeOutcome = (
    overrides: Partial<SubmissionOutcomeRecord> & {
      id: string;
      idempotencyKey: string;
      preflightId: string;
      jobId: string;
      outcome: SubmissionOutcomeRecord["outcome"];
    },
  ): SubmissionOutcomeRecord => ({
    authorityEnvelopeId: `application_${overrides.jobId}`,
    authorityRevision: 1,
    runId: `application_run_${overrides.jobId}`,
    resultId: `application_${overrides.jobId}_attempt_1`,
    applicationRecordId: `application_${overrides.jobId}`,
    attemptedAt: "2026-12-01T10:00:00.000Z",
    verifiedAt: null,
    evidence: [
      {
        id: `ev_${overrides.id}`,
        kind: "employer_site_state",
        observedAt: overrides.verifiedAt ?? "2026-12-01T10:00:00.000Z",
        destination: { origin, safePath: `/co/job-${overrides.jobId}/apply` },
        artifactRefId: null,
        summary: `summary for ${overrides.id}`,
      },
    ],
    retry: {
      eligible: overrides.outcome === "not_submitted",
      blockReason:
        overrides.outcome === "submitted"
          ? "submission_confirmed"
          : overrides.outcome === "outcome_uncertain"
            ? "outcome_uncertain"
            : null,
    },
    browserAction: {
      reason: "model_observed_outcome",
      detail: `detail for ${overrides.id}`,
      actionAttempted: true,
      actionIssued: true,
      actionCompleted: true,
    },
    ...overrides,
  });

  // Two distinct historical keys:
  // - key_a has a wrong-key pointer (pointing to key_b's outcome!) so key_a must
  //   fall back by latest timestamp (picking out_a_newer over out_z_older).
  // - key_b has a valid pointer to out_b_rev (not_submitted), superseding out_b_sub.
  const outcomes: SubmissionOutcomeRecord[] = [
    makeOutcome({
      id: "out_a_newer",
      idempotencyKey: "key_a",
      preflightId: "pf_a",
      jobId: "101",
      outcome: "submitted",
      verifiedAt: "2026-12-01T10:05:00.000Z",
    }),
    makeOutcome({
      id: "out_z_older",
      idempotencyKey: "key_a",
      preflightId: "pf_a",
      jobId: "101",
      outcome: "not_submitted",
      verifiedAt: "2026-12-01T10:01:00.000Z",
    }),
    makeOutcome({
      id: "out_b_sub",
      idempotencyKey: "key_b",
      preflightId: "pf_b",
      jobId: "102",
      outcome: "submitted",
      verifiedAt: "2026-12-01T10:00:00.000Z",
    }),
    makeOutcome({
      id: "out_b_rev",
      idempotencyKey: "key_b",
      preflightId: "pf_b",
      jobId: "102",
      outcome: "not_submitted",
      verifiedAt: "2026-12-01T10:02:00.000Z",
    }),
  ];

  const listKeys = vi.fn().mockResolvedValue([
    {
      id: "sk_a",
      idempotencyKey: "key_a",
      preflightId: "pf_a",
      authorityEnvelopeId: "application_101",
      authorityRevision: 1,
      runId: "application_run_101",
      jobId: "101",
      resultId: "application_101_attempt_1",
      applicationRecordId: "application_101",
      status: "resolved",
      revision: 4,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:02:00.000Z",
      armedAt: "2026-12-01T10:00:00.000Z",
      outcomeId: "out_b_rev",
      outcome: "not_submitted",
      revokedAt: null,
    },
    {
      id: "sk_b",
      idempotencyKey: "key_b",
      preflightId: "pf_b",
      authorityEnvelopeId: "application_102",
      authorityRevision: 1,
      runId: "application_run_102",
      jobId: "102",
      resultId: "application_102_attempt_1",
      applicationRecordId: "application_102",
      status: "resolved",
      revision: 4,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:02:00.000Z",
      armedAt: "2026-12-01T10:00:00.000Z",
      outcomeId: "out_b_rev",
      outcome: "not_submitted",
      revokedAt: null,
    },
  ]);
  const getKey = vi.fn();

  const prior = await readPriorSiteSendOutcomes(
    {
      listSubmissionOutcomeRecords: vi.fn().mockResolvedValue(outcomes),
      getSubmissionPreflightRecord: vi.fn().mockResolvedValue(null),
      listSubmissionIdempotencyRecords: listKeys,
      getSubmissionIdempotencyRecord: getKey,
    },
    origin,
  );

  expect(listKeys).toHaveBeenCalledTimes(1);
  expect(getKey).not.toHaveBeenCalled();
  expect(
    prior.map((item) => ({
      outcome: item.outcome,
      evidence: item.evidence[0],
    })),
  ).toEqual([
    { outcome: "submitted", evidence: "summary for out_a_newer" },
    { outcome: "not_submitted", evidence: "summary for out_b_rev" },
  ]);
});

it.each(["sent", "not sent", "retry"] as const)(
  "a late receipt-check decision cannot overwrite a separate %s action",
  async (action) => {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    preparation.notReadyToSend = true;
    const pageUrl = "https://replica.test/apply";
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const row = f.applications.forJobs(f.ids)[0]!;
    const decision = {
      sendCallId: "interrupted_send",
      outcome: "uncertain" as const,
      evidence: "The site has no receipt yet.",
      pageUrl,
    };
    const prior = await preparation.recordSendOutcome!(decision);
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
    );
    const checking = f.service.checkUncertainSend(row.id);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    const record = preparation.recordSendOutcome!;
    const update = { ...decision, sendCallId: prior.sendCallId! };
    expect((await record(update)).recorded).toBe(true);
    expect((await record({ ...update, evidence: "Still processing." })).recorded).toBe(true);
    const receipt = f.applications.getSubmissionReceipt(row.id)!;
    // The desktop can settle the key directly while the browser is still
    // returning from the previous tool call. No service abort is guaranteed.
    const settled = await settleAllUnsettledApplicationSends({
      repository: guards,
      jobId: String(row.jobId),
      applicationRecordId: receipt.applicationRecordId,
      resolution: action === "sent" ? "submitted" : "not_submitted",
      evidenceKind: "operator_confirmation",
      summary: "The person checked the site.",
      destination: receipt.evidence[0]!.destination,
    });
    expect(settled.settledCount).toBe(1);
    const history = f.applications.getSendHistory(row.id);
    if (action === "retry") {
      f.applications.applyJobs({ selection: { ids: f.ids } });
      // The same site can be held until the earlier browser flow returns.
      expect(f.applications.getApplication(row.id)?.state).toBe("queued");
    }
    const current = f.applications.getApplication(row.id)!;
    const currentReceipt = f.applications.getSubmissionReceipt(row.id);
    const late = await record(update);
    f.releases.shift()!();
    const result = await checking;
    expect(late.recorded).toBe(false);
    expect(result).toMatchObject({
      checked: false, state: current.state, summary: null,
    });
    if (action === "retry") {
      await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
      expect(f.applications.getApplication(row.id)?.attempt).toBe(2);
      expect(f.applications.getSendHistory(row.id)).toEqual(history);
      return;
    }
    expect(f.applications.getApplication(row.id)?.state).toBe(current.state);
    expect(f.applications.getSubmissionReceipt(row.id)).toEqual(currentReceipt);
    expect(f.applications.getSendHistory(row.id)).toEqual(history);
    expect(f.authorizeSending).not.toHaveBeenCalled();
  },
);

it("Apply again carries the person's delivery report and can correct the original send without a new press", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  const pageUrl = "https://replica.test/apply";
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const row = f.applications.forJobs(f.ids)[0]!;
  const prior = await preparation.recordSendOutcome!({
    sendCallId: "interrupted_send",
    outcome: "uncertain",
    evidence: "The page disconnected before confirmation.",
    pageUrl,
  });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
  );
  expect(await f.service.resolveUncertainByPerson(row.id, false)).toBe(true);
  const denial = f.applications.getSubmissionReceipt(row.id)!;
  expect(denial.outcome).toBe("not_submitted");
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.reportedNonDeliveries).toEqual([
    {
      sendCallId: prior.sendCallId,
      attemptedAt: denial.attemptedAt,
      reportedAt: denial.evidence[0]!.observedAt,
      actionIssued: false,
      destination: denial.evidence[0]!.destination,
    },
  ]);
  expect(f.execute.mock.calls.at(-1)![1].instructions?.join(" ")).not.toContain(
    "it never reached the employer",
  );
  preparation.saveProgress!({
    pageUrl,
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    investigations: [
      { channel: "auxiliary_tab", result: "visited" },
      { channel: "employer_site", result: "receipt_observed" },
    ],
  });
  const corrected = await preparation.recordSendOutcome!({
    sendCallId: prior.sendCallId!,
    outcome: "confirmed",
    evidence: "The employer now shows this application in My applications.",
    pageUrl,
  });
  expect(corrected.recorded).toBe(true);
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("submitted"),
  );
  expect(f.applications.getSendHistory(row.id).map((send) => send.outcome))
    .toEqual(["outcome_uncertain", "not_submitted", "submitted"]);
  expect(f.applications.getSubmissionReceipt(row.id)?.evidence[0]?.receiptCheck)
    .toEqual({
      automatic: false,
      investigations: [{ channel: "employer_site", result: "receipt_observed" }],
    });
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("checkUncertainSend and resolveUncertainByPerson settle TWO uncertain keys on one application (including legacy needs_you/stopped rows) to zero unsettled keys without pressing Send", async () => {
  const f = await setup(4);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const pageUrl = "https://replica.test/apply";
  await f.service.start();

  const seedTwoUncertainKeys = async (
    jobId: number,
    prefix: string,
    expectedExecutions: number,
  ) => {
    f.applications.applyJobs({ selection: { ids: [jobId] } });
    await vi.waitFor(() =>
      expect(f.execute).toHaveBeenCalledTimes(expectedExecutions),
    );
    const row = f.applications.forJobs([jobId])[0]!;
    const first = await preparation.recordSendOutcome!({
      sendCallId: `${prefix}_key_1`,
      outcome: "uncertain",
      evidence: "Uncertain send #1",
      pageUrl,
    });
    const second = await preparation.recordSendOutcome!({
      sendCallId: `${prefix}_key_2`,
      outcome: "uncertain",
      evidence: "Uncertain send #2",
      pageUrl,
    });
    expect(first.recorded).toBe(true);
    expect(second.recorded).toBe(true);
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
    );
    return {
      row,
      k1: first.sendCallId!,
      k2: second.sendCallId!,
    };
  };

  const app1 = await seedTwoUncertainKeys(f.ids[0]!, "app1", 1);
  const app2 = await seedTwoUncertainKeys(f.ids[1]!, "app2", 2);
  const app3 = await seedTwoUncertainKeys(f.ids[2]!, "app3", 3);
  const app4 = await seedTwoUncertainKeys(f.ids[3]!, "app4", 4);

  // Simulate legacy hidden-uncertain rows for app2 (blocked), app3 (needs_you), app4 (stopped).
  f.jobs
    .sql(
      "UPDATE applications SET state='needs_you', disposition='blocked' WHERE id=?",
    )
    .run(app2.row.id);
  f.jobs
    .sql(
      "UPDATE applications SET state='needs_you', disposition=NULL WHERE id=?",
    )
    .run(app3.row.id);
  f.jobs
    .sql("UPDATE applications SET state='stopped', disposition=NULL WHERE id=?")
    .run(app4.row.id);

  const initialExecutions = f.execute.mock.calls.length;

  // 1) checkUncertainSend on app1 with TWO uncertain keys -> model settles one to failed, BOTH keys become not_submitted.
  const check1Promise = f.service.checkUncertainSend(app1.row.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledTimes(initialExecutions + 1),
  );
  const refusedSend = await preparation.submitApplication!({
    callId: "never-press-send",
    actionRef: "submit",
    actionLabel: "Submit",
  });
  expect(refusedSend.outcome).toBeNull();
  await preparation.recordSendOutcome!({
    sendCallId: app1.k2,
    outcome: "failed",
    evidence: "Employer applied list and Gmail confirm no submission.",
    pageUrl,
  });
  f.releases.shift()!();
  const check1 = await check1Promise;
  expect(check1).toMatchObject({
    checked: true,
    state: "failed",
    outcome: "not_submitted",
  });
  const app1Effective = await currentSendOutcomes(
    guards,
    await guards.listSubmissionOutcomeRecords({
      jobId: String(app1.row.jobId),
    }),
  );
  expect(
    app1Effective.filter((o) => o.outcome === "outcome_uncertain"),
  ).toHaveLength(0);
  expect(app1Effective.map((o) => o.outcome)).toEqual([
    "not_submitted",
    "not_submitted",
  ]);
  expect(app1.k1).not.toBe(app1.k2);

  // 2) checkUncertainSend on legacy blocked row (app2) with TWO uncertain keys -> confirmed settles 1 submitted + 1 not_submitted (zero duplicates!).
  const check2Promise = f.service.checkUncertainSend(app2.row.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledTimes(initialExecutions + 2),
  );
  await preparation.recordSendOutcome!({
    sendCallId: app2.k2,
    outcome: "confirmed",
    evidence: "Confirmation email in Gmail matches this exact role.",
    pageUrl,
  });
  // The tool committed, but the verification run hasn't returned yet.
  expect(f.applications.getApplication(app2.row.id)).toMatchObject({
    state: "submitted",
    error: null,
  });
  expect(f.jobs.getJob(app2.row.jobId)?.stage).toBe("applied");
  f.releases.shift()!();
  const check2 = await check2Promise;
  expect(check2).toMatchObject({
    checked: true,
    state: "submitted",
    outcome: "submitted",
  });
  expect(f.jobs.getJob(app2.row.jobId)?.stage).toBe("applied");
  const app2Effective = await currentSendOutcomes(
    guards,
    await guards.listSubmissionOutcomeRecords({
      jobId: String(app2.row.jobId),
    }),
  );
  expect(
    app2Effective.filter((o) => o.outcome === "outcome_uncertain"),
  ).toHaveLength(0);
  expect(app2Effective.filter((o) => o.outcome === "submitted")).toHaveLength(
    1,
  );
  expect(
    app2Effective.filter((o) => o.outcome === "not_submitted"),
  ).toHaveLength(1);
  expect(app2.k1).not.toBe(app2.k2);

  // 3) resolveUncertainByPerson(false) on legacy needs_you row (app3) settles ALL unsettled keys to not_submitted.
  expect(await f.service.resolveUncertainByPerson(app3.row.id, false)).toBe(
    true,
  );
  expect(f.applications.getApplication(app3.row.id)?.state).toBe("stopped");
  const app3Effective = await currentSendOutcomes(
    guards,
    await guards.listSubmissionOutcomeRecords({
      jobId: String(app3.row.jobId),
    }),
  );
  expect(
    app3Effective.filter((o) => o.outcome === "outcome_uncertain"),
  ).toHaveLength(0);
  expect(app3Effective.map((o) => o.outcome)).toEqual([
    "not_submitted",
    "not_submitted",
  ]);

  // 4) resolveUncertainByPerson(true) on legacy stopped row (app4) settles 1 submitted + 1 not_submitted (zero duplicates!).
  expect(await f.service.resolveUncertainByPerson(app4.row.id, true)).toBe(
    true,
  );
  expect(f.applications.getApplication(app4.row.id)?.state).toBe("submitted");
  const app4Effective = await currentSendOutcomes(
    guards,
    await guards.listSubmissionOutcomeRecords({
      jobId: String(app4.row.jobId),
    }),
  );
  expect(
    app4Effective.filter((o) => o.outcome === "outcome_uncertain"),
  ).toHaveLength(0);
  expect(app4Effective.filter((o) => o.outcome === "submitted")).toHaveLength(
    1,
  );
  expect(
    app4Effective.filter((o) => o.outcome === "not_submitted"),
  ).toHaveLength(1);
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("commits state='uncertain' when outcome_uncertain precedes an own_browser pause (even after a later failed send), while not_submitted + own_browser commits blocked", async () => {
  const f = await setup(2);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const pageUrl = "https://replica.test/jobs/0/apply";
  preparation.finalUrl = pageUrl;
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: "Turnstile verification blocked Nestor's browser.",
    detail: "Open this application in your own browser to finish.",
    nextActionLabel: "Open in my browser",
  };
  await f.service.start();

  // App 1: send #1 uncertain, send #2 failed, then own_browser pause -> MUST commit state='uncertain'.
  f.applications.applyJobs({ selection: { ids: [f.ids[0]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const rowUncertain = f.applications.forJobs([f.ids[0]!])[0]!;
  await preparation.recordSendOutcome!({
    sendCallId: "send-1-uncertain",
    outcome: "uncertain",
    evidence: "First send did not return a clear receipt.",
    pageUrl,
  });
  await preparation.recordSendOutcome!({
    sendCallId: "send-2-failed",
    outcome: "failed",
    evidence: "Second send was blocked by Turnstile verification.",
    pageUrl,
  });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(rowUncertain.id)?.state).toBe(
      "uncertain",
    ),
  );
  expect(f.applications.getSubmissionReceipt(rowUncertain.id)?.outcome).toBe(
    "outcome_uncertain",
  );

  // App 2: send #1 settled to failed (not_submitted), then own_browser pause -> commits blocked.
  f.applications.applyJobs({ selection: { ids: [f.ids[1]!] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const rowBlocked = f.applications.forJobs([f.ids[1]!])[0]!;
  await preparation.recordSendOutcome!({
    sendCallId: "send-1-failed",
    outcome: "failed",
    evidence: "Turnstile verification explicitly refused submission.",
    pageUrl,
  });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(rowBlocked.id)?.state).toBe("blocked"),
  );
});

it("supplements missing canonical Profile Full name and Email on own_browser handoff reviewCard when OAuth pre-filled them without editable inputs", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  preparation.answers = [
    {
      question: "Current location",
      answer: "Berlin, Germany",
      source: "your profile",
      written: false,
      groundedIn: ["profile.currentLocation"],
    },
    {
      question: "Salary expectations",
      answer: "80000 EUR",
      source: "your saved answers",
      written: false,
      groundedIn: ["saved.salary"],
    },
  ];
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: "Turnstile blocked automated submit.",
    detail: "Finish in your own browser.",
    nextActionLabel: "Open in my browser",
  };
  preparation.finalUrl = "https://replica.test/jobs/0/apply";
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );
  const reviewCard = f.applications.getWork(row.id)?.reviewCard;
  expect(reviewCard?.answers).toEqual([
    expect.objectContaining({
      question: "Full name",
      answer: "Alex Vanguard",
      source: "your profile",
      written: false,
      groundedIn: ["Profile full name"],
    }),
    expect.objectContaining({
      question: "Email",
      answer: "alex@example.com",
      source: "your profile",
      written: false,
      groundedIn: ["Profile email"],
    }),
    expect.objectContaining({
      question: "Current location",
      answer: "Berlin, Germany",
    }),
    expect.objectContaining({
      question: "Salary expectations",
      answer: "80000 EUR",
    }),
  ]);
});

it("persists verified upload receipts across interrupted and stopped attempts (keptPage: false) and preserves review_json.attachments on Attempt 3 submit", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.earlierFiles.length = 0;
  preparation.priorUploadReceipts.length = 0;
  preparation.answers = [];
  preparation.attachedField = null;
  preparation.notReadyToSend = true;
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);

  // Use autonomous_submit so Attempt 3 executes the submitApplication snapshot path.
  f.seed.settings.applicationAutomationMode = "autonomous_submit";

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));

  const appRow1 = f.applications.listApplications().rows[0]!;
  const originalArtifact = f.execute.mock.calls[0]![1].resumeArtifact;
  const jobScoreUrl = "https://replica.test/careers/acme/jobs/319/apply";

  // Attempt 1 uploads the tailored PDF, saves progress, then is interrupted before saveWork.
  preparation.saveProgress!({
    pageUrl: jobScoreUrl,
    step: { label: "Application", index: 1, total: 1 },
    filledFields: [],
    uploadedFiles: [
      {
        field: "Resume",
        fileName: originalArtifact.fileName,
        documentId: `document_resume_${originalArtifact.id}`,
      },
    ],
  });
  f.service.stop();
  f.releases.shift()!();

  // Attempt 2 starts (setResumeArtifact wipes application_details) and is stopped without uploading.
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  preparation.saveProgress!({
    pageUrl: jobScoreUrl,
    step: { label: "Application", index: 1, total: 1 },
    filledFields: [],
    uploadedFiles: [],
  });
  f.service.stop();
  f.releases.shift()!();

  // Attempt 3 starts with keptPage: false: earlierAttachments is [] while
  // priorUploadReceipts still carries Attempt 1's verified upload receipt!
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await f.service.start();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const appRow3 = f.applications.getApplication(appRow1.id)!;
  expect(appRow3.attempt).toBe(3);
  expect(preparation.earlierFiles.at(-1)).toEqual([]);
  expect(preparation.priorUploadReceipts.at(-1)).toEqual([
    expect.objectContaining({
      origin: "https://replica.test",
      field: "Resume",
      fileName: originalArtifact.fileName,
      documentId: `document_resume_${originalArtifact.id}`,
      savedSha256: originalArtifact.sha256,
      retained: true,
    }),
  ]);
  // Model-facing earlierAttemptProgress omits internal uploadReceipts.
  expect(
    preparation.previousProgress?.some(
      (entry) => "uploadReceipts" in (entry as Record<string, unknown>),
    ),
  ).toBe(false);

  // Attempt 3 submits on the same origin with 0 text answers and the retained
  // prior attachment observed on the form -> review_json.attachments preserves it!
  const observation = {
    identity: { id: "form-319", revision: 1, digest: "a".repeat(64) },
    page: {
      origin: "https://replica.test",
      safePath: "/careers/acme/jobs/319/apply",
    },
    complete: true,
    controls: [
      {
        identity: { ref: "submit", signature: "c".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Submit Application",
        formIndex: -1,
        action: {
          origin: "https://replica.test",
          safePath: "/careers/acme/jobs/319/apply",
        },
      },
    ],
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: vi.fn<
      NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
    >(async (_source, input) => {
      const control = observation.controls[0]!;
      expect(await input.veto({ observation, control })).toBe(true);
      return {
        outcome: "outcome_uncertain" as const,
        reason: "action_issued" as const,
        observation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [],
        },
      };
    }),
  });

  const submitted = await preparation.submitApplication!(
    {
      actionRef: "submit",
      actionLabel: "Submit Application",
      callId: "send-319",
    },
    {
      observation: {
        pageUrl: jobScoreUrl,
        headings: [],
        step: { label: "Application", index: 1, total: 1 },
        answeredFields: [],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: {
        reviewFilled: [],
        reviewObservedFieldKeys: [],
        reviewAttachments: [
          {
            fieldKey: `${jobScoreUrl}|1|prior-upload:resume`,
            fileName: originalArtifact.fileName,
            label: "Your CV",
            controlLabel: "Resume",
            documentId: `document_resume_${originalArtifact.id}`,
            ...(originalArtifact.sha256
              ? { savedSha256: originalArtifact.sha256 }
              : {}),
            retained: true,
            at: new Date().toISOString(),
          },
        ],
      },
    },
  );
  expect(submitted.outcome).toBe("outcome_uncertain");
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: submitted.sendCallId!,
      outcome: "confirmed",
      evidence: "JobScore confirmed receipt.",
      pageUrl: jobScoreUrl,
    }),
  ).toMatchObject({ recorded: true });

  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "submitted",
      submittedAt: new Date().toISOString(),
      outcome: "submitted",
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow1.id)?.state).toBe("submitted"),
  );
  const savedReview = f.applications.getWork(appRow1.id)?.reviewCard;
  expect(savedReview?.attachments).toEqual([
    expect.objectContaining({
      fileName: originalArtifact.fileName,
      documentId: `document_resume_${originalArtifact.id}`,
      savedSha256: originalArtifact.sha256,
      retained: true,
    }),
  ]);
});

it("does not carry a removed attachment forward on the saved review card across a keptPage continuation or resurrect it in Attempt 3", async () => {
  const f = await setup(1);
  preparation.earlierFiles.length = 0;
  preparation.priorUploadReceipts.length = 0;
  preparation.answers = [];
  preparation.attachedField = "Resume";
  preparation.notReadyToSend = true;
  f.browser.transferApplicationPageBinding.mockResolvedValue(true);

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));

  const appRow1 = f.applications.listApplications().rows[0]!;
  const jobUrl = f.execute.mock.calls[0]![1].job.canonicalUrl;
  const jobOrigin = new URL(jobUrl).origin;
  const originalArtifact = f.execute.mock.calls[0]![1].resumeArtifact;

  // Attempt 1 attaches resume.pdf and finishes ready with it on the saved review card.
  preparation.saveProgress!({
    pageUrl: jobUrl,
    step: { label: "Application", index: 1, total: 1 },
    filledFields: [],
    uploadedFiles: [
      {
        field: "Resume",
        fileName: "resume.pdf",
        documentId: `document_resume_${originalArtifact.id}`,
      },
    ],
  });
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow1.id)?.state).toBe("ready"),
  );
  expect(f.applications.getWork(appRow1.id)?.reviewCard?.attachments).toEqual([
    expect.objectContaining({ fileName: "resume.pdf" }),
  ]);

  // Attempt 2 continues on the kept page, removes resume.pdf, and finishes ready with no attachments.
  preparation.attachedField = null;
  expect(f.service.retryPreparation(appRow1.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.earlierFiles.at(-1)).toEqual([
    expect.objectContaining({ fileName: "resume.pdf" }),
  ]);
  preparation.saveProgress!({
    pageUrl: jobUrl,
    step: { label: "Application", index: 1, total: 1 },
    filledFields: [],
    uploadedFiles: [],
    invalidatedUploadReceipts: [
      {
        origin: jobOrigin,
        pageUrl: jobUrl,
        field: "Resume",
        fileName: "resume.pdf",
        reason: "removed",
      },
    ],
  });
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow1.id)?.state).toBe("ready"),
  );
  // Attempt 2's saved review card must NOT carry the removed attachment forward from retainedReview.
  expect(f.applications.getWork(appRow1.id)?.reviewCard?.attachments).toEqual(
    [],
  );

  // Attempt 3 must NOT resurrect resume.pdf as a verified prior upload receipt.
  f.browser.transferApplicationPageBinding.mockResolvedValue(false);
  expect(f.service.retryPreparation(appRow1.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  expect(preparation.priorUploadReceipts.at(-1)).toEqual([]);
  f.service.stop();
  f.releases.shift()!();
});

it("settles a running Send-for-me row with an HTTP 502 outcome_uncertain send into uncertain on restart without auto-requeueing or replaying submitApplication", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const control = {
    identity: { ref: "submit", signature: "e".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit Application",
    formIndex: 0,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "f".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    expect(await input.veto({ observation, control })).toBe(true);
    return {
      outcome: "outcome_uncertain",
      reason: "action_issued",
      detail: "POST /jobs/0/apply returned HTTP 502 Bad Gateway.",
      observation,
      control,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [
          {
            method: "POST",
            host: "replica.test",
            path: "/jobs/0/apply",
            status: 502,
            failure: null,
            finalSubmit: true,
          },
        ],
      },
    };
  });
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const rowBeforeCrash = f.applications.listApplications().rows[0]!;
  expect(rowBeforeCrash).toMatchObject({ state: "running", attempt: 1 });

  // POST #1 returns HTTP 502 -> ledger records outcome_uncertain while row is still running.
  const sent = await preparation.submitApplication!({
    callId: "fogbank-post-1",
    actionRef: "submit",
    actionLabel: "Submit Application",
  });
  expect(sent.outcome).toBe("outcome_uncertain");
  expect(f.applications.getApplication(rowBeforeCrash.id)?.state).toBe(
    "running",
  );
  const [ledgerOutcome] = await guards.listSubmissionOutcomeRecords();
  expect(ledgerOutcome).toMatchObject({
    outcome: "outcome_uncertain",
    resultId: `application_${rowBeforeCrash.id}_attempt_1`,
  });

  // Simulate Electron restart before the agent finishes settling the running row.
  f.service.stop();
  f.jobs.close();

  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const authorityRepository = createSendGuards(jobs);
  const restarted = createApplicationService({
    ...f.deps,
    jobs,
    applications,
    authorityRepository,
  });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });

  await restarted.start();

  // Row lands truthfully in uncertain at attempt 1 — NEVER re-queued into normal attempt 2.
  expect(applications.getApplication(rowBeforeCrash.id)).toMatchObject({
    state: "uncertain",
    attempt: 1,
  });
  expect(applications.getSubmissionReceipt(rowBeforeCrash.id)).toMatchObject({
    id: ledgerOutcome!.id,
    idempotencyKey: ledgerOutcome!.idempotencyKey,
    outcome: "outcome_uncertain",
  });
  expect(applications.claimNext()).toBeNull();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(action).toHaveBeenCalledOnce();

  // Explicit Check uncertain send runs receiptOnly: true and refuses any submit_application call.
  const checkPromise = restarted.checkUncertainSend(rowBeforeCrash.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]?.[1]).toMatchObject({
    mode: "prepare_only",
    submitAuthorized: false,
  });
  const refused = await preparation.submitApplication!({
    callId: "fogbank-duplicate-post-2",
    actionRef: "submit",
    actionLabel: "Submit Application",
  });
  expect(refused.outcome).toBeNull();
  expect(action).toHaveBeenCalledOnce();
  f.releases.at(-1)!();
  await checkPromise;
  expect(applications.getApplication(rowBeforeCrash.id)?.state).toBe(
    "uncertain",
  );
});

it("settles a running row with an armed-before-outcome crash via recoverArmedSubmissionAttempts into uncertain without auto-requeueing", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const control = {
    identity: { ref: "submit", signature: "1".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: 0,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "2".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  let releaseArmed!: () => void;
  const armedReady = new Promise<void>((resolve) => {
    releaseArmed = resolve;
  });
  const action = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    expect(await input.veto({ observation, control })).toBe(true);
    releaseArmed();
    // Simulate process exit after arming the send key but before writing any outcome.
    return await new Promise(() => {});
  });
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: action,
  });

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const rowBeforeCrash = f.applications.listApplications().rows[0]!;

  void preparation.submitApplication!({
    callId: "armed-crash-send",
    actionRef: "submit",
    actionLabel: "Submit",
  });
  await armedReady;
  expect(await guards.listSubmissionIdempotencyRecords()).toMatchObject([
    { status: "armed" },
  ]);
  expect(await guards.listSubmissionOutcomeRecords()).toEqual([]);

  f.service.stop();
  f.jobs.close();

  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const authorityRepository = createSendGuards(jobs);
  const restarted = createApplicationService({
    ...f.deps,
    jobs,
    applications,
    authorityRepository,
  });
  cleanups.unshift(() => {
    restarted.stop();
    jobs.close();
  });

  await restarted.start();

  expect(applications.getApplication(rowBeforeCrash.id)).toMatchObject({
    state: "uncertain",
    attempt: 1,
    receiptCheckPending: true,
  });
  const recoveredReceipt = applications.getSubmissionReceipt(rowBeforeCrash.id);
  expect(recoveredReceipt?.outcome).toBe("outcome_uncertain");
  expect(recoveredReceipt?.id).toMatch(/^recovery_outcome_/u);
  // Automatic verification-only receipt check starts on restart without replaying Send.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]![1].submitAuthorized).toBe(false);
  expect(f.execute.mock.calls[1]![1].instructions).toContain(
    UNCERTAIN_SEND_CHECK_INSTRUCTION,
  );
  expect(action).toHaveBeenCalledOnce();
  f.releases.at(-1)!();
  await vi.waitFor(() =>
    expect(applications.hasPendingReceiptCheck()).toBe(false),
  );
  expect(action).toHaveBeenCalledOnce();
});

it.each(["running", "queued"] as const)(
  "settles a %s row whose active outcome_uncertain send came from a prior attempt, while still resuming resolved not_submitted rows and auto-healing submitted",
  async (state) => {
    const f = await setup(3, undefined, { onDisk: true });
    const [priorUncertainJob, resolvedNotSentJob, submittedWinsJob] = f.ids as [
      number,
      number,
      number,
    ];
    f.applications.applyJobs({
      selection: {
        ids: [priorUncertainJob, resolvedNotSentJob, submittedWinsJob],
      },
    });
    // Advance all three rows to attempt 2 in the target state.
    const rowPriorUncertain1 = f.applications.claimNext()!;
    const rowResolved1 = f.applications.claimNext()!;
    const rowSubmittedWins1 = f.applications.claimNext()!;
    f.applications.recoverPreparation();
    const rowPriorUncertain = f.applications.claimNext()!;
    const rowResolved = f.applications.claimNext()!;
    const rowSubmittedWins = f.applications.claimNext()!;
    expect(rowPriorUncertain.attempt).toBe(2);
    expect(rowResolved.attempt).toBe(2);
    expect(rowSubmittedWins.attempt).toBe(2);
    if (state === "queued") {
      f.applications.continuePreparation(
        rowPriorUncertain.id,
        rowPriorUncertain.attempt,
      );
      f.applications.continuePreparation(rowResolved.id, rowResolved.attempt);
      f.applications.continuePreparation(
        rowSubmittedWins.id,
        rowSubmittedWins.attempt,
      );
    }

    const at1 = "2026-12-06T10:00:00.000Z";
    const at2 = "2026-12-06T10:05:00.000Z";
    // 1) Prior attempt 1 has an active unsettled outcome_uncertain.
    const priorUncertain = SubmissionOutcomeRecordSchema.parse({
      id: "prior-uncertain",
      preflightId: "pre-prior-uncertain",
      idempotencyKey: "key-prior-uncertain",
      authorityEnvelopeId: "env-1",
      authorityRevision: 1,
      ...applicationIdentity(rowPriorUncertain1.id, 1),
      jobId: String(priorUncertainJob),
      outcome: "outcome_uncertain",
      attemptedAt: at1,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    // 2) Attempt 1 had outcome_uncertain, later resolved to not_submitted in send_keys.
    const resolvedOld = SubmissionOutcomeRecordSchema.parse({
      id: "resolved-old",
      preflightId: "pre-resolved",
      idempotencyKey: "key-resolved",
      authorityEnvelopeId: "env-2",
      authorityRevision: 1,
      ...applicationIdentity(rowResolved1.id, 1),
      jobId: String(resolvedNotSentJob),
      outcome: "outcome_uncertain",
      attemptedAt: at1,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    const resolvedNew = SubmissionOutcomeRecordSchema.parse({
      ...resolvedOld,
      id: "resolved-new",
      outcome: "not_submitted",
      verifiedAt: at2,
      retry: { eligible: false, blockReason: "policy_decision" },
    });
    // 3) Attempt 1 had outcome_uncertain, attempt 2 had submitted -> submitted must win.
    const dualUncertain = SubmissionOutcomeRecordSchema.parse({
      id: "dual-uncertain",
      preflightId: "pre-dual-1",
      idempotencyKey: "key-dual-1",
      authorityEnvelopeId: "env-3",
      authorityRevision: 1,
      ...applicationIdentity(rowSubmittedWins1.id, 1),
      jobId: String(submittedWinsJob),
      outcome: "outcome_uncertain",
      attemptedAt: at1,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    const dualSubmitted = SubmissionOutcomeRecordSchema.parse({
      id: "dual-submitted",
      preflightId: "pre-dual-2",
      idempotencyKey: "key-dual-2",
      authorityEnvelopeId: "env-3",
      authorityRevision: 1,
      ...applicationIdentity(rowSubmittedWins1.id, 2),
      jobId: String(submittedWinsJob),
      outcome: "submitted",
      attemptedAt: at2,
      verifiedAt: at2,
      evidence: [
        {
          id: "ev-dual-submitted",
          kind: "employer_site_state",
          observedAt: at2,
          destination: { origin: "https://replica.test", safePath: "/thanks" },
          artifactRefId: null,
          summary: "Application received.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });

    const pointers: Record<string, { outcomeId: string; outcome: string }> = {
      "key-prior-uncertain": {
        outcomeId: priorUncertain.id,
        outcome: "outcome_uncertain",
      },
      "key-resolved": {
        outcomeId: resolvedNew.id,
        outcome: "not_submitted",
      },
      "key-dual-1": {
        outcomeId: dualUncertain.id,
        outcome: "outcome_uncertain",
      },
      "key-dual-2": {
        outcomeId: dualSubmitted.id,
        outcome: "submitted",
      },
    };
    Object.assign(f.deps.authorityRepository, {
      listSubmissionOutcomeRecords: ({ jobId }: { jobId?: string } = {}) => {
        if (jobId === String(priorUncertainJob))
          return Promise.resolve([priorUncertain]);
        if (jobId === String(resolvedNotSentJob))
          return Promise.resolve([resolvedOld, resolvedNew]);
        if (jobId === String(submittedWinsJob))
          return Promise.resolve([dualUncertain, dualSubmitted]);
        return Promise.resolve([]);
      },
      getSubmissionIdempotencyRecord: (key: string) =>
        Promise.resolve(pointers[key] ?? null),
    });

    await f.service.start();

    // Only the resolved not_submitted row resumes automatically.
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    expect(f.execute.mock.calls[0]?.[1].job.id).toBe(
      String(resolvedNotSentJob),
    );
    expect(f.applications.getApplication(rowPriorUncertain.id)).toMatchObject({
      state: "uncertain",
      attempt: 2,
    });
    expect(
      f.applications.getSubmissionReceipt(rowPriorUncertain.id),
    ).toMatchObject({
      id: priorUncertain.id,
      resultId: priorUncertain.resultId,
      outcome: "outcome_uncertain",
    });
    expect(f.applications.getApplication(rowSubmittedWins.id)).toMatchObject({
      state: "submitted",
      attempt: 2,
    });
    expect(f.jobs.getJob(submittedWinsJob)?.stage).toBe("applied");

    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(rowResolved.id)?.state).toBe(
        "ready",
      ),
    );
  },
);

it("retains Step 1 contact answers and attachment in review_json when a resumed keptPage Step 2 submits", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  f.browser.transferApplicationPageBinding.mockResolvedValue(true);

  const step1Url = "https://replica.test/oneclick/company/pub-2";
  const step2Url = "https://replica.test/oneclick/company/pub-2/screening";

  // Attempt 1 fills Step 1 contact fields + resume and Step 2 partial screening, then pauses in needs_you.
  preparation.notReadyToSend = true;
  preparation.finalUrl = step2Url;
  preparation.attachedField = "Resume";
  preparation.attachmentFieldKey = `${step1Url}||field:file:0|Resume`;
  preparation.answers = [
    {
      fieldKey: `${step1Url}||field:text:0|First name`,
      question: "First name",
      answer: "Alex",
      source: "your profile",
      sourceId: "profile.firstName",
      written: false,
      groundedIn: [],
    },
    {
      fieldKey: `${step1Url}||field:text:1|Email`,
      question: "Email",
      answer: "alex@example.test",
      source: "your profile",
      sourceId: "profile.email",
      written: false,
      groundedIn: [],
    },
    {
      fieldKey: `${step2Url}||field:text:0|Availability`,
      question: "Availability",
      answer: "Immediate",
      source: "your saved answers",
      sourceId: "saved.1",
      written: false,
      groundedIn: [],
    },
  ];
  preparation.observedFieldKeys = [
    `${step1Url}||field:text:0|First name`,
    `${step1Url}||field:text:1|Email`,
    `${step2Url}||field:text:0|Availability`,
  ];

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const appRow = f.applications.listApplications().rows[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "q_contract",
          prompt: "Comfortable with B2B contract?",
          kind: "other",
          answerControlType: "text",
          isRequired: true,
          detectedAt: "2026-12-07T10:00:00.000Z",
          answerOptions: [],
          suggestedAnswers: [],
          submittedAnswer: null,
          status: "detected",
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow.id)?.state).toBe("needs_you"),
  );

  // Attempt 2 starts already on Step 2: updates Availability, fills B2B contract, and submits.
  const step2Filled = [
    {
      fieldKey: `${step2Url}||field:text:0|Availability`,
      ref: "c0",
      label: "Availability",
      control: "text" as const,
      questionKind: "other" as const,
      at: "2026-12-07T10:05:00.000Z",
      answer: {
        value: "2 weeks",
        kind: "other" as const,
        sourceId: "chosen.c0",
        sourceKind: "generated" as const,
        provenanceLabel: "chosen for this application",
        groundedIn: ["Updated on Step 2"],
      },
    },
    {
      fieldKey: `${step2Url}||field:text:1|Comfortable with B2B contract?`,
      ref: "c1",
      label: "Comfortable with B2B contract?",
      control: "text" as const,
      questionKind: "other" as const,
      at: "2026-12-07T10:05:01.000Z",
      answer: {
        value: "Yes",
        kind: "other" as const,
        sourceId: "needsYou.1",
        sourceKind: "answer_library" as const,
        provenanceLabel: "your answer",
        groundedIn: ["Needs you answer"],
      },
    },
  ];
  const step2ObservedKeys = [
    `${step2Url}||field:text:0|Availability`,
    `${step2Url}||field:text:1|Comfortable with B2B contract?`,
  ];
  preparation.attachedField = null;
  preparation.attachmentFieldKey = undefined;
  preparation.answers = [
    {
      fieldKey: `${step2Url}||field:text:0|Availability`,
      question: "Availability",
      answer: "2 weeks",
      source: "chosen for this application",
      sourceId: "chosen.c0",
      written: true,
      groundedIn: [],
    },
    {
      fieldKey: `${step2Url}||field:text:1|Comfortable with B2B contract?`,
      question: "Comfortable with B2B contract?",
      answer: "Yes",
      source: "your answer",
      sourceId: "needsYou.1",
      written: false,
      groundedIn: [],
    },
  ];
  preparation.observedFieldKeys = step2ObservedKeys;

  // Answer the Needs You question so Attempt 2 resumes on Step 2 with keptPage: true.
  const openTask = f.applications.needsYou.list().rows[0]!;
  expect(openTask).toBeDefined();
  f.applications.needsYou.answer({
    id: openTask.id,
    answer: "Yes",
    remember: false,
  });

  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));

  const submitObservation = {
    identity: { id: "form-step2", revision: 1, digest: "b".repeat(64) },
    page: {
      origin: "https://replica.test",
      safePath: "/oneclick/company/pub-2/screening",
    },
    complete: true,
    controls: [
      {
        identity: { ref: "submit", signature: "d".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Submit Application",
        formIndex: 0,
        action: {
          origin: "https://replica.test",
          safePath: "/oneclick/company/pub-2/screening",
        },
      },
    ],
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(submitObservation),
    executeExactlyOneFinalAction: vi.fn<
      NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
    >(async (_source, input) => {
      const control = submitObservation.controls[0]!;
      expect(
        await input.veto({ observation: submitObservation, control }),
      ).toBe(true);
      return {
        outcome: "outcome_uncertain" as const,
        reason: "action_issued" as const,
        observation: submitObservation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: submitObservation.page,
          pageAfter: submitObservation.page,
          urlChanged: false,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [
            {
              method: "POST",
              host: "replica.test",
              path: "/oneclick/company/pub-2/submit",
              status: 200,
              failure: null,
              finalSubmit: true,
            },
          ],
        },
      };
    }),
  });
  const submitted = await preparation.submitApplication!(
    {
      actionRef: "submit",
      actionLabel: "Submit Application",
      callId: "send-step2",
    },
    {
      observation: {
        pageUrl: step2Url,
        headings: ["Screening questions"],
        step: { label: null, index: null, total: null },
        answeredFields: ["Availability", "Comfortable with B2B contract?"],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: {
        reviewFilled: step2Filled,
        reviewAttachments: [],
        reviewObservedFieldKeys: step2ObservedKeys,
      },
    },
  );
  expect(submitted.outcome).toBe("outcome_uncertain");
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: submitted.sendCallId!,
      outcome: "confirmed",
      evidence: "Application submitted.",
      pageUrl: step2Url,
    }),
  ).toMatchObject({ recorded: true });

  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "submitted",
      submittedAt: "2026-12-07T10:05:10.000Z",
      outcome: "submitted",
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow.id)?.state).toBe("submitted"),
  );

  const persistedReview = f.applications.getWork(appRow.id)?.reviewCard;
  expect(
    persistedReview?.answers.map(({ question, answer }) => [question, answer]),
  ).toEqual([
    ["First name", "Alex"],
    ["Email", "alex@example.test"],
    ["Availability", "2 weeks"],
    ["Comfortable with B2B contract?", "Yes"],
  ]);
  expect(persistedReview?.attachments).toEqual([
    expect.objectContaining({
      field: "Resume",
      fileName: "resume.pdf",
      retained: true,
    }),
  ]);
});

it("records a pre-form Cloudflare Turnstile own_browser handoff as needs_you (blocked) with the blocked posting URL, never stopped", async () => {
  const f = await setup(1);
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  const blockedUrl = f.jobs.getJob(f.ids[0]!)!.url;
  preparation.notReadyToSend = true;
  preparation.answers = [];
  preparation.attachedField = null;
  preparation.finalUrl = blockedUrl;
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary:
      "Cloudflare Turnstile kept resetting on this posting. Open it in your own browser to continue.",
    detail:
      "Cloudflare Turnstile kept resetting on this posting. Open it in your own browser to continue.",
    nextActionLabel: "Open in my browser",
  };

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const appRow = f.applications.listApplications().rows[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      blocker: {
        code: "browser_blocked",
        summary: "Cloudflare Turnstile kept resetting.",
        detail:
          "Cloudflare Turnstile kept resetting on this posting. Open it in your own browser to continue.",
      },
    }),
  );

  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow.id)?.state).toBe("blocked"),
  );
  const rawRow = f.jobs
    .sql("SELECT state, disposition FROM applications WHERE id = ?")
    .get(appRow.id) as { state: string; disposition: string | null };
  expect(rawRow).toEqual({ state: "needs_you", disposition: "blocked" });
  const tasks = f.applications.needsYou.list().rows;
  expect(tasks).toContainEqual(
    expect.objectContaining({
      kind: "captcha",
      blockedUrl: new URL(blockedUrl).origin + new URL(blockedUrl).pathname,
    }),
  );
});

it("preserves query parameters on query-identified posting URLs during pre-form own_browser handoffs", async () => {
  const f = await setup(1);
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  const queryPostingUrl = "https://replica.test/posting?id=42";
  f.jobs
    .sql("UPDATE jobs SET url = ? WHERE id = ?")
    .run(queryPostingUrl, f.ids[0]!);
  preparation.notReadyToSend = true;
  preparation.answers = [];
  preparation.attachedField = null;
  preparation.finalUrl = `${queryPostingUrl}&__cf_chl_tk=opaque-token`;
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary:
      "Cloudflare Turnstile kept resetting before the posting loaded. Open it in your own browser to continue.",
    detail:
      "Cloudflare Turnstile kept resetting before the posting loaded. Open it in your own browser to continue.",
    nextActionLabel: "Open in my browser",
  };

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const appRow = f.applications.listApplications().rows[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      blocker: {
        code: "browser_blocked",
        summary: "Cloudflare Turnstile kept resetting.",
        detail:
          "Cloudflare Turnstile kept resetting before the posting loaded.",
      },
    }),
  );

  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow.id)?.state).toBe("blocked"),
  );
  const tasks = f.applications.needsYou.list().rows;
  expect(tasks).toContainEqual(
    expect.objectContaining({
      kind: "captcha",
      blockedUrl: queryPostingUrl,
    }),
  );
});

it("prefers the employer ATS auxiliary URL, origin, answers, and CV over the aggregator target on own_browser handoffs", async () => {
  const f = await setup(1);
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  f.deps.authorityRepository = createSendGuards(f.jobs);
  const aggregatorUrl = "https://board.replica.test/jobs/438-role";
  const atsUrlWithChallenge =
    "https://careers.employer.test/job?gh_jid=4965522101&__cf_chl_tk=opaque-cf";
  const expectedAtsUrl = "https://careers.employer.test/job?gh_jid=4965522101";
  f.jobs
    .sql("UPDATE jobs SET url = ? WHERE id = ?")
    .run(aggregatorUrl, f.ids[0]!);
  preparation.notReadyToSend = true;
  preparation.finalUrl = atsUrlWithChallenge;
  preparation.answers = [
    {
      fieldKey: "https://careers.employer.test/job||text|linkedin",
      question: "LinkedIn",
      answer: "https://linkedin.example/in/alex",
      source: "your profile",
      written: false,
      groundedIn: ["profile.linkedinUrl"],
    },
  ];
  preparation.attachedField = "Resume/CV";
  const instructions =
    "Cloudflare Turnstile blocked submission on the employer form. Open it in your own browser.";
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open in my browser",
  };
  const control = {
    identity: { ref: "submit", signature: "d".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit application",
    formIndex: -1,
    action: {
      origin: "https://careers.employer.test",
      safePath: "/job",
    },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "b".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: () =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        reason: "action_issued" as const,
        observation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 0,
          requestsAfterClick: [],
        },
      }),
  });

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const row = f.applications.listApplications().rows[0]!;
  // Simulate an isolated auxiliary-tab send snapshot anchored to the aggregator URL.
  const sent = await preparation.submitApplication!(
    {
      callId: "aux-ats-failed-send",
      actionRef: "submit",
      actionLabel: "Submit application",
    },
    {
      observation: {
        pageUrl: aggregatorUrl,
        headings: [],
        step: { label: null, index: null, total: null },
        answeredFields: [],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: {
        reviewFilled: [],
        reviewAttachments: [
          {
            fieldKey: `${aggregatorUrl}|aux:resume`,
            controlLabel: "Auxiliary tab attachment",
            label: "Your CV",
            fileName: "resume.pdf",
            at: "2026-12-08T00:00:00.000Z",
          },
        ],
      },
    },
  );
  expect(sent.sendCallId).toBeDefined();
  await expect(
    preparation.recordSendOutcome!({
      sendCallId: sent.sendCallId!,
      outcome: "failed",
      evidence: instructions,
      pageUrl: atsUrlWithChallenge,
    }),
  ).resolves.toMatchObject({ recorded: true });

  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      replay: { lastUrl: aggregatorUrl },
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );

  const task = f.applications.needsYou.list().rows[0]!;
  expect(task).toMatchObject({
    kind: "captcha",
    blockedUrl: expectedAtsUrl,
    scope: { siteOrigin: "https://careers.employer.test" },
  });
  const work = f.applications.getWork(row.id);
  expect(work?.reviewCard?.pageUrl).toBe(expectedAtsUrl);
  expect(work?.reviewCard?.answers.map((entry) => entry.question)).toEqual([
    "Full name",
    "Email",
    "LinkedIn",
  ]);
  expect(work?.reviewCard?.attachments).toEqual([
    expect.objectContaining({
      field: "Resume/CV",
      fileName: "resume.pdf",
    }),
  ]);
  expect(
    f.applications.getResumeArtifact(row.id, row.attempt)?.filePath,
  ).toBeTruthy();
});

it("falls back to handoffEntryUrl when an auxiliary ATS wizard is blocked at /apply/review and sanitizes nested credentials in fallback targets", async () => {
  const f = await setup(1);
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  const aggregatorUrl =
    "https://board.replica.test/jobs/438?returnTo=https%3A%2F%2Fauth.replica.test%2Fsignin%3Ftoken%3Dsecret-xyz";
  const atsEntryUrl = "https://careers.employer.test/job?gh_jid=4965522101";
  const atsReviewStepUrl = "https://careers.employer.test/job/apply/review";
  f.jobs
    .sql("UPDATE jobs SET url = ? WHERE id = ?")
    .run(aggregatorUrl, f.ids[0]!);
  preparation.notReadyToSend = true;
  preparation.finalUrl = atsReviewStepUrl;
  preparation.handoffEntryUrl = atsEntryUrl;
  preparation.answers = [];
  preparation.attachedField = null;
  const instructions =
    "Verification blocked the review step. Finish in your browser.";
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open in my browser",
  };

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const row = f.applications.listApplications().rows[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      replay: { lastUrl: aggregatorUrl },
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("blocked"),
  );
  expect(f.applications.needsYou.list().rows[0]).toMatchObject({
    kind: "captcha",
    blockedUrl: atsEntryUrl,
    scope: { siteOrigin: "https://careers.employer.test" },
  });

  // When no public employer URL exists and fallback hits target, nested credentials are stripped.
  const f2 = await setup(1);
  f2.seed.settings.applicationAutomationMode = "autonomous_submit";
  f2.jobs
    .sql("UPDATE jobs SET url = ? WHERE id = ?")
    .run(aggregatorUrl, f2.ids[0]!);
  preparation.notReadyToSend = true;
  preparation.finalUrl = "https://board.replica.test/jobs/438/verify";
  preparation.handoffEntryUrl = null;
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: instructions,
    detail: instructions,
    nextActionLabel: "Open in my browser",
  };
  await f2.service.start();
  f2.applications.applyJobs(
    { selection: { ids: f2.ids } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f2.execute).toHaveBeenCalledTimes(1));
  const row2 = f2.applications.listApplications().rows[0]!;
  f2.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      replay: { lastUrl: "https://board.replica.test/jobs/438/verify" },
    }),
  );
  await vi.waitFor(() =>
    expect(f2.applications.getApplication(row2.id)?.state).toBe("blocked"),
  );
  expect(f2.applications.needsYou.list().rows[0]?.blockedUrl).toBe(
    "https://board.replica.test/jobs/438?returnTo=https%3A%2F%2Fauth.replica.test%2Fsignin",
  );
});

it("persists application_details immediately on confirmed submission and preserves submitted state, review_json, and queue progress on manual Stop", async () => {
  const f = await setup(2);
  f.seed.settings.applicationAutomationMode = "autonomous_submit";
  f.deps.authorityRepository = createSendGuards(f.jobs);
  const atsUrl = "https://apply.employer.test/roles/platform-engineer";
  const control = {
    identity: { ref: "submit", signature: "a".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit Application",
    formIndex: 0,
    action: {
      origin: "https://apply.employer.test",
      safePath: "/roles/platform-engineer",
    },
  };
  const observation = {
    identity: { id: "form-1", revision: 1, digest: "b".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };
  Object.assign(f.browser, {
    observeApplicationForm: () => Promise.resolve(observation),
    executeExactlyOneFinalAction: () =>
      Promise.resolve({
        outcome: "outcome_uncertain" as const,
        reason: "action_issued" as const,
        observation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: observation.page,
          urlChanged: false,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [
            {
              method: "POST",
              host: "apply.employer.test",
              path: "/roles/platform-engineer/submit",
              status: 200,
              failure: null,
              finalSubmit: true,
            },
          ],
        },
      }),
  });

  await f.service.start();
  f.applications.applyJobs(
    { selection: { ids: [f.ids[0]!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const appRow = f.applications.listApplications().rows[0]!;
  const artifact = f.applications.getResumeArtifact(appRow.id, appRow.attempt)!;

  const sent = await preparation.submitApplication!(
    {
      callId: "send-confirmed-before-stop",
      actionRef: "submit",
      actionLabel: "Submit Application",
    },
    {
      observation: {
        pageUrl: atsUrl,
        headings: ["Platform Engineer"],
        step: { label: null, index: null, total: null },
        answeredFields: ["Full Name", "Email"],
        missingRequiredFields: [],
        invalidFields: [],
      },
      review: {
        reviewFilled: [
          {
            fieldKey: `${atsUrl}||field:text:0|Full Name`,
            ref: "c0",
            label: "Full Name",
            control: "text" as const,
            questionKind: "other" as const,
            at: "2026-12-08T01:40:00.000Z",
            answer: {
              value: "Alex Synthetic",
              kind: "other" as const,
              sourceId: "profile.fullName",
              sourceKind: "profile" as const,
              provenanceLabel: "your profile",
              groundedIn: ["Profile full name"],
            },
          },
          {
            fieldKey: `${atsUrl}||field:email:1|Email`,
            ref: "c1",
            label: "Email",
            control: "text" as const,
            questionKind: "other" as const,
            at: "2026-12-08T01:40:01.000Z",
            answer: {
              value: "alex@example.test",
              kind: "other" as const,
              sourceId: "profile.email",
              sourceKind: "profile" as const,
              provenanceLabel: "your profile",
              groundedIn: ["Profile email"],
            },
          },
        ],
        reviewAttachments: [
          {
            fieldKey: `${atsUrl}||field:file:2|Resume / CV`,
            controlLabel: "Resume / CV",
            label: "Tailored CV",
            fileName: artifact.fileName,
            documentId: artifact.id,
            ...(artifact.sha256 ? { savedSha256: artifact.sha256 } : {}),
            at: "2026-12-08T01:40:00.000Z",
          },
        ],
      },
    },
  );
  expect(sent.outcome).toBe("outcome_uncertain");

  const recorded = await preparation.recordSendOutcome!({
    sendCallId: sent.sendCallId!,
    outcome: "confirmed",
    evidence: "Thank you for applying!",
    pageUrl: atsUrl,
  });
  expect(recorded.recorded).toBe(true);
  expect(recorded.content).toContain(
    "The submission is confirmed; this call ID remains consumed and will never be replayed.",
  );

  // BEFORE finish() returns, application_details is ALREADY durably written.
  const immediateWork = f.applications.getWork(appRow.id);
  expect(immediateWork?.execution.state).toBe("submitted");
  expect(immediateWork?.execution.outcome).toBe("submitted");
  expect(immediateWork?.reviewCard?.pageUrl).toBe(atsUrl);
  expect(
    immediateWork?.reviewCard?.answers.map(({ question, answer }) => [
      question,
      answer,
    ]),
  ).toEqual([
    ["Full Name", "Alex Synthetic"],
    ["Email", "alex@example.test"],
  ]);
  expect(immediateWork?.reviewCard?.attachments).toEqual([
    expect.objectContaining({
      field: "Resume / CV",
      fileName: artifact.fileName,
      savedSha256: artifact.sha256,
    }),
  ]);

  // Queue a second application, then manually press Stop on the first while
  // its executeApplicationFlow promise is still open (simulating post-confirm Stop).
  f.applications.applyJobs(
    { selection: { ids: [f.ids[1]!] } },
    "autonomous_submit",
  );
  await expect(f.service.stopApplication(appRow.id)).resolves.toBe(true);

  await vi.waitFor(() =>
    expect(f.applications.getApplication(appRow.id)?.state).toBe("submitted"),
  );
  // First application keeps submitted state, verified PDF, and full review_json.
  const afterStopWork = f.applications.getWork(appRow.id);
  expect(afterStopWork?.execution.state).toBe("submitted");
  expect(afterStopWork?.reviewCard?.pageUrl).toBe(atsUrl);
  expect(afterStopWork?.reviewCard?.answers).toHaveLength(2);
  expect(afterStopWork?.reviewCard?.attachments[0]?.savedSha256).toBe(
    artifact.sha256,
  );
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    `application_${appRow.id}_attempt_${appRow.attempt}`,
  );
  // Second application is claimed and starts cleanly right away.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
});

it("recovers interrupted confirmations only for the matching Needs you attempt and resolves its open work", async () => {
  const f = await setup(6, undefined, { onDisk: true });
  f.applications.applyJobs({ selection: { ids: f.ids } });
  const rows = f.ids.map(() => f.applications.claimNext()!);
  const at = "2026-12-08T01:45:00.000Z";
  for (const [i, row] of rows.entries()) {
    const identity = applicationIdentity(row.id, row.attempt);
    const uncertain = SubmissionOutcomeRecordSchema.parse({
      id: `unknown_${i}`,
      preflightId: `pre_${i}`,
      idempotencyKey: `key_${i}`,
      authorityEnvelopeId: "env",
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [
        {
          id: `ev_${i}`,
          kind: "employer_site_state",
          observedAt: at,
          destination: { origin: "https://replica.test", safePath: "/apply" },
          artifactRefId: null,
          summary: "Receipt missing.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    f.applications.recordUnsettledSend(row.id, row.attempt, uncertain);
    const request = f.applications.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      kind: "question",
      fieldKey: `question_${i}`,
      key: `question_${i}`,
      scope: { siteOrigin: "https://replica.test" },
      prompt: `Question for role ${i}?`,
      input: "text",
      options: [],
    });
    expect(request.status).toBe("needs_you");
    if (i === 1)
      f.jobs
        .sql(
          "UPDATE applications SET disposition='blocked', error='Blocked' WHERE id=?",
        )
        .run(row.id);
    if (i === 2)
      f.jobs
        .sql("UPDATE applications SET attempt=attempt+1 WHERE id=?")
        .run(row.id);
    if (i === 5)
      f.jobs
        .sql("UPDATE applications SET state='ready' WHERE id=?")
        .run(row.id);
    const receipt =
      i === 3
        ? uncertain
        : SubmissionOutcomeRecordSchema.parse({
            ...uncertain,
            ...(i === 4 ? applicationIdentity(rows[0]!.id, row.attempt) : {}),
            id: `confirmed_${i}`,
            outcome: "submitted",
            verifiedAt: at,
            retry: { eligible: false, blockReason: "submission_confirmed" },
          });
    f.jobs
      .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
      .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
  }
  f.jobs.close();
  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const service = createApplicationService({
    ...f.deps,
    jobs,
    applications,
    authorityRepository: createSendGuards(jobs),
  });
  try {
    await service.start();
    expect(
      rows.map(({ id }) => applications.getApplication(id)?.state),
    ).toEqual([
      "submitted",
      "submitted",
      "needs_you",
      "needs_you",
      "needs_you",
      "ready",
    ]);
    for (const row of rows.slice(0, 2)) {
      expect(jobs.getJob(row.jobId)?.stage).toBe("applied");
      expect(applications.getApplication(row.id)?.error).toBeNull();
      expect(applications.getSubmissionReceipt(row.id)?.outcome).toBe(
        "submitted",
      );
    }
    expect(
      jobs
        .sql(
          "SELECT prompt FROM needs_you WHERE resolved_at IS NULL ORDER BY id",
        )
        .all(),
    ).toEqual([2, 3, 4, 5].map((i) => ({ prompt: `Question for role ${i}?` })));
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.authorizeSending).not.toHaveBeenCalled();
  } finally {
    service.stop();
    jobs.close();
  }
});

it("heals a stopped row with a confirmed send-ledger receipt on startup and backfills application_details", async () => {
  const f = await setup(1);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  const row = f.applications.claimNext()!;
  const at = "2026-12-08T01:45:00.000Z";
  const resumeArtifact = {
    id: `resume_${row.jobId}`,
    jobId: String(row.jobId),
    source: "tailored_export" as const,
    fileName: "resume.pdf",
    sourceDocumentId: null,
    exportArtifactId: null,
    filePath: f.seed.profile.baseResume.storagePath!,
    sha256: "ab".repeat(32),
    approvedAt: at,
  };
  expect(
    f.applications.setResumeArtifact(
      row.id,
      row.attempt,
      resumeArtifact,
      "digest-heal",
    ),
  ).toBe(true);
  f.applications.saveAttemptProgress(row.id, row.attempt, {
    pageUrl: "https://ats.employer.test/healed",
    step: { label: null, index: null, total: null },
    filledFields: ["Full Name"],
    filledValues: [{ field: "Full Name", value: "Alex Synthetic" }],
    uploadedFiles: [{ field: "Resume", fileName: "resume.pdf" }],
  });
  expect(f.applications.stop(row.id)).toBe(true);
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: `receipt_heal_${row.id}`,
    preflightId: `pre_heal_${row.id}`,
    idempotencyKey: `key_heal_${row.id}`,
    authorityEnvelopeId: "env_heal",
    authorityRevision: 1,
    jobId: String(row.jobId),
    applicationRecordId: `application_${row.id}`,
    runId: `application_run_${row.id}`,
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_heal",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.employer.test",
          safePath: "/healed",
        },
        artifactRefId: null,
        summary: "Confirmed submitted.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  f.jobs
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(receipt.id, receipt.jobId, JSON.stringify(receipt));

  await f.service.start();
  expect(f.applications.getApplication(row.id)?.state).toBe("submitted");
  const healedWork = f.applications.getWork(row.id);
  expect(healedWork?.execution.state).toBe("submitted");
  expect(healedWork?.reviewCard?.pageUrl).toBe(
    "https://ats.employer.test/healed",
  );
  expect(healedWork?.reviewCard?.answers).toEqual([
    expect.objectContaining({
      question: "Full Name",
      answer: "Alex Synthetic",
    }),
  ]);
});

it("resolves uncertain sends via reportSendByPerson with full details projection and page cleanup, sanitizes mailbox destinations, and preserves prior-attempt resume when a newer draft confirms an older send", async () => {
  // Subcase 1 (P1 #2 service side): reportSendByPerson(id, true) on a real
  // createSendGuards uncertain row still persists details, sets stage=applied,
  // indexes resume_pdf_assets, returns true, and closes the retained page.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    const row = f.applications.claimNext()!;
    const at = "2026-12-08T02:20:00.000Z";
    const sha = "66".repeat(32);
    expect(
      f.applications.setResumeArtifact(
        row.id,
        row.attempt,
        {
          id: `resume_${row.jobId}_v1`,
          jobId: String(row.jobId),
          source: "tailored_export",
          fileName: "v1.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: f.seed.profile.baseResume.storagePath!,
          sha256: sha,
          approvedAt: at,
        },
        "digest-person-resolve",
      ),
    ).toBe(true);
    f.applications.saveAttemptProgress(row.id, row.attempt, {
      pageUrl: "https://ats.person-resolve.test/apply",
      step: { label: null, index: null, total: null },
      filledFields: ["Full Name"],
      filledValues: [{ field: "Full Name", value: "Alex Person" }],
      uploadedFiles: [],
      sends: [
        {
          sendCallId: "key_person_uncertain",
          observation: {
            pageUrl: "https://ats.person-resolve.test/apply",
            headings: [],
            step: { label: null, index: null, total: null },
            answeredFields: ["Full Name"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: {
            siteLabel: "Person Resolve Co",
            pageUrl: "https://ats.person-resolve.test/apply",
            answers: [
              {
                question: "Full Name",
                answer: "Alex Person",
                source: "your profile",
                written: false,
                groundedIn: [],
              },
            ],
            attachments: [],
            letter: null,
            waitingOnYou: [],
            preparedAt: at,
          },
        },
      ],
    });
    const uncertain = SubmissionOutcomeRecordSchema.parse({
      id: "out_person_uncertain",
      preflightId: "pre_person",
      idempotencyKey: "key_person_uncertain",
      authorityEnvelopeId: "env_person",
      authorityRevision: 1,
      jobId: String(row.jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    f.jobs
      .sql(
        "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run(
        "sk_person",
        uncertain.idempotencyKey,
        uncertain.preflightId,
        JSON.stringify({
          id: "sk_person",
          idempotencyKey: uncertain.idempotencyKey,
          preflightId: uncertain.preflightId,
          authorityEnvelopeId: "env_person",
          authorityRevision: 1,
          jobId: String(row.jobId),
          applicationRecordId: uncertain.applicationRecordId,
          runId: uncertain.runId,
          resultId: uncertain.resultId,
          status: "outcome_uncertain",
          outcome: "outcome_uncertain",
          outcomeId: uncertain.id,
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
        }),
      );
    f.jobs
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(uncertain.id, String(row.jobId), JSON.stringify(uncertain));
    expect(
      f.applications.followSendLedger(row.id, row.attempt, uncertain),
    ).toBe(true);

    await expect(f.service.reportSendByPerson(row.id, true)).resolves.toBe(
      true,
    );
    expect(f.applications.getApplication(row.id)?.state).toBe("submitted");
    expect(f.jobs.getJob(row.jobId)?.stage).toBe("applied");
    const work = f.applications.getWork(row.id);
    expect(work?.execution.state).toBe("submitted");
    expect(work?.reviewCard?.answers[0]?.answer).toBe("Alex Person");
    expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
      "target_site",
      `application_${row.id}_attempt_${row.attempt}`,
    );
  }

  // Subcase 2 (P1 #1 + P1 #3 service side): Reconciling Attempt 1's send during
  // Attempt 2 (which uses a newer draft PDF) keeps Attempt 1's resume & envelope
  // on application_details, archives Attempt 2's PDF separately, and strips any
  // private mailbox URL from evidence destination.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    const row1 = f.applications.claimNext()!;
    const at = "2026-12-08T02:25:00.000Z";
    const shaV1 = "77".repeat(32);
    expect(
      f.applications.setResumeArtifact(
        row1.id,
        1,
        {
          id: `resume_${row1.jobId}_v1`,
          jobId: String(row1.jobId),
          source: "tailored_export",
          fileName: "attempt1-cv.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: f.seed.profile.baseResume.storagePath!,
          sha256: shaV1,
          approvedAt: at,
        },
        "digest-v1",
      ),
    ).toBe(true);
    f.applications.saveAttemptProgress(row1.id, 1, {
      pageUrl: "https://ats.cross-attempt.test/apply",
      step: { label: null, index: null, total: null },
      filledFields: ["Summary"],
      filledValues: [{ field: "Summary", value: "Sent on Attempt 1" }],
      uploadedFiles: [],
      sends: [
        {
          sendCallId: "send_attempt_1_prior",
          observation: {
            pageUrl: "https://ats.cross-attempt.test/apply",
            headings: [],
            step: { label: null, index: null, total: null },
            answeredFields: ["Summary"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: {
            siteLabel: "Cross Attempt Co",
            pageUrl: "https://ats.cross-attempt.test/apply",
            answers: [
              {
                question: "Summary",
                answer: "Sent on Attempt 1",
                source: "your profile",
                written: false,
                groundedIn: [],
              },
            ],
            attachments: [],
            letter: null,
            waitingOnYou: [],
            preparedAt: at,
          },
        },
      ],
    });
    const priorFailed = SubmissionOutcomeRecordSchema.parse({
      id: "out_prior_failed",
      preflightId: "pre_prior",
      idempotencyKey: "send_attempt_1_prior",
      authorityEnvelopeId: "env_attempt_1_orig",
      authorityRevision: 1,
      jobId: String(row1.jobId),
      applicationRecordId: `application_${row1.id}`,
      runId: `application_run_${row1.id}`,
      resultId: `application_${row1.id}_attempt_1`,
      outcome: "not_submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [],
      retry: { eligible: false, blockReason: "policy_decision" },
    });
    f.jobs
      .sql(
        "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run(
        "sk_prior",
        priorFailed.idempotencyKey,
        priorFailed.preflightId,
        JSON.stringify({
          id: "sk_prior",
          idempotencyKey: priorFailed.idempotencyKey,
          preflightId: priorFailed.preflightId,
          authorityEnvelopeId: "env_attempt_1_orig",
          authorityRevision: 1,
          jobId: String(row1.jobId),
          applicationRecordId: priorFailed.applicationRecordId,
          runId: priorFailed.runId,
          resultId: priorFailed.resultId,
          status: "resolved",
          outcome: "not_submitted",
          outcomeId: priorFailed.id,
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
        }),
      );
    f.jobs
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(priorFailed.id, String(row1.jobId), JSON.stringify(priorFailed));
    f.applications.finishPreparation({
      id: row1.id,
      attempt: 1,
      state: "failed",
      error: "Failed on Attempt 1.",
    });

    await f.service.start();
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    const row2 = f.applications.getApplication(row1.id)!;
    expect(row2.attempt).toBe(2);
    const attempt2Artifact = f.applications.getResumeArtifact(row2.id, 2)!;
    expect(attempt2Artifact.sha256).not.toBe(shaV1);

    // Confirm Attempt 1's send while passing a private Gmail URL — destination
    // must sanitize away mail.google.com, and details must bind Attempt 1's PDF!
    const recorded = await preparation.recordSendOutcome!({
      sendCallId: "send_attempt_1_prior",
      outcome: "confirmed",
      evidence: "Employer confirmation email found.",
      pageUrl: "https://mail.google.com/mail/u/0/#inbox/secret123",
    });
    expect(recorded.recorded).toBe(true);

    const immediateWork = f.applications.getWork(row2.id);
    expect(immediateWork?.attempt).toBe(1);
    expect(immediateWork?.resumeArtifact.sha256).toBe(shaV1);
    expect(immediateWork?.authorityEnvelopeId).toBe("env_attempt_1_orig");
    expect(immediateWork?.reviewCard?.answers[0]?.answer).toBe(
      "Sent on Attempt 1",
    );
    // Attempt 2's newer draft PDF stays archived separately.
    expect(f.applications.getResumeArtifact(row2.id, 2)?.sha256).toBe(
      attempt2Artifact.sha256,
    );

    // Finish Attempt 2 cleanly and confirm mail.google.com never entered send_outcomes.
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row2.id)?.state).toBe("submitted"),
    );
    const receipt = f.applications.getSubmissionReceipt(row2.id)!;
    expect(JSON.stringify(receipt)).not.toContain("mail.google.com");
    const finalWork = f.applications.getWork(row2.id);
    expect(finalWork?.resumeArtifact.sha256).toBe(shaV1);
    expect(finalWork?.execution.state).toBe("submitted");
    expect(finalWork?.reviewCard?.answers[0]?.answer).toBe("Sent on Attempt 1");
  }

  // Subcase 3 (Add-P1 #B + Prior #3 missing prior resume): Out-of-band
  // recordSendOutcome with prePressSnapshot persists auxiliary answers & PDF
  // immediately before Stop; missing prior-attempt PDF never substitutes Attempt 2's draft.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    await f.service.start();
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    const row = f.applications.getApplication(
      f.applications.listApplications({}).rows[0]!.id,
    )!;
    const atsUrl = "https://ats.oob-persist.test/apply/99";
    const oobSha = "99".repeat(32);

    const recorded = await preparation.recordSendOutcome!({
      sendCallId: "oob_aux_snapshot_send",
      outcome: "confirmed",
      evidence: "Application received on employer ATS.",
      pageUrl: atsUrl,
      prePressSnapshot: {
        observation: {
          pageUrl: atsUrl,
          headings: ["Apply for Engineer"],
          step: { label: null, index: null, total: null },
          answeredFields: ["Full Name"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          reviewFilled: [
            {
              fieldKey: `${atsUrl}||text:name|Full Name`,
              ref: "c0",
              label: "Full Name",
              control: "text" as const,
              questionKind: "other" as const,
              at: "2026-12-08T03:20:00.000Z",
              answer: {
                value: "Alex OOB",
                kind: "other" as const,
                sourceId: "profile.fullName",
                sourceKind: "profile" as const,
                provenanceLabel: "your profile",
                groundedIn: ["Profile full name"],
              },
            },
          ],
          reviewAttachments: [
            {
              controlLabel: "Resume",
              label: "Resume",
              documentId: "doc_oob",
              fileName: "oob-resume.pdf",
              savedSha256: oobSha,
              fieldKey: `${atsUrl}||file:resume|Resume`,
              at: "2026-12-08T03:20:01.000Z",
            },
          ],
          reviewObservedFieldKeys: [`${atsUrl}||text:name|Full Name`],
        },
      },
    });
    expect(recorded.recorded).toBe(true);

    // Stop immediately before finish — durable details and progress sends must already hold aux answers & PDF!
    await f.service.stopApplication(row.id);
    const workAfterStop = f.applications.getWork(row.id);
    expect(workAfterStop?.execution.state).toBe("submitted");
    expect(workAfterStop?.reviewCard?.pageUrl).toBe(atsUrl);
    expect(workAfterStop?.reviewCard?.answers[0]?.answer).toBe("Alex OOB");
    expect(workAfterStop?.reviewCard?.attachments[0]?.fileName).toBe(
      "oob-resume.pdf",
    );
    expect(workAfterStop?.reviewCard?.attachments[0]?.savedSha256).toBe(oobSha);
  }
});

it("persists aux prePressSnapshot before ledger commit, protects prior-attempt destinations, prevents same-screen retained attachment refill, and updates usage atomically", async () => {
  // 1) Out-of-band confirmation (!ledger AND existing ledger) writes prePressSnapshot
  // to application_attempt_progress.sends BEFORE the ledger commit executes.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    const atsUrl = "https://ats.precommit.test/apply/11";
    const oobSha = "aa".repeat(32);
    let snapshotPresentBeforeRecord = false;
    let snapshotPresentBeforeResolve = false;
    let currentAppId = 0;

    const spiedGuards = {
      ...guards,
      commitSubmissionOutcome: (
        ...args: Parameters<typeof guards.commitSubmissionOutcome>
      ) => {
        const outcome = args[0].outcome;
        if (outcome.outcome === "submitted" && currentAppId > 0) {
          const progress = f.applications.getAttemptProgress(currentAppId, 1);
          snapshotPresentBeforeRecord = Boolean(
            progress?.sends?.some(
              (entry) =>
                entry.sendCallId === outcome.idempotencyKey &&
                entry.review.answers[0]?.answer === "Pre-commit OOB",
            ),
          );
        }
        return guards.commitSubmissionOutcome(...args);
      },
      resolveSubmissionOutcome: (
        ...args: Parameters<typeof guards.resolveSubmissionOutcome>
      ) => {
        const outcome = args[0].outcome;
        if (outcome.outcome === "submitted" && currentAppId > 0) {
          const progress = f.applications.getAttemptProgress(currentAppId, 1);
          snapshotPresentBeforeResolve = Boolean(
            progress?.sends?.some(
              (entry) =>
                entry.sendCallId === outcome.idempotencyKey &&
                entry.review.answers[0]?.answer === "Pre-resolve OOB",
            ),
          );
        }
        return guards.resolveSubmissionOutcome(...args);
      },
    };
    f.deps.authorityRepository = spiedGuards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    await f.service.start();
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    currentAppId = f.applications.listApplications({}).rows[0]!.id;

    // 1a) Existing-ledger path: record waiting/uncertain first (no snapshot),
    // then confirm with prePressSnapshot -> must write sends BEFORE resolveSubmissionOutcome!
    const waiting = await preparation.recordSendOutcome!({
      sendCallId: "existing_oob_key",
      outcome: "uncertain",
      evidence: "Submitted on aux tab, checking confirmation.",
      pageUrl: atsUrl,
    });
    expect(waiting.recorded).toBe(true);
    const resolved = await preparation.recordSendOutcome!({
      sendCallId: waiting.sendCallId!,
      outcome: "confirmed",
      evidence: "Thank you banner visible.",
      pageUrl: atsUrl,
      prePressSnapshot: {
        observation: {
          pageUrl: atsUrl,
          headings: ["Apply"],
          step: { label: null, index: null, total: null },
          answeredFields: ["Full Name"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          reviewFilled: [
            {
              fieldKey: `${atsUrl}||text:name|Full Name`,
              ref: "c0",
              label: "Full Name",
              control: "text" as const,
              questionKind: "other" as const,
              at: "2026-12-08T04:15:00.000Z",
              answer: {
                value: "Pre-resolve OOB",
                kind: "other" as const,
                sourceId: "profile.fullName",
                sourceKind: "profile" as const,
                provenanceLabel: "your profile",
                groundedIn: ["Profile"],
              },
            },
          ],
          reviewAttachments: [
            {
              controlLabel: "Resume",
              label: "Resume",
              documentId: "doc_pre_resolve",
              fileName: "pre-resolve.pdf",
              savedSha256: oobSha,
              fieldKey: `${atsUrl}||file:resume|Resume`,
              at: "2026-12-08T04:15:01.000Z",
            },
          ],
          reviewObservedFieldKeys: [`${atsUrl}||text:name|Full Name`],
        },
      },
    });
    expect(resolved.recorded).toBe(true);
    expect(snapshotPresentBeforeResolve).toBe(true);

    // 1b) Brand-new !ledger path on a fresh job: writes sends BEFORE recordSubmissionOutcome!
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(currentAppId)?.state).toBe(
        "submitted",
      ),
    );
    const f2 = await setup(1);
    const guards2 = createSendGuards(f2.jobs);
    let app2Id = 0;
    f2.deps.authorityRepository = {
      ...guards2,
      commitSubmissionOutcome: (
        ...args: Parameters<typeof guards2.commitSubmissionOutcome>
      ) => {
        const outcome = args[0].outcome;
        if (outcome.outcome === "submitted" && app2Id > 0) {
          const progress = f2.applications.getAttemptProgress(app2Id, 1);
          snapshotPresentBeforeRecord = Boolean(
            progress?.sends?.some(
              (entry) =>
                entry.sendCallId === outcome.idempotencyKey &&
                entry.review.answers[0]?.answer === "Pre-commit OOB",
            ),
          );
        }
        return guards2.commitSubmissionOutcome(...args);
      },
    };
    f2.seed.settings.applicationAutomationMode = "autonomous_submit";
    await f2.service.start();
    f2.applications.applyJobs(
      { selection: { ids: f2.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f2.execute).toHaveBeenCalledTimes(1));
    app2Id = f2.applications.listApplications({}).rows[0]!.id;
    const direct = await preparation.recordSendOutcome!({
      sendCallId: "direct_oob_key",
      outcome: "confirmed",
      evidence: "Confirmed directly.",
      pageUrl: atsUrl,
      prePressSnapshot: {
        observation: {
          pageUrl: atsUrl,
          headings: ["Apply"],
          step: { label: null, index: null, total: null },
          answeredFields: ["Full Name"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          reviewFilled: [
            {
              fieldKey: `${atsUrl}||text:name|Full Name`,
              ref: "c0",
              label: "Full Name",
              control: "text" as const,
              questionKind: "other" as const,
              at: "2026-12-08T04:16:00.000Z",
              answer: {
                value: "Pre-commit OOB",
                kind: "other" as const,
                sourceId: "profile.fullName",
                sourceKind: "profile" as const,
                provenanceLabel: "your profile",
                groundedIn: ["Profile"],
              },
            },
          ],
          reviewAttachments: [],
          reviewObservedFieldKeys: [`${atsUrl}||text:name|Full Name`],
        },
      },
    });
    expect(direct.recorded).toBe(true);
    expect(snapshotPresentBeforeRecord).toBe(true);
    f2.releases.shift()!();
    await vi.waitFor(() =>
      expect(f2.applications.getApplication(app2Id)?.state).toBe("submitted"),
    );
  }

  // 2) Confirming a prior attempt's send during Attempt 2 never adopts Attempt 2's
  // active auxiliary tab URL into send_outcomes or jobs.apply_url.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    const attempt1AtsUrl = "https://ats.attempt1-origin.test/roles/101";
    const attempt2OtherUrl = "https://other-ats.attempt2.test/different-role";
    const at = "2026-12-08T04:17:00.000Z";

    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    const row1 = f.applications.claimNext()!;
    f.applications.setResumeArtifact(
      row1.id,
      1,
      {
        id: "r_prior_url_1",
        jobId: String(row1.jobId),
        source: "tailored_export",
        fileName: "prior-url-1.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve("prior-url-1.pdf"),
        sha256: "33".repeat(32),
        approvedAt: at,
      },
      "digest-prior-1",
    );
    f.applications.saveAttemptProgress(row1.id, 1, {
      pageUrl: attempt1AtsUrl,
      step: { label: null, index: null, total: null },
      filledFields: ["Full Name"],
      uploadedFiles: [],
      sends: [
        {
          sendCallId: "send_prior_url_1",
          observation: {
            pageUrl: attempt1AtsUrl,
            headings: ["Apply"],
            step: { label: null, index: null, total: null },
            answeredFields: ["Full Name"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: ApplicationReviewCardSchema.parse({
            siteLabel: "Acme",
            pageUrl: attempt1AtsUrl,
            answers: [],
            attachments: [],
            letter: null,
            waitingOnYou: [],
            preparedAt: at,
          }),
        },
      ],
    });
    const priorFailed = SubmissionOutcomeRecordSchema.parse({
      id: "out_prior_url_1",
      preflightId: "pre_prior_url_1",
      idempotencyKey: "send_prior_url_1",
      authorityEnvelopeId: "env_prior_1",
      authorityRevision: 1,
      jobId: String(row1.jobId),
      applicationRecordId: `application_${row1.id}`,
      runId: `application_run_${row1.id}`,
      resultId: `application_${row1.id}_attempt_1`,
      outcome: "not_submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "ev_prior_url_1",
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://ats.attempt1-origin.test",
            safePath: "/roles/101",
          },
          artifactRefId: null,
          summary: "Submitted on Attempt 1.",
        },
      ],
      retry: { eligible: false, blockReason: "policy_decision" },
    });
    f.jobs
      .sql(
        "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run(
        "sk_prior_url_1",
        priorFailed.idempotencyKey,
        priorFailed.preflightId,
        JSON.stringify({
          id: "sk_prior_url_1",
          idempotencyKey: priorFailed.idempotencyKey,
          preflightId: priorFailed.preflightId,
          authorityEnvelopeId: "env_prior_1",
          authorityRevision: 1,
          jobId: String(row1.jobId),
          applicationRecordId: priorFailed.applicationRecordId,
          runId: priorFailed.runId,
          resultId: priorFailed.resultId,
          status: "resolved",
          outcome: "not_submitted",
          outcomeId: priorFailed.id,
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
        }),
      );
    f.jobs
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(priorFailed.id, String(row1.jobId), JSON.stringify(priorFailed));
    f.applications.finishPreparation({
      id: row1.id,
      attempt: 1,
      state: "failed",
      error: "Attempt 1 interrupted.",
    });

    await f.service.start();
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));

    const confirmed = await preparation.recordSendOutcome!({
      sendCallId: "send_prior_url_1",
      outcome: "confirmed",
      evidence: "Found Attempt 1 confirmation email.",
      pageUrl: attempt2OtherUrl,
    });
    expect(confirmed.recorded).toBe(true);
    expect(confirmed.priorAttempt).toBe(true);

    const ledgerSubmitted = (
      await guards.listSubmissionOutcomeRecords({ jobId: String(row1.jobId) })
    ).find((entry) => entry.outcome === "submitted");
    expect(ledgerSubmitted?.evidence[0]?.destination).toEqual({
      origin: "https://ats.attempt1-origin.test",
      safePath: "/roles/101",
    });

    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row1.id)?.state).toBe("submitted"),
    );
    const receipt = f.applications.getSubmissionReceipt(row1.id)!;
    expect(receipt.evidence[0]?.destination).toEqual({
      origin: "https://ats.attempt1-origin.test",
      safePath: "/roles/101",
    });
    expect(f.jobs.getJob(row1.jobId)?.applyUrl).toBe(attempt1AtsUrl);
  }

  // 3) keptPage continuation on an unlabelled page: an explicit [] for
  // prePress.review.reviewAttachments must NOT be refilled from retainedReview.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    f.browser.transferApplicationPageBinding.mockResolvedValue(true);

    const pageUrl = "https://replica.test/jobs/0";
    preparation.notReadyToSend = true;
    preparation.finalUrl = pageUrl;
    preparation.attachedField = "Resume";
    preparation.attachmentFieldKey = `${pageUrl}||field:file:0|Resume`;
    preparation.observedFieldKeys = [`${pageUrl}||field:text:0|Full Name`];
    preparation.answers = [
      {
        fieldKey: `${pageUrl}||field:text:0|Full Name`,
        question: "Full Name",
        answer: "Alex Kept",
        source: "your profile",
        sourceId: "profile.fullName",
        written: false,
        groundedIn: [],
      },
    ];

    await f.service.start();
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    const appRow = f.applications.listApplications().rows[0]!;
    f.releases.shift()!(ready());
    await vi.waitFor(() =>
      expect(f.applications.getApplication(appRow.id)?.state).toBe("ready"),
    );
    expect(f.applications.getWork(appRow.id)?.reviewCard?.attachments).toEqual([
      expect.objectContaining({ fileName: "resume.pdf" }),
    ]);

    // Attempt 2 resumes on the same keptPage (unlabelled step), excludes the
    // sibling/other-frame upload (reviewAttachments: []), and confirms out-of-band.
    preparation.attachedField = null;
    preparation.attachmentFieldKey = undefined;
    expect(f.service.retryPreparation(appRow.id)).toBe(true);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));

    const recorded = await preparation.recordSendOutcome!({
      sendCallId: "kept_page_empty_attachments",
      outcome: "confirmed",
      evidence: "Submitted without excluded attachment.",
      pageUrl,
      prePressSnapshot: {
        observation: {
          pageUrl,
          headings: ["Apply"],
          step: { label: null, index: null, total: null },
          answeredFields: ["Full Name"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          reviewFilled: [
            {
              fieldKey: `${pageUrl}||field:text:0|Full Name`,
              ref: "c0",
              label: "Full Name",
              control: "text" as const,
              questionKind: "other" as const,
              at: "2026-12-08T04:18:00.000Z",
              answer: {
                value: "Alex Kept",
                kind: "other" as const,
                sourceId: "profile.fullName",
                sourceKind: "profile" as const,
                provenanceLabel: "your profile",
                groundedIn: ["Profile"],
              },
            },
          ],
          reviewAttachments: [],
          reviewObservedFieldKeys: [`${pageUrl}||field:text:0|Full Name`],
        },
      },
    });
    expect(recorded.recorded).toBe(true);
    const work = f.applications.getWork(appRow.id);
    expect(work?.reviewCard?.attachments).toEqual([]);
    const progress = f.applications.getAttemptProgress(appRow.id, 2);
    expect(progress?.sends?.[0]?.review.attachments).toEqual([]);
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(appRow.id)?.state).toBe("submitted"),
    );
  }

  // 4) Legacy Attempt 1 usage (no Attempt 1 progress row) + Attempt 2 post-confirm
  // usage updates commit atomically across application_attempt_progress and application_details.
  {
    const f = await setup(1);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.seed.settings.applicationAutomationMode = "autonomous_submit";
    const at = "2026-12-08T04:19:00.000Z";

    // Seed Attempt 1 with application_details usage (10 calls) and NO progress row.
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    const row1 = f.applications.claimNext()!;
    f.applications.saveWork(row1.id, {
      attempt: 1,
      resumeArtifact: {
        id: "r_legacy_usage_1",
        jobId: String(row1.jobId),
        source: "tailored_export",
        fileName: "legacy-usage-1.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve("legacy-usage-1.pdf"),
        sha256: "44".repeat(32),
        approvedAt: at,
      },
      execution: ApplyExecutionResultSchema.parse({
        ...ready(),
        applyUsageTotals: {
          calls: 10,
          unreportedCalls: 0,
          inputTokens: 1_000,
          outputTokens: 100,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          preparationAttempts: 1,
        },
      }),
      reviewCard: ApplicationReviewCardSchema.parse({
        siteLabel: "Acme",
        pageUrl: "https://replica.test/jobs/0",
        answers: [],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      }),
      authorityEnvelopeId: "env_legacy_1",
      profileDigest: "digest-legacy-1",
    });
    f.applications.finishPreparation({
      id: row1.id,
      attempt: 1,
      state: "failed",
      error: "Legacy attempt failed.",
    });
    expect(f.applications.getAttemptProgress(row1.id, 1)).toBeNull();

    // Attempt 2 starts, confirms with 3 calls -> total 13 calls in application_details.
    await f.service.start();
    preparation.usageCalls = { calls: 3, inputTokens: 300, outputTokens: 30 };
    f.applications.applyJobs(
      { selection: { ids: f.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));

    const recorded = await preparation.recordSendOutcome!({
      sendCallId: "atomic_usage_send",
      outcome: "confirmed",
      evidence: "Confirmed.",
      pageUrl: "https://replica.test/jobs/0",
    });
    expect(recorded.recorded).toBe(true);
    expect(f.applications.getAttemptProgress(row1.id, 2)?.usage?.calls).toBe(3);
    expect(
      f.applications.getWork(row1.id)?.execution.applyUsageTotals?.calls,
    ).toBe(13);

    // Post-confirm turn (4 calls) updates BOTH tables atomically via onProgress.
    preparation.usageCalls = { calls: 4, inputTokens: 450, outputTokens: 45 };
    await preparation.onProgress?.({
      step: 4,
      note: "post-confirm turn",
      progressSteps: 4,
      elapsedMs: 25,
    });
    expect(f.applications.getAttemptProgress(row1.id, 2)?.usage?.calls).toBe(4);
    expect(
      f.applications.getWork(row1.id)?.execution.applyUsageTotals?.calls,
    ).toBe(14);

    // If application_details write fails mid-update, application_attempt_progress
    // rolls back in the same transaction so progress never advances past details!
    f.jobs
      .sql(
        `CREATE TEMP TRIGGER fail_details_update BEFORE UPDATE ON application_details
         BEGIN SELECT RAISE(ABORT, 'simulated_details_write_failure'); END`,
      )
      .run();
    preparation.usageCalls = { calls: 5, inputTokens: 600, outputTokens: 60 };
    expect(() =>
      preparation.onProgress?.({
        step: 5,
        note: "failing post-confirm turn",
        progressSteps: 5,
        elapsedMs: 30,
      }),
    ).toThrow(/simulated_details_write_failure/);
    f.jobs.sql("DROP TRIGGER fail_details_update").run();

    expect(f.applications.getAttemptProgress(row1.id, 2)?.usage?.calls).toBe(4);
    expect(
      f.applications.getWork(row1.id)?.execution.applyUsageTotals?.calls,
    ).toBe(14);

    // Stopping after the failed transaction transitions row state to 'stopped'
    // BEFORE finally runs: lastPersistedUsageCalls was NOT bumped on rollback,
    // and saveAttemptProgress accepts 'stopped' after confirmation, so finally
    // retries and commits BOTH progress (5) and details (15) atomically!
    await f.service.stopApplication(row1.id);
    expect(f.applications.getApplication(row1.id)?.state).toBe("submitted");
    expect(f.applications.getAttemptProgress(row1.id, 2)?.usage?.calls).toBe(5);
    expect(
      f.applications.getWork(row1.id)?.execution.applyUsageTotals?.calls,
    ).toBe(15);

    // Sub-check 4b: post-confirm rejection from executeApplicationFlow (provider error, !signal.aborted).
    {
      const fErr = await setup(1);
      const guardsErr = createSendGuards(fErr.jobs);
      fErr.deps.authorityRepository = guardsErr;
      fErr.seed.settings.applicationAutomationMode = "autonomous_submit";
      let rejectFlow!: (error: Error) => void;
      fErr.execute.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFlow = reject;
          }),
      );
      fErr.applications.applyJobs(
        { selection: { ids: fErr.ids } },
        "autonomous_submit",
      );
      const rowE1 = fErr.applications.claimNext()!;
      fErr.applications.saveWork(rowE1.id, {
        attempt: 1,
        resumeArtifact: {
          id: "r_legacy_err_1",
          jobId: String(rowE1.jobId),
          source: "tailored_export",
          fileName: "legacy-err-1.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: path.resolve("legacy-err-1.pdf"),
          sha256: "55".repeat(32),
          approvedAt: at,
        },
        execution: ApplyExecutionResultSchema.parse({
          ...ready(),
          applyUsageTotals: {
            calls: 10,
            unreportedCalls: 0,
            inputTokens: 1_000,
            outputTokens: 100,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            preparationAttempts: 1,
          },
        }),
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Acme",
          pageUrl: "https://replica.test/jobs/0",
          answers: [],
          attachments: [],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        }),
        authorityEnvelopeId: "env_legacy_err_1",
        profileDigest: "digest-legacy-err-1",
      });
      fErr.applications.finishPreparation({
        id: rowE1.id,
        attempt: 1,
        state: "failed",
        error: "Legacy attempt failed.",
      });
      await fErr.service.start();
      preparation.usageCalls = { calls: 3, inputTokens: 300, outputTokens: 30 };
      fErr.applications.applyJobs(
        { selection: { ids: fErr.ids } },
        "autonomous_submit",
      );
      await vi.waitFor(() => expect(fErr.execute).toHaveBeenCalledTimes(1));

      const sent = await preparation.recordSendOutcome!({
        sendCallId: "provider_err_after_confirm",
        outcome: "confirmed",
        evidence: "Confirmed.",
        pageUrl: "https://replica.test/jobs/0",
      });
      expect(sent.recorded).toBe(true);
      expect(
        fErr.applications.getWork(rowE1.id)?.execution.applyUsageTotals?.calls,
      ).toBe(13);

      // Post-confirm turn fails with a provider error before onProgress runs.
      preparation.usageCalls = { calls: 5, inputTokens: 600, outputTokens: 60 };
      rejectFlow(new Error("Provider 503 after confirmation"));
      await vi.waitFor(() =>
        expect(fErr.applications.getApplication(rowE1.id)?.state).toBe(
          "submitted",
        ),
      );
      expect(
        fErr.applications.getAttemptProgress(rowE1.id, 2)?.usage?.calls,
      ).toBe(5);
      expect(
        fErr.applications.getWork(rowE1.id)?.execution.applyUsageTotals?.calls,
      ).toBe(15);
    }

    // Sub-check 4c: if the VERY FIRST confirmed-details transaction rolls back,
    // stopping the row retries BOTH application_attempt_progress and
    // application_details atomically in finally (never leaving details unwritten).
    {
      const fFirst = await setup(1);
      const guardsFirst = createSendGuards(fFirst.jobs);
      fFirst.deps.authorityRepository = guardsFirst;
      fFirst.seed.settings.applicationAutomationMode = "autonomous_submit";
      fFirst.applications.applyJobs(
        { selection: { ids: fFirst.ids } },
        "autonomous_submit",
      );
      const rowF1 = fFirst.applications.claimNext()!;
      fFirst.applications.saveWork(rowF1.id, {
        attempt: 1,
        resumeArtifact: {
          id: "r_legacy_first_1",
          jobId: String(rowF1.jobId),
          source: "tailored_export",
          fileName: "legacy-first-1.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: path.resolve("legacy-first-1.pdf"),
          sha256: "88".repeat(32),
          approvedAt: at,
        },
        execution: ApplyExecutionResultSchema.parse({
          ...ready(),
          applyUsageTotals: {
            calls: 10,
            unreportedCalls: 0,
            inputTokens: 1_000,
            outputTokens: 100,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            preparationAttempts: 1,
          },
        }),
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Acme",
          pageUrl: "https://replica.test/jobs/0",
          answers: [],
          attachments: [],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        }),
        authorityEnvelopeId: "env_legacy_first_1",
        profileDigest: "digest-legacy-first-1",
      });
      fFirst.applications.finishPreparation({
        id: rowF1.id,
        attempt: 1,
        state: "failed",
        error: "Legacy attempt failed.",
      });
      await fFirst.service.start();
      preparation.usageCalls = { calls: 3, inputTokens: 300, outputTokens: 30 };
      fFirst.applications.applyJobs(
        { selection: { ids: fFirst.ids } },
        "autonomous_submit",
      );
      await vi.waitFor(() => expect(fFirst.execute).toHaveBeenCalledTimes(1));

      // Force the VERY FIRST persistConfirmedSubmissionDetails transaction to roll back.
      fFirst.jobs
        .sql(
          `CREATE TEMP TRIGGER fail_first_confirm_details BEFORE UPDATE ON application_details
           BEGIN SELECT RAISE(ABORT, 'simulated_first_confirm_failure'); END`,
        )
        .run();
      await expect(
        preparation.recordSendOutcome!({
          sendCallId: "first_write_rollback_send",
          outcome: "confirmed",
          evidence: "Confirmed.",
          pageUrl: "https://replica.test/jobs/0",
        }),
      ).rejects.toThrow(/simulated_first_confirm_failure/);
      fFirst.jobs.sql("DROP TRIGGER fail_first_confirm_details").run();
      expect(fFirst.applications.getAttemptProgress(rowF1.id, 2)).toBeNull();

      // Stopping transitions row state to 'stopped' before finally runs: finally
      // must retry BOTH progress (3) and submitted details (13) atomically!
      await fFirst.service.stopApplication(rowF1.id);
      expect(fFirst.applications.getApplication(rowF1.id)?.state).toBe(
        "submitted",
      );
      expect(
        fFirst.applications.getAttemptProgress(rowF1.id, 2)?.usage?.calls,
      ).toBe(3);
      expect(
        fFirst.applications.getWork(rowF1.id)?.execution.applyUsageTotals
          ?.calls,
      ).toBe(13);
    }

    // Sub-check 4d: when Attempt 2's confirmed receipt is already persisted and
    // a later confirmation for Attempt 1's older receipt rolls back, finally
    // declines Attempt 1's overwrite while STILL refreshing Attempt 2's details
    // atomically with progress in the same transaction (4 progress / 14 total).
    {
      const fOlder = await setup(1);
      const guardsOlder = createSendGuards(fOlder.jobs);
      fOlder.deps.authorityRepository = guardsOlder;
      fOlder.seed.settings.applicationAutomationMode = "autonomous_submit";
      fOlder.applications.applyJobs(
        { selection: { ids: fOlder.ids } },
        "autonomous_submit",
      );
      const rowO1 = fOlder.applications.claimNext()!;
      fOlder.applications.saveWork(rowO1.id, {
        attempt: 1,
        resumeArtifact: {
          id: "r_older_rollback_1",
          jobId: String(rowO1.jobId),
          source: "tailored_export",
          fileName: "older-rollback-1.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: path.resolve("older-rollback-1.pdf"),
          sha256: "91".repeat(32),
          approvedAt: at,
        },
        execution: ApplyExecutionResultSchema.parse({
          ...ready(),
          applyUsageTotals: {
            calls: 10,
            unreportedCalls: 0,
            inputTokens: 1_000,
            outputTokens: 100,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            preparationAttempts: 1,
          },
        }),
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Acme",
          pageUrl: "https://replica.test/jobs/0",
          answers: [],
          attachments: [],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        }),
        authorityEnvelopeId: "env_older_1",
        profileDigest: "digest-older-1",
      });
      const olderFailed = SubmissionOutcomeRecordSchema.parse({
        id: "out_older_rb_1",
        preflightId: "pre_older_rb_1",
        idempotencyKey: "send_older_rb_1",
        authorityEnvelopeId: "env_older_1",
        authorityRevision: 1,
        jobId: String(rowO1.jobId),
        applicationRecordId: `application_${rowO1.id}`,
        runId: `application_run_${rowO1.id}`,
        resultId: `application_${rowO1.id}_attempt_1`,
        outcome: "not_submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [],
        retry: { eligible: false, blockReason: "policy_decision" },
      });
      fOlder.jobs
        .sql(
          "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
        )
        .run(
          "sk_older_rb_1",
          olderFailed.idempotencyKey,
          olderFailed.preflightId,
          JSON.stringify({
            id: "sk_older_rb_1",
            idempotencyKey: olderFailed.idempotencyKey,
            preflightId: olderFailed.preflightId,
            authorityEnvelopeId: "env_older_1",
            authorityRevision: 1,
            jobId: String(rowO1.jobId),
            applicationRecordId: olderFailed.applicationRecordId,
            runId: olderFailed.runId,
            resultId: olderFailed.resultId,
            status: "resolved",
            outcome: "not_submitted",
            outcomeId: olderFailed.id,
            revision: 1,
            createdAt: at,
            updatedAt: at,
            armedAt: at,
            revokedAt: null,
          }),
        );
      fOlder.jobs
        .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
        .run(olderFailed.id, String(rowO1.jobId), JSON.stringify(olderFailed));
      fOlder.applications.finishPreparation({
        id: rowO1.id,
        attempt: 1,
        state: "failed",
        error: "Attempt 1 failed.",
      });

      await fOlder.service.start();
      preparation.usageCalls = { calls: 3, inputTokens: 300, outputTokens: 30 };
      fOlder.applications.applyJobs(
        { selection: { ids: fOlder.ids } },
        "autonomous_submit",
      );
      await vi.waitFor(() => expect(fOlder.execute).toHaveBeenCalledTimes(1));

      // Attempt 2 confirms and persists its submitted details (3 progress / 13 total).
      const newerConfirmed = await preparation.recordSendOutcome!({
        sendCallId: "send_newer_rb_2",
        outcome: "confirmed",
        evidence: "Attempt 2 confirmed.",
        pageUrl: "https://replica.test/jobs/0",
      });
      expect(newerConfirmed.recorded).toBe(true);
      expect(
        fOlder.applications.getWork(rowO1.id)?.execution.applyUsageTotals
          ?.calls,
      ).toBe(13);

      // Next turn confirms Attempt 1's older receipt, and its progress/details tx rolls back.
      preparation.usageCalls = { calls: 4, inputTokens: 450, outputTokens: 45 };
      fOlder.jobs
        .sql(
          `CREATE TEMP TRIGGER fail_older_progress BEFORE UPDATE ON application_attempt_progress
           BEGIN SELECT RAISE(ABORT, 'simulated_older_progress_rollback'); END`,
        )
        .run();
      await expect(
        preparation.recordSendOutcome!({
          sendCallId: "send_older_rb_1",
          outcome: "confirmed",
          evidence: "Older attempt email found.",
          pageUrl: "https://replica.test/jobs/0",
        }),
      ).rejects.toThrow(/simulated_older_progress_rollback/);
      fOlder.jobs.sql("DROP TRIGGER fail_older_progress").run();

      // Stopping runs finally: Attempt 1 overwrite is declined, AND Attempt 2's
      // already-committed details refresh atomically with progress (4 / 14)!
      await fOlder.service.stopApplication(rowO1.id);
      expect(fOlder.applications.getApplication(rowO1.id)?.state).toBe(
        "submitted",
      );
      expect(
        fOlder.applications.getAttemptProgress(rowO1.id, 2)?.usage?.calls,
      ).toBe(4);
      const finalOlderWork = fOlder.applications.getWork(rowO1.id);
      expect(finalOlderWork?.attempt).toBe(2);
      expect(finalOlderWork?.execution.applyUsageTotals?.calls).toBe(14);
    }

    // 5) Check uncertain send preserves the earlier receipt's original
    // snapshot/evidence destination instead of adopting the verification tab URL.
    {
      const fCheck = await setup(1);
      const guardsCheck = createSendGuards(fCheck.jobs);
      fCheck.deps.authorityRepository = guardsCheck;
      const originalAtsUrl = "https://ats.original-check.test/roles/55";
      const verificationOtherUrl = "https://portal.other-verify.test/status";

      fCheck.applications.applyJobs(
        { selection: { ids: fCheck.ids } },
        "autonomous_submit",
      );
      const rowC = fCheck.applications.claimNext()!;
      fCheck.applications.setResumeArtifact(
        rowC.id,
        1,
        {
          id: "r_check_dest_1",
          jobId: String(rowC.jobId),
          source: "tailored_export",
          fileName: "check-dest-1.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: path.resolve("check-dest-1.pdf"),
          sha256: "66".repeat(32),
          approvedAt: at,
        },
        "digest-check-1",
      );
      fCheck.applications.saveAttemptProgress(rowC.id, 1, {
        pageUrl: originalAtsUrl,
        step: { label: null, index: null, total: null },
        filledFields: ["Full Name"],
        uploadedFiles: [],
        sends: [
          {
            sendCallId: "send_check_dest_1",
            observation: {
              pageUrl: originalAtsUrl,
              headings: ["Apply"],
              step: { label: null, index: null, total: null },
              answeredFields: ["Full Name"],
              missingRequiredFields: [],
              invalidFields: [],
            },
            review: ApplicationReviewCardSchema.parse({
              siteLabel: "Acme",
              pageUrl: originalAtsUrl,
              answers: [],
              attachments: [],
              letter: null,
              waitingOnYou: [],
              preparedAt: at,
            }),
          },
        ],
      });
      const uncertainRec = SubmissionOutcomeRecordSchema.parse({
        id: "out_check_dest_1",
        preflightId: "pre_check_dest_1",
        idempotencyKey: "send_check_dest_1",
        authorityEnvelopeId: "env_check_dest_1",
        authorityRevision: 1,
        jobId: String(rowC.jobId),
        applicationRecordId: `application_${rowC.id}`,
        runId: `application_run_${rowC.id}`,
        resultId: `application_${rowC.id}_attempt_1`,
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [
          {
            id: "ev_check_dest_1",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://ats.original-check.test",
              safePath: "/roles/55",
            },
            artifactRefId: null,
            summary: "Uncertain submit.",
          },
        ],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      fCheck.jobs
        .sql(
          "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
        )
        .run(
          "sk_check_dest_1",
          uncertainRec.idempotencyKey,
          uncertainRec.preflightId,
          JSON.stringify({
            id: "sk_check_dest_1",
            idempotencyKey: uncertainRec.idempotencyKey,
            preflightId: uncertainRec.preflightId,
            authorityEnvelopeId: "env_check_dest_1",
            authorityRevision: 1,
            jobId: String(rowC.jobId),
            applicationRecordId: uncertainRec.applicationRecordId,
            runId: uncertainRec.runId,
            resultId: uncertainRec.resultId,
            status: "outcome_uncertain",
            outcome: "outcome_uncertain",
            outcomeId: uncertainRec.id,
            revision: 1,
            createdAt: at,
            updatedAt: at,
            armedAt: at,
            revokedAt: null,
          }),
        );
      fCheck.jobs
        .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
        .run(uncertainRec.id, String(rowC.jobId), JSON.stringify(uncertainRec));
      expect(
        fCheck.applications.followSendLedger(rowC.id, 1, uncertainRec),
      ).toBe(true);

      await fCheck.service.start();
      const checkPromise = fCheck.service.checkUncertainSend(rowC.id);
      await vi.waitFor(() => expect(fCheck.execute).toHaveBeenCalledTimes(1));
      const confirmedCheck = await preparation.recordSendOutcome!({
        sendCallId: "send_check_dest_1",
        outcome: "confirmed",
        evidence: "Verified application on status portal.",
        pageUrl: verificationOtherUrl,
      });
      expect(confirmedCheck.recorded).toBe(true);
      fCheck.releases.shift()!();
      await checkPromise;

      const checkedReceipt = fCheck.applications.getSubmissionReceipt(rowC.id)!;
      expect(checkedReceipt.evidence[0]?.destination).toEqual({
        origin: "https://ats.original-check.test",
        safePath: "/roles/55",
      });
      expect(fCheck.jobs.getJob(rowC.jobId)?.applyUrl).toBe(originalAtsUrl);
    }

    // 5b) Check uncertain send when uncertain receipt exists ONLY on the
    // application row (baseReceipt, no send_keys row): still preserves its
    // original destination instead of adopting the verification portal URL.
    {
      const fRowOnly = await setup(1);
      const guardsRowOnly = createSendGuards(fRowOnly.jobs);
      fRowOnly.deps.authorityRepository = guardsRowOnly;
      const rowOnlyAtsUrl = "https://ats.row-only-check.test/roles/77";
      const verifyPortalUrl = "https://portal.verify-row-only.test/status";

      fRowOnly.applications.applyJobs(
        { selection: { ids: fRowOnly.ids } },
        "autonomous_submit",
      );
      const rowR = fRowOnly.applications.claimNext()!;
      fRowOnly.applications.setResumeArtifact(
        rowR.id,
        1,
        {
          id: "r_row_only_1",
          jobId: String(rowR.jobId),
          source: "tailored_export",
          fileName: "row-only-1.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: path.resolve("row-only-1.pdf"),
          sha256: "77".repeat(32),
          approvedAt: at,
        },
        "digest-row-only-1",
      );
      const rowOnlyUncertain = SubmissionOutcomeRecordSchema.parse({
        id: "out_row_only_1",
        preflightId: "pre_row_only_1",
        idempotencyKey: "send_row_only_1",
        authorityEnvelopeId: "env_row_only_1",
        authorityRevision: 1,
        jobId: String(rowR.jobId),
        applicationRecordId: `application_${rowR.id}`,
        runId: `application_run_${rowR.id}`,
        resultId: `application_${rowR.id}_attempt_1`,
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [
          {
            id: "ev_row_only_1",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://ats.row-only-check.test",
              safePath: "/roles/77",
            },
            artifactRefId: null,
            summary: "Uncertain row-only submit.",
          },
        ],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      expect(
        fRowOnly.applications.followSendLedger(rowR.id, 1, rowOnlyUncertain),
      ).toBe(true);
      fRowOnly.jobs
        .sql("UPDATE applications SET state='needs_you' WHERE id=?")
        .run(rowR.id);

      await fRowOnly.service.start();
      const checkPromise = fRowOnly.service.checkUncertainSend(rowR.id);
      await vi.waitFor(() => expect(fRowOnly.execute).toHaveBeenCalledTimes(1));
      const confirmedRowOnly = await preparation.recordSendOutcome!({
        sendCallId: "send_row_only_1",
        outcome: "confirmed",
        evidence: "Verified on portal.",
        pageUrl: verifyPortalUrl,
      });
      expect(confirmedRowOnly.recorded).toBe(true);
      expect(fRowOnly.applications.getApplication(rowR.id)?.state).toBe(
        "submitted",
      );
      fRowOnly.releases.shift()!();
      await checkPromise;

      const rowOnlyReceipt = fRowOnly.applications.getSubmissionReceipt(
        rowR.id,
      )!;
      expect(rowOnlyReceipt.evidence[0]?.destination).toEqual({
        origin: "https://ats.row-only-check.test",
        safePath: "/roles/77",
      });
      expect(fRowOnly.jobs.getJob(rowR.jobId)?.applyUrl).toBe(rowOnlyAtsUrl);
    }
  }
});

it("opens a cross-board repost with the first run's confirmed receipt in its history", async () => {
  const f = await setup(2, 2);
  f.deps.authorityRepository = createSendGuards(f.jobs);
  preparation.notReadyToSend = true;
  f.jobs
    .sql("UPDATE jobs SET title=?, company=?, url=? WHERE id=?")
    .run("ENGINEER 0", "Replica LLC", "https://second.test/jobs/51", f.ids[1]!);
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const [first, second] = f.applications.forJobs(f.ids);
  expect(second).toMatchObject({ state: "queued", attempt: 0 });
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: "first-receipt",
      outcome: "confirmed",
      evidence: "Received the first application",
      pageUrl: "https://replica.test/jobs/0",
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const snapshot = await preparation.histories.at(-1)!("https://second.test");
  expect(snapshot.priorSiteSendOutcomes).toMatchObject([
    {
      applicationId: first!.id,
      outcome: "submitted",
      evidence: ["Received the first application"],
    },
  ]);
  expect(
    snapshot.history.applications.find((a) => a.id === first!.id),
  ).toMatchObject({
    state: "submitted",
    submissionOutcome: { outcome: "submitted" },
  });
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(second!.id)?.state).toBe("ready"),
  );
  expect(
    await f.deps.authorityRepository.listSubmissionOutcomeRecords(),
  ).toHaveLength(1);
});

it.each([
  { target: "same form", pageId: 17, actionId: 18, waits: true },
  { target: "same action", pageId: 18, actionId: 17, waits: true },
  { target: "different opening", pageId: 18, actionId: 18, waits: false },
])(
  "live presses on the $target wait for the first SQLite commit only on overlap",
  async ({ pageId, actionId, waits }) => {
    const f = await setup(2, 2);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    preparation.notReadyToSend = true;
    const form = (id: number, action: number) => {
      const page = { origin: "https://shared.test", safePath: `/forms/${id}` };
      const control = {
        identity: { ref: "submit", signature: "c".repeat(64) },
        ordinal: 0,
        kind: "button" as const,
        label: "Submit",
        formIndex: 0,
        action: { origin: page.origin, safePath: `/submit/${action}` },
      };
      return {
        identity: { id: `form_${id}`, revision: 1, digest: "a".repeat(64) },
        page,
        complete: true,
        controls: [control],
      };
    };
    const forms = [form(17, 17), form(pageId, actionId)];
    const observe = vi
      .fn()
      .mockResolvedValueOnce(forms[0])
      .mockResolvedValueOnce(forms[1]);
    const receiptsAtPress: number[] = [];
    const action = vi.fn<
      NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
    >(async () => {
      const observation = forms[receiptsAtPress.length]!;
      const { page } = observation;
      const control = observation.controls[0]!;
      receiptsAtPress.push(
        (await guards.listSubmissionOutcomeRecords()).length,
      );
      return {
        outcome: "submitted",
        reason: "employer_confirmation",
        observation,
        control,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: page,
          pageAfter: page,
          urlChanged: false,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [],
        },
        confirmation: {
          observedAt: new Date().toISOString(),
          destination: page,
          summary: "Received",
        },
      };
    });
    Object.assign(f.browser, {
      observeApplicationForm: observe,
      executeExactlyOneFinalAction: action,
    });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const commit = guards.commitSubmissionOutcome.bind(guards);
    const commits = vi
      .spyOn(guards, "commitSubmissionOutcome")
      .mockImplementationOnce(async (input) => {
        await hold;
        return commit(input);
      });
    await f.service.start();
    const open = async (index: number) => {
      f.applications.applyJobs(
        { selection: { ids: [f.ids[index]!] } },
        "autonomous_submit",
      );
      await vi.waitFor(() =>
        expect(f.execute).toHaveBeenCalledTimes(index + 1),
      );
      return preparation.submitApplication!;
    };
    const first = await open(0);
    const second = await open(1);
    const decision = {
      actionRef: "submit",
      actionLabel: "Submit",
      callId: "send",
    };
    const a = first(decision);
    await vi.waitFor(() => expect(commits).toHaveBeenCalledOnce());
    const b = second(decision);
    try {
      await vi.waitFor(() => expect(observe).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect(action).toHaveBeenCalledTimes(waits ? 1 : 2),
      );
    } finally {
      release();
    }
    expect((await Promise.all([a, b])).map((r) => r.outcome)).toEqual([
      "submitted",
      "submitted",
    ]);
    expect(receiptsAtPress).toEqual([0, waits ? 1 : 0]);
    for (const resolve of f.releases) resolve();
    await vi.waitFor(() =>
      expect(f.applications.forJobs(f.ids).map((r) => r.state)).toEqual([
        "submitted",
        "submitted",
      ]),
    );
  },
);

it("enforces user-editable per-employer 7-day pacing in live autonomous bulk waves, defers concurrent slots, and surfaces employerPacing facts", async () => {
  const f = await setup(4, 4);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  // Set user's per-employer pacing limit to 2 per 7 days.
  const baseReadInputs = f.deps.readInputs.bind(f.deps);
  f.deps.readInputs = async () => {
    const inputs = await baseReadInputs();
    return {
      ...inputs,
      settings: {
        ...inputs.settings,
        aiBehavior: {
          ...AiBehaviorPreferenceSchema.parse(inputs.settings.aiBehavior ?? {}),
          applying: {
            ...AiBehaviorPreferenceSchema.parse(
              inputs.settings.aiBehavior ?? {},
            ).applying,
            maxApplicationsPerEmployerPerWeek: 2,
          },
        },
      },
    };
  };
  await f.service.start();

  // Queue all 4 same-employer jobs as a bulk wave directly into the applications table
  // (simulating already-queued siblings before limit enforcement at run time).
  f.applications.applyJobs(
    { selection: { ids: f.ids }, bulk: true },
    "autonomous_submit",
  );
  // Concurrency is 4, but per-employer limit is 2: at most 2 concurrent autonomous runs start!
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(f.execute).toHaveBeenCalledTimes(2);
  expect(preparation.employerPacings[0]).toMatchObject({
    company: "Replica",
    maxApplicationsPerEmployerPerWeek: 2,
    submittedLast7Days: 0,
  });

  // Confirm both running sends.
  const running = f.applications
    .forJobs(f.ids)
    .filter((r) => r.state === "running");
  expect(running).toHaveLength(2);
  for (const row of running) {
    const at = new Date().toISOString();
    const submitted = SubmissionOutcomeRecordSchema.parse({
      id: `out_pacing_${row.id}`,
      preflightId: `pre_pacing_${row.id}`,
      idempotencyKey: `key_pacing_${row.id}`,
      authorityEnvelopeId: `env_pacing_${row.id}`,
      authorityRevision: 1,
      jobId: String(row.jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: `ev_pacing_${row.id}`,
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://replica.test",
            safePath: `/jobs/${row.jobId}`,
          },
          artifactRefId: null,
          summary: "Confirmed submission.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    f.applications.beginSubmission(row.id, row.attempt);
    f.applications.recordSubmission(row.id, row.attempt, submitted, null);
  }
  while (f.releases.length) f.releases.shift()!(ready());

  // Remaining 2 sibling queued jobs pause cleanly without opening a browser tab or calling execute!
  await vi.waitFor(() => {
    const states = f.applications.forJobs(f.ids).map((r) => r.state);
    expect(states.filter((s) => s === "submitted")).toHaveLength(2);
    expect(states.filter((s) => s === "stopped")).toHaveLength(2);
  });
  expect(f.execute).toHaveBeenCalledTimes(2);
  const stoppedRows = f.applications
    .forJobs(f.ids)
    .filter((r) => r.state === "stopped");
  expect(
    stoppedRows.every((r) => /per-employer pacing limit/i.test(r.error ?? "")),
  ).toBe(true);
});

it("records a durable site-level quota cooldown from siteQuotaReached and immediately pauses sibling queued jobs on that origin without opening tabs", async () => {
  const f = await setup(3, 1);
  const [quotaJob1, quotaJob2, otherSiteJob] = f.ids as [
    number,
    number,
    number,
  ];
  f.jobs
    .sql("UPDATE jobs SET company=?, url=?, apply_url=? WHERE id=?")
    .run(
      "StartupOne",
      "https://quota-board.example.test/jobs/1",
      "https://quota-board.example.test/jobs/1",
      quotaJob1,
    );
  f.jobs
    .sql("UPDATE jobs SET company=?, url=?, apply_url=? WHERE id=?")
    .run(
      "StartupTwo",
      "https://quota-board.example.test/jobs/2",
      "https://quota-board.example.test/jobs/2",
      quotaJob2,
    );
  f.jobs
    .sql("UPDATE jobs SET company=?, url=?, apply_url=? WHERE id=?")
    .run(
      "OtherCo",
      "https://other-board.example.test/jobs/3",
      "https://other-board.example.test/jobs/3",
      otherSiteJob,
    );

  preparation.notReadyToSend = true;
  preparation.siteQuotaReached = {
    origin: "https://quota-board.example.test",
    quote: "You have reached your weekly limit of 10 applications.",
    scope: "platform",
    resetKind: "observed_reset",
    resetHint: "Resets Monday",
    cooldownHours: 48,
  };
  await f.service.start();
  f.applications.applyJobs(
    { selection: { ids: [quotaJob1, quotaJob2, otherSiteJob] }, bulk: true },
    "autonomous_submit",
  );

  // Job 1 runs and reports siteQuotaReached.
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  expect(f.execute.mock.calls[0]?.[1].job.id).toBe(String(quotaJob1));
  preparation.siteQuotaReached = undefined;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "cancelled",
      summary: "Application not sent",
      detail: "You have reached your weekly limit of 10 applications.",
      siteQuotaReached: {
        origin: "https://quota-board.example.test",
        quote: "You have reached your weekly limit of 10 applications.",
        scope: "account",
        resetHint: "Resets Monday",
        cooldownHours: 48,
      },
    }),
  );

  // Job 2 on the same origin is paused immediately without calling execute; Job 3 on other origin runs!
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute.mock.calls[1]?.[1].job.id).toBe(String(otherSiteJob));
  const siblingRow = f.applications.forJobs([quotaJob2])[0]!;
  expect(siblingRow.state).toBe("stopped");
  expect(siblingRow.error).toContain("Paused by site application quota");
  expect(
    f.applications.getActiveSiteQuotaCooldown(
      "https://quota-board.example.test",
    ),
  ).toMatchObject({
    origin: "https://quota-board.example.test",
    quote: "You have reached your weekly limit of 10 applications.",
  });
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.forJobs([otherSiteJob])[0]?.state).toBe("ready"),
  );
});

it("pauses a concurrently claimed untouched Daily sibling on earlySiteCooldown with attempt=0 so Daily recovers it after cooldown expiry without replaying the attempted first job", async () => {
  const f = await setup(2, 2, { draft: { level: "light", approve: false } });
  const [quotaJob1, quotaJob2] = f.ids as [number, number];
  const origin = "https://quota-concurrent.example.test";
  f.jobs
    .sql("UPDATE jobs SET company=?, url=?, apply_url=? WHERE id=?")
    .run(
      "QuotaFirst",
      `${origin}/first/jobs/1`,
      `${origin}/first/apply/1`,
      quotaJob1,
    );
  f.jobs
    .sql("UPDATE jobs SET company=?, url=?, apply_url=? WHERE id=?")
    .run(
      "QuotaSibling",
      `${origin}/second/jobs/2`,
      `${origin}/second/apply/2`,
      quotaJob2,
    );
  f.jobs.setFit([
    { id: quotaJob1, score: 95, summary: "Fit", reasons: [], gaps: [] },
    { id: quotaJob2, score: 94, summary: "Fit", reasons: [], gaps: [] },
  ]);

  const daily = createDailyRunStore(f.jobs);
  const cycle = daily.startCycle({
    trigger: "scheduled",
    startedAtMs: Date.now(),
  });
  f.jobs
    .sql(
      "INSERT OR REPLACE INTO daily_run_shortlist (job_id, cycle_id) VALUES (?, ?), (?, ?)",
    )
    .run(quotaJob1, cycle.id, quotaJob2, cycle.id);

  // Hold the second concurrent worker inside readInputs() until job 1 records the site quota cooldown.
  const baseReadInputs = f.deps.readInputs.bind(f.deps);
  let heldSecondWorker = false;
  let releaseSecondRead!: () => void;
  const secondReadWaiting = new Promise<void>((resolve) => {
    releaseSecondRead = resolve;
  });
  f.deps.readInputs = async () => {
    const [first, second] = f.applications.forJobs([quotaJob1, quotaJob2]);
    if (
      first?.state === "running" &&
      second?.state === "running" &&
      !heldSecondWorker
    ) {
      heldSecondWorker = true;
      await secondReadWaiting;
    }
    return baseReadInputs();
  };

  preparation.notReadyToSend = true;
  preparation.siteQuotaReached = {
    origin,
    quote: "Maximum 1 application per 24 hours.",
    scope: "platform",
    resetKind: "observed_reset",
    resetHint: "Try again in 24 hours",
    cooldownHours: 24,
  };
  await f.service.start();
  f.applications.applyJobs(
    {
      selection: { ids: [quotaJob1, quotaJob2] },
      bulk: true,
      skipEmployersWithOpenNeedsYou: true,
      quietNeedsYou: true,
    },
    "autonomous_submit",
  );

  // Both workers were claimed concurrently, but job 2 is held before browser execution.
  await vi.waitFor(() => {
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(heldSecondWorker).toBe(true);
  });
  expect(f.execute.mock.calls[0]?.[1].job.id).toBe(String(quotaJob1));

  preparation.siteQuotaReached = undefined;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "cancelled",
      summary: "Application not sent",
      detail: "Maximum 1 application per 24 hours.",
      siteQuotaReached: {
        origin,
        quote: "Maximum 1 application per 24 hours.",
        scope: "site",
        resetHint: "Try again in 24 hours",
        cooldownHours: 24,
      },
    }),
  );

  await vi.waitFor(() =>
    expect(f.applications.getActiveSiteQuotaCooldown(origin)).not.toBeNull(),
  );
  releaseSecondRead();

  await vi.waitFor(() =>
    expect(f.applications.forJobs([quotaJob2])[0]?.state).toBe("stopped"),
  );
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(f.applications.forJobs([quotaJob1])[0]).toMatchObject({
    state: "stopped",
    attempt: 1,
  });
  expect(f.applications.forJobs([quotaJob2])[0]).toMatchObject({
    state: "stopped",
    attempt: 0,
  });
  expect(f.applications.forJobs([quotaJob2])[0]?.error).toContain(
    "Paused by site application quota",
  );

  // Only the untouched sibling enters Daily intake, gated until cooldown expiry.
  const candidates = daily.findEligibleFoundJobCandidatesForCycle({
    minFit: 70,
  });
  expect(candidates.map((c) => c.id)).toEqual([quotaJob2]);
  expect(
    daily.createCyclePreGate({ nowMs: Date.now() }).evaluate(candidates[0]!),
  ).toBe("site_quota_cooldown");
  expect(
    daily
      .createCyclePreGate({ nowMs: Date.now() + 25 * 3_600_000 })
      .evaluate(candidates[0]!),
  ).toBe("allow");
});

it("persists model-emitted Needs you fact links, groups across employers under Answer once, unlocks all waiting employers, and feeds Profile applicationFacts + global saved answers into later runs", async () => {
  const f = await setup(0, 1);
  const profileStore = createProfileStore(f.jobs);
  profileStore.replace(f.seed.profile);
  const baseReadInputs = f.deps.readInputs.bind(f.deps);
  f.deps.readInputs = async () => ({
    ...(await baseReadInputs()),
    profile: profileStore.read(),
  });

  const saved = f.jobs.saveFoundJobs({
    searchId: "needs-you-links",
    jobs: [
      {
        title: "Staff Engineer",
        company: "Acme Labs",
        location: "Remote",
        workModes: ["remote"],
        url: "https://acme-labs.example.test/jobs/1",
        applyUrl: "https://acme-labs.example.test/jobs/1/apply",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "ny-link-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Build distributed services.",
      },
      {
        title: "Principal Engineer",
        company: "Globex Systems",
        location: "Remote",
        workModes: ["remote"],
        url: "https://globex-sys.example.test/jobs/2",
        applyUrl: "https://globex-sys.example.test/jobs/2/apply",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "ny-link-2",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Lead backend architecture.",
      },
      {
        title: "Senior Platform Engineer",
        company: "Initech Cloud",
        location: "Remote",
        workModes: ["remote"],
        url: "https://initech-cloud.example.test/jobs/3",
        applyUrl: "https://initech-cloud.example.test/jobs/3/apply",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "ny-link-3",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Run cloud infra.",
      },
    ],
  });
  const [acmeJob, globexJob, initechJob] = saved.added;
  f.jobs.setStage(saved.added, "shortlisted");
  for (const jobId of saved.added) {
    f.resumes.setLevel(jobId, "original");
    const lease = f.resumes.startWritingLease(jobId, "original")!;
    f.resumes.finishWriting(jobId, null, lease);
  }

  preparation.notReadyToSend = true;
  await f.service.start();

  // Employer A pauses with model-emitted answerScope, profileTarget, and factKey.
  f.applications.applyJobs(
    { selection: { ids: [acmeJob!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "notice-acme",
          prompt: "What is your current notice period?",
          kind: "notice_period",
          answerControlType: "text",
          answerOptions: [],
          answerScope: "global",
          profileTarget: "applicationFacts.noticePeriod",
          factKey: "notice_period",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const taskA = f.applications.needsYou.list().rows[0]!;
  expect(taskA).toMatchObject({
    answerScope: "global",
    profileTarget: "applicationFacts.noticePeriod",
    factKey: "notice_period",
  });

  // Employer B sees taskA with its structured metadata in openNeedsYouQuestions,
  // and emits a linked question with different wording + sameAsTaskId + factKey.
  f.applications.applyJobs(
    { selection: { ids: [globexJob!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.openNeedsYouQuestions).toContainEqual(
    expect.objectContaining({
      id: taskA.id,
      answerScope: "global",
      profileTarget: "applicationFacts.noticePeriod",
      factKey: "notice_period",
    }),
  );
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "notice-globex",
          prompt: "How much notice do you need before starting?",
          kind: "notice_period",
          answerControlType: "text",
          answerOptions: [],
          answerScope: "global",
          factKey: "notice_period",
          sameAsTaskId: taskA.id,
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(2));

  // Triage groups both employers into ONE Answer once card unlocking 2 applications.
  const triage = f.applications.needsYou.triage();
  expect(triage.answerOnce).toHaveLength(1);
  expect(triage.answerOnce[0]).toMatchObject({
    unlocks: 2,
    waiting: 2,
    suggestedScope: "global",
    profileTarget: "applicationFacts.noticePeriod",
  });

  // Answering that ONE grouped card unlocks both employers, writes Profile,
  // and stores a global saved answer.
  const answered = f.applications.needsYou.answerGroup({
    taskIds: triage.answerOnce[0]!.taskIds,
    answer: "One month",
    answerScope: "global",
  });
  expect(answered).toMatchObject({
    resolved: 2,
    queued: 2,
    savedToProfile: true,
  });
  expect(profileStore.read().applicationFacts?.noticePeriod).toBe("One month");

  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  f.releases.shift()!(ready());
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(
      f.applications
        .forJobs([acmeJob!, globexJob!])
        .every((row) => row.state === "ready"),
    ).toBe(true),
  );

  // Employer C now immediately receives profile.applicationFacts.noticePeriod AND
  // the global saved answer without asking again.
  f.applications.applyJobs(
    { selection: { ids: [initechJob!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(5));
  const thirdRunInput = f.execute.mock.calls[4]![1];
  expect(thirdRunInput.profile.applicationFacts?.noticePeriod).toBe(
    "One month",
  );
  const thirdRunSaved = preparation.givenAnswers.at(-1) ?? [];
  expect(
    thirdRunSaved.some(
      (entry) =>
        entry.answer === "One month" && entry.context?.scope === "global",
    ),
  ).toBe(true);
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.forJobs([initechJob!])[0]?.state).toBe("ready"),
  );
  expect(f.applications.needsYou.list().total).toBe(0);
  expect(f.onError).not.toHaveBeenCalled();
});

it("links event travel mentioning entry visas across regions and keeps sponsorship and role decisions separate", async () => {
  const f = await setup(2, 1, {
    locations: ["Remote, Europe", "Remote, Asia"],
  });
  preparation.notReadyToSend = true;
  await f.service.start();
  const travel =
    "Can you travel twice a year to company events, including obtaining entry visas?";
  const offer = "Would you accept this role's schedule?";
  const kind = inferQuestionKind({
    kind: "checkbox",
    label: travel,
    groupLabel: "",
    placeholder: "",
  });
  const memory = f.applications.needsYou;
  for (const [i, job] of f.ids.entries()) {
    f.applications.applyJobs(
      { selection: { ids: [job] } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(i + 1));
    const existingQuestionId = preparation.openNeedsYouQuestions?.find(
      (task) => task.prompt === travel,
    )?.id;
    if (i) expect(existingQuestionId).toBeDefined();
    const field = {
      answerControlType: "boolean",
      detectedAt: new Date().toISOString(),
      answerScope: "employer",
    };
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({
        ...ready(),
        state: "paused",
        questions: [
          { ...field, id: "events", prompt: travel, kind, existingQuestionId },
          {
            ...field,
            id: "sponsor",
            prompt: "Do you require sponsorship here?",
            kind: "visa_sponsorship",
            eligibilityCountry: i ? "GB" : "DE",
          },
          {
            ...field,
            id: "offer",
            prompt: offer,
            roleSpecific: true,
          },
        ],
      }),
    );
    await vi.waitFor(() =>
      expect(f.applications.forJobs([job])[0]?.state).toBe("needs_you"),
    );
  }
  const cards = memory.list().rows;
  const events = cards.filter((card) => card.prompt === travel);
  expect(events).toHaveLength(1);
  expect(events[0]!.askReason?.eligibilityContext).toBeUndefined();
  expect(memory.details(events[0]!.id)?.applications).toHaveLength(2);
  expect(
    cards
      .flatMap((card) => card.askReason?.eligibilityContext?.country ?? [])
      .sort(),
  ).toEqual(["DE", "GB"]);
  const open = memory.openQuestions();
  expect(open.filter((card) => card.prompt === offer)).toMatchObject([
    { roleSpecific: true },
    { roleSpecific: true },
  ]);
  expect(open.find((card) => card.country === "DE")).toMatchObject({
    eligibilityKind: "visa_sponsorship",
    applications: [{ location: "Remote, Europe" }],
  });
  expect(
    memory.answer({ id: events[0]!.id, answer: "Yes", remember: false }),
  ).toMatchObject({
    resolved: true,
  });
  for (const row of f.applications.forJobs(f.ids))
    expect(memory.fieldAnswer(row.id, "events")?.answer).toBe("Yes");
  expect(memory.list().total).toBe(4);
  expect(f.onError).not.toHaveBeenCalled();
});

it("keeps country-specific work authorization questions country-scoped when persisting emitted Needs you links", async () => {
  const f = await setup(0, 1);
  const saved = f.jobs.saveFoundJobs({
    searchId: "country-scoped-auth",
    jobs: [
      {
        title: "Backend Engineer",
        company: "Berlin Tech",
        location: "Berlin, Germany",
        workModes: ["hybrid"],
        url: "https://berlin-tech.example.test/jobs/1",
        applyUrl: "https://berlin-tech.example.test/jobs/1/apply",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "country-auth-de",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Work in Berlin.",
      },
      {
        title: "Backend Engineer",
        company: "London Tech",
        location: "London, United Kingdom",
        workModes: ["hybrid"],
        url: "https://london-tech.example.test/jobs/2",
        applyUrl: "https://london-tech.example.test/jobs/2/apply",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "country-auth-gb",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Work in London.",
      },
    ],
  });
  const [deJob, gbJob] = saved.added;
  f.jobs.setStage(saved.added, "shortlisted");
  for (const jobId of saved.added) {
    f.resumes.setLevel(jobId, "original");
    const lease = f.resumes.startWritingLease(jobId, "original")!;
    f.resumes.finishWriting(jobId, null, lease);
  }

  preparation.notReadyToSend = true;
  await f.service.start();

  f.applications.applyJobs(
    { selection: { ids: [deJob!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "auth-de",
          prompt: "Are you legally authorized to work here?",
          kind: "work_authorization",
          answerControlType: "boolean",
          answerOptions: ["Yes", "No"],
          answerScope: "global",
          factKey: "work_authorization",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(1));
  const deTask = f.applications.needsYou.list().rows[0]!;
  expect(deTask.scope.country).toBe("DE");
  expect(deTask.askReason?.eligibilityContext).toMatchObject({
    kind: "work_authorization",
    country: "DE",
  });

  f.applications.applyJobs(
    { selection: { ids: [gbJob!] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(preparation.openNeedsYouQuestions).toContainEqual(
    expect.objectContaining({
      id: deTask.id,
      country: "DE",
      factKey: "work_authorization",
    }),
  );
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      questions: [
        {
          id: "auth-gb",
          prompt: "Are you legally authorized to work here?",
          kind: "work_authorization",
          answerControlType: "boolean",
          answerOptions: ["Yes", "No"],
          answerScope: "global",
          factKey: "work_authorization",
          sameAsTaskId: deTask.id,
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.applications.needsYou.list().total).toBe(2));

  // Germany and UK stay in TWO separate Answer once cards; answering Germany
  // continues only Germany and leaves UK open.
  const triage = f.applications.needsYou.triage();
  expect(triage.answerOnce).toHaveLength(2);
  const deResult = f.applications.needsYou.answerGroup({
    taskIds: [deTask.id],
    answer: "Yes",
    answerScope: "global",
    profileTarget: null,
  });
  expect(deResult).toMatchObject({ resolved: 1, queued: 1 });
  expect(f.applications.forJobs([gbJob!])[0]?.state).toBe("needs_you");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const [savedAnswer] = f.applications.needsYou.listAnswers({}).rows;
  const fact = {
    id: `form_answer_${savedAnswer!.id}`,
    answer: "Yes",
    context: { scope: "global", country: "DE" },
  };
  const given = preparation.givenAnswers
    .at(-1)
    ?.find((answer) => answer.id === fact.id);
  expect(given).toMatchObject(fact);
  expect(given?.context?.savedAt).toBeTypeOf("number");
  f.applications.needsYou.saveAnswer({ id: savedAnswer!.id, answer: "No" });
  const refreshed = await preparation.readAnswers!([]);
  expect(refreshed.find((answer) => answer.id === fact.id)).toMatchObject({
    ...fact,
    answer: "No",
  });
  const localAnswer = refreshed.find((answer) =>
    answer.id.startsWith("application_"),
  );
  expect(localAnswer).toMatchObject({
    answer: "Yes",
    context: { country: "DE" },
  });
  expect(localAnswer?.context?.savedAt).toBeTypeOf("number");
  expect(localAnswer?.applicationScope?.applicationRecordId).toBeTypeOf(
    "string",
  );
  expect(
    refreshed.find((answer) => answer.id === fact.id)?.context?.savedAt,
  ).toBeTypeOf("number");
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.forJobs([deJob!])[0]?.state).toBe("ready"),
  );
  expect(f.applications.forJobs([gbJob!])[0]?.state).toBe("needs_you");
  expect(f.onError).not.toHaveBeenCalled();
});

it("preserves attempt-1 review card, action checkpoints, and delayed send confirmation across a crash after setResumeArtifact before the next checkpoint", async () => {
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();
  preparation.answers = [
    {
      question: "Why Replica?",
      answer: "Great engineering team",
      source: "your profile",
      written: false,
      groundedIn: [],
    },
  ];
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const app1 = f.applications.listApplications().rows[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      checkpoints: [
        {
          id: "cp_filled_step_1",
          at: new Date().toISOString(),
          label: "Filled step 1",
          detail: "Completed initial profile answers",
          state: "paused",
          visualEvidence: [],
        },
      ],
      questions: [
        {
          id: "extra_q",
          prompt: "Preferred start date?",
          kind: "other",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app1.id)?.state).toBe("needs_you"),
  );
  // Attempt 2 starts, calls setResumeArtifact, then crashes before saveWork.
  f.execute.mockImplementationOnce(() =>
    Promise.reject(new Error("Simulated crash after setResumeArtifact")),
  );
  const task = f.applications.needsYou.list().rows[0]!;
  f.applications.needsYou.answer({
    id: task.id,
    answer: "Next month",
    remember: false,
  });
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app1.id)).toMatchObject({
      attempt: 2,
      state: "failed",
    }),
  );
  // Attempt 1's work (review card + action checkpoints) survived Attempt 2's setResumeArtifact!
  const workAfterCrash = f.applications.getWork(app1.id);
  expect(workAfterCrash?.attempt).toBe(1);
  expect(workAfterCrash?.reviewCard?.answers[0]?.answer).toBe(
    "Great engineering team",
  );
  expect(workAfterCrash?.execution.checkpoints[0]?.id).toBe("cp_filled_step_1");

  // Restart service and retry as Attempt 3: receives Attempt 1's replay + earlierActivity!
  f.service.stop();
  const restarted = createApplicationService(f.deps);
  cleanups.unshift(() => restarted.stop());
  await restarted.start();
  expect(restarted.retryPreparation(app1.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  expect(preparation.replays.at(-1)).toHaveProperty(
    "answers.0.answer",
    "Great engineering team",
  );
  expect(preparation.activities.at(-1)).toHaveProperty(
    "0.id",
    "cp_filled_step_1",
  );

  // Simulate delayed receipt confirming Attempt 1 while Attempt 3 is in flight, then restart.
  restarted.stop();
  f.releases.shift()!();
  const at = "2026-12-12T09:00:00.000Z";
  const delayedKey = `application_${app1.id}_attempt_1`;
  const delayedOutcome = SubmissionOutcomeRecordSchema.parse({
    id: "out_delayed_app1",
    preflightId: "pre_delayed_app1",
    idempotencyKey: delayedKey,
    authorityEnvelopeId: "env_delayed_app1",
    authorityRevision: 1,
    jobId: String(app1.jobId),
    applicationRecordId: `application_${app1.id}`,
    runId: `application_run_${app1.id}`,
    resultId: `application_${app1.id}_attempt_1`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_delayed_app1",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://replica.test",
          safePath: "/jobs/0/thanks",
        },
        artifactRefId: null,
        summary: "Delayed confirmation receipt for Attempt 1.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  f.jobs
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(
      delayedOutcome.id,
      delayedOutcome.jobId,
      JSON.stringify(delayedOutcome),
    );

  const restartedAfterReceipt = createApplicationService(f.deps);
  cleanups.unshift(() => restartedAfterReceipt.stop());
  await restartedAfterReceipt.start();
  expect(f.applications.getApplication(app1.id)?.state).toBe("submitted");
  // No duplicate execute after startup healed the delayed confirmation.
  expect(f.execute).toHaveBeenCalledTimes(3);
  const healedWork = f.applications.getWork(app1.id);
  expect(healedWork?.attempt).toBe(1);
  expect(healedWork?.execution.state).toBe("submitted");
  expect(healedWork?.execution.checkpoints[0]?.id).toBe("cp_filled_step_1");
  expect(healedWork?.reviewCard?.answers[0]?.answer).toBe(
    "Great engineering team",
  );
});

it("honors real retained form ownership across pre-transfer failures without sourceAttempt cutoffs, supports Open/Check/Stop, and still blocks superseded older tabs", async () => {
  const f = await setup(2);
  await f.service.start();
  const [job1, job2] = f.ids as [number, number];

  // App 1: Attempt 1 parks in needs_you with a live tab; Attempt 2 fails BEFORE
  // transferring the tab (authorizeSending throws in autonomous_submit).
  preparation.answers = [
    {
      question: "City",
      answer: "Berlin",
      source: "your profile",
      written: false,
      groundedIn: [],
    },
  ];
  f.applications.applyJobs({ selection: { ids: [job1] } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const app1 = f.applications.forJobs([job1])[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      checkpoints: [
        {
          id: "cp_app1_live",
          at: new Date().toISOString(),
          label: "Filled step 1",
          detail: "City filled",
          state: "paused",
          visualEvidence: [],
        },
      ],
      questions: [
        {
          id: "q_city_note",
          prompt: "Relocation note?",
          kind: "other",
          answerControlType: "text",
          detectedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app1.id)?.state).toBe("needs_you"),
  );

  let liveOwner = `application_${app1.id}_attempt_1`;
  const hasBinding = vi.fn((_source: string, key: string) =>
    Promise.resolve(key === liveOwner),
  );
  Object.assign(f.browser, {
    hasApplicationPageBinding: hasBinding,
  });
  f.browser.focusRetainedApplicationPage.mockImplementation(
    (_source: string, key: string) => Promise.resolve(key === liveOwner),
  );
  f.browser.transferApplicationPageBinding.mockImplementation(
    (_source: string, prev: string, next: string) => {
      if (prev !== liveOwner) return Promise.resolve(false);
      liveOwner = next;
      return Promise.resolve(true);
    },
  );
  f.browser.readApplicationPageBinding.mockResolvedValue({
    ...f.personPage,
    url: "https://replica.test/jobs/0/apply",
  });

  // Attempt 2 fails BEFORE reaching transferApplicationPageBinding.
  f.authorizeSending.mockRejectedValueOnce(new Error("Transient auth failure"));
  const qTask = f.applications.needsYou.list().rows[0]!;
  f.applications.needsYou.answer({
    id: qTask.id,
    answer: "Ready to relocate",
    remember: false,
  });
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app1.id)).toMatchObject({
      attempt: 2,
      state: "failed",
    }),
  );
  expect(liveOwner).toBe(`application_${app1.id}_attempt_1`);

  // Open finds and focuses Attempt 1's live retained tab instead of opening a duplicate tab.
  const opened = await f.service.open(app1.id);
  expect(opened).toEqual({ opened: true, retained: true });
  expect(f.browser.focusRetainedApplicationPage).toHaveBeenCalledWith(
    "target_site",
    `application_${app1.id}_attempt_1`,
  );
  expect(f.browser.openSession).not.toHaveBeenCalled();

  // Attempt 3 transfers Attempt 1's live tab (sourceAttempt=1 < row.attempt-1=2)
  // and keeps Attempt 1's reviewCard and action history intact!
  preparation.notReadyToSend = true;
  expect(f.service.retryPreparation(app1.id)).toBe(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.applications.getApplication(app1.id)?.attempt).toBe(3);
  expect(liveOwner).toBe(`application_${app1.id}_attempt_3`);
  expect(preparation.replays.at(-1)).toHaveProperty(
    "answers.0.answer",
    "Berlin",
  );
  expect(preparation.activities.at(-1)).toHaveProperty("0.id", "cp_app1_live");

  // Stop releases the live binding even if a later attempt failed pre-transfer.
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app1.id)?.state).toBe("ready"),
  );
  preparation.notReadyToSend = false;
  // Simulate Attempt 4 failing pre-transfer while Attempt 3 still owns liveOwner.
  f.authorizeSending.mockRejectedValueOnce(new Error("Auth blip 4"));
  expect(f.service.retryPreparation(app1.id)).toBe(true);
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app1.id)).toMatchObject({
      attempt: 4,
      state: "failed",
    }),
  );
  expect(liveOwner).toBe(`application_${app1.id}_attempt_3`);
  // Re-queue then Stop -> Stop must release Attempt 3's live tab too!
  f.browser.releaseApplicationPageBinding.mockClear();
  f.applications.applyJobs({ selection: { ids: [job1] } });
  // Immediately stop while queued/running.
  await f.service.stopApplication(app1.id);
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    `application_${app1.id}_attempt_3`,
  );

  // Safety invariant on App 2: if Attempt 2 committed its OWN non-failed work
  // (ready) while Attempt 1's older tab is still unexpectedly open, Attempt 3
  // MUST still refuse transfer with the safety error.
  f.browser.transferApplicationPageBinding.mockClear();
  f.applications.applyJobs({ selection: { ids: [job2] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const app2 = f.applications.forJobs([job2])[0]!;
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app2.id)?.state).toBe("ready"),
  );
  // Attempt 2 runs on a new page (no transfer) and also parks ready.
  liveOwner = "";
  f.applications.reprepareForReview(app2.id, 1, "Refill");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(4));
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app2.id)).toMatchObject({
      attempt: 2,
      state: "ready",
    }),
  );
  // Now Attempt 1's older tab is unexpectedly still alive while Attempt 2's tab is gone.
  liveOwner = `application_${app2.id}_attempt_1`;
  f.applications.reprepareForReview(app2.id, 2, "Refill again");
  await vi.waitFor(() =>
    expect(f.applications.getApplication(app2.id)).toMatchObject({
      attempt: 3,
      state: "failed",
    }),
  );
  expect(f.applications.getApplication(app2.id)?.error).toContain(
    "An earlier application page is still open and may have been sent",
  );
  expect(f.browser.transferApplicationPageBinding).not.toHaveBeenCalledWith(
    "target_site",
    `application_${app2.id}_attempt_1`,
    `application_${app2.id}_attempt_3`,
  );
});

it("canReclaimWaitingPage blocks reclamation on post-send verification, uncertain sends, and live blockers while allowing recoverable ready pages", async () => {
  const f = await setup(3);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();
  const [jobVerify, jobBlocker, jobReady] = f.ids as [number, number, number];

  // 1) Post-send email verification tab: paused in needs_you after awaiting_email_verification.
  f.applications.applyJobs(
    { selection: { ids: [jobVerify] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const verifyCall = f.execute.mock.calls[0]![1];
  const verifyRow = f.applications.forJobs([jobVerify])[0]!;
  await preparation.recordSendOutcome!({
    sendCallId: "verify_call_1",
    outcome: "waiting",
    evidence: "Enter the 6-digit code sent to your email.",
    pageUrl: "https://replica.test/jobs/0/verify",
  });
  const pausedVerifyResult = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    detail: "Waiting for verification code on open tab.",
  });
  f.releases.shift()!(pausedVerifyResult);
  await vi
    .waitFor(() =>
      expect(f.applications.getApplication(verifyRow.id)?.state).toBe(
        "running",
      ),
    )
    .catch(() => undefined);
  // Regardless of final waiting state, a tab with a waiting post-send outcome is NEVER reclaimable.
  expect(verifyCall.canReclaimWaitingPage?.(pausedVerifyResult)).toBe(false);

  // 2) Paused tab with a live site blocker (CAPTCHA): NEVER reclaimable.
  preparation.blocker = {
    code: "security_challenge",
    summary: "Solve CAPTCHA",
    detail: "Complete verification",
    requiresPerson: true,
    nextActionLabel: "Open page",
  };
  f.applications.applyJobs({ selection: { ids: [jobBlocker] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const blockerCall = f.execute.mock.calls[1]![1];
  const blockerRow = f.applications.forJobs([jobBlocker])[0]!;
  const blockerResult = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    blocker: {
      code: "requires_manual_review",
      summary: "Solve CAPTCHA",
      detail: "Complete verification",
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: "https://replica.test/jobs/1/apply",
    },
  });
  f.releases.shift()!(blockerResult);
  await vi.waitFor(() =>
    expect(f.applications.getApplication(blockerRow.id)?.state).toBe(
      "needs_you",
    ),
  );
  expect(blockerCall.canReclaimWaitingPage?.(blockerResult)).toBe(false);
  preparation.blocker = null;

  // 3) Inactive Ready form with durable reviewCard + PreparedApplicationSnapshot:
  // reclaimable to keep memory bounded, then immediately protected if an uncertain send occurs.
  preparation.answers = [
    {
      question: "Full name",
      answer: "Alex Synthetic",
      source: "your profile",
      written: false,
      groundedIn: [],
    },
  ];
  f.applications.applyJobs({ selection: { ids: [jobReady] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const readyCall = f.execute.mock.calls[2]![1];
  const readyRow = f.applications.forJobs([jobReady])[0]!;
  const readyResult = ready();
  // Before saveWork commits, reclamation is blocked.
  expect(readyCall.canReclaimWaitingPage?.(readyResult)).toBe(false);
  f.releases.shift()!(readyResult);
  await vi.waitFor(() =>
    expect(f.applications.getApplication(readyRow.id)?.state).toBe("ready"),
  );
  // Once durable work + snapshot are persisted, inactive ready form IS reclaimable.
  expect(readyCall.canReclaimWaitingPage?.(readyResult)).toBe(true);

  // The answers alone cannot restore a local wizard past its first page.
  const progress = vi.spyOn(f.applications, "getAttemptProgress").mockReturnValueOnce({
    pageUrl: readyCall.job.canonicalUrl,
    step: { label: "Review", index: 4, total: 4 },
    filledFields: ["Full name"],
    uploadedFiles: [],
  });
  expect(readyCall.canReclaimWaitingPage?.(readyResult)).toBe(false);
  progress.mockRestore();

  // If the row transitions to uncertain (e.g. person pressed Send on the site),
  // live reclamation check immediately flips to false.
  const uncertainReceipt = SubmissionOutcomeRecordSchema.parse({
    id: "person_press_ready_row",
    preflightId: "person_press_ready_row",
    idempotencyKey: "person_press_ready_row",
    authorityEnvelopeId: "person_press_ready_row",
    authorityRevision: 1,
    jobId: String(readyRow.jobId),
    applicationRecordId: `application_${readyRow.id}`,
    runId: `application_run_${readyRow.id}`,
    resultId: `application_${readyRow.id}_attempt_${readyRow.attempt}`,
    outcome: "outcome_uncertain",
    attemptedAt: new Date().toISOString(),
    verifiedAt: null,
    evidence: [],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  expect(
    f.applications.recordSubmission(
      readyRow.id,
      readyRow.attempt,
      uncertainReceipt,
    ),
  ).toBe(true);
  expect(readyCall.canReclaimWaitingPage?.(readyResult)).toBe(false);
});

it("an eligibility choice alone parks in Needs you as a choice card and its waiting tab stays reclaimable", async () => {
  // Live Batch 2 (#718): a run paused only for the eligibility choice. Its
  // tab must count as recoverable waiting work, not a live site step, and
  // no on-page access task may appear for it.
  const f = await setup(1);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();
  preparation.notReadyToSend = true;
  preparation.attachedField = null;
  preparation.answers = [
    {
      question: "Full name",
      answer: "Alex Synthetic",
      source: "your profile",
      written: false,
      groundedIn: [],
    },
  ];
  preparation.eligibilityConflictConfirmation = {
    kind: "work_authorization",
    requirement: "Must hold the right to work in Sweden.",
    applicantFact: "No Swedish work permit on the profile.",
  };
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const call = f.execute.mock.calls[0]![1];
  const row = f.applications.forJobs(f.ids)[0]!;
  const artifact = call.resumeArtifact;
  preparation.saveProgress!({
    pageUrl: call.job.canonicalUrl,
    step: { label: "Application", index: 1, total: 1 },
    filledFields: [],
    uploadedFiles: [
      {
        field: "Resume",
        fileName: artifact.fileName,
        documentId: `document_resume_${artifact.id}`,
      },
    ],
  });
  const pausedResult = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    summary: "Confirm applying despite eligibility requirement",
    nextActionLabel: "Confirm in Needs you",
    blocker: null,
  });
  f.releases.shift()!(pausedResult);
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("needs_you"),
  );
  expect(
    f.applications.needsYou.waitsOn(
      row.id,
      eligibilityConflictConfirmKey(row.id),
    ),
  ).toBe(true);
  expect(f.applications.getWork(row.id)?.reviewCard).toMatchObject({
    attachments: [{
      fileName: artifact.fileName,
      documentId: `document_resume_${artifact.id}`,
      savedSha256: f.pdfSha256,
    }],
    attachmentReceipt: { mode: "file_uploaded" },
  });
  const storedConfirm = f.applications.needsYou
    .list()
    .rows.find(
      (task) => task.key === eligibilityConflictConfirmKey(row.id),
    );
  expect(storedConfirm?.prompt).toBe(
    "Must hold the right to work in Sweden. No Swedish work permit on the profile. Apply anyway? Nestor will still answer the employer accurately.",
  );
  expect(storedConfirm?.prompt).not.toContain(" — ");
  expect(f.applications.needsYou.accessForApplication(row.id)).toEqual([]);
  expect(call.canReclaimWaitingPage?.(pausedResult)).toBe(true);
});

it.each(["closed", "retained", "failed"] as const)(
  "refills a lost question for review on explicit request with a %s page, keeping mode and unanswered facts",
  async (page) => {
    const f = await setup(1);
    const jobQuestion = f.ids[0]!;
    await f.service.start();
    preparation.notReadyToSend = true;
    preparation.answers = [
      {
        question: "Full name",
        answer: "Alex Synthetic",
        source: "your profile",
        written: false,
        groundedIn: [],
      },
    ];
    f.applications.applyJobs({ selection: { ids: [jobQuestion] } }, "autonomous_submit");
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    const questionRow = f.applications.forJobs([jobQuestion])[0]!;
    const questionPausedResult = ApplyExecutionResultSchema.parse({
      ...ready(),
      state: "paused",
      blocker: {
        code: "missing_candidate_answer",
        summary: "Need salary expectation",
        detail: "Need salary expectation",
        questionIds: ["q_salary"],
        sourceDebugEvidenceRefIds: [],
        url: "https://replica.test/jobs/0/apply",
      },
      questions: [
        {
          id: "q_salary",
          prompt: "Annual salary expectation",
          kind: "salary_expectation",
          isRequired: true,
          status: "detected",
          answerControlType: "text",
          answerOptions: [],
          detectedAt: new Date().toISOString(),
        },
      ],
    });
    f.releases.shift()!(questionPausedResult);
    await vi.waitFor(() =>
      expect(f.applications.getApplication(questionRow.id)?.state).toBe(
        "needs_you",
      ),
    );
    const { id } = questionRow;
    let { attempt } = questionRow;
    Object.assign(f.browser, {
      hasApplicationPageBinding: () => Promise.resolve(page === "retained"),
    });
    if (page === "failed") {
      // The browser stopped before writing any new work. The original answer
      // record and question are still linked to the last completed attempt.
      f.execute.mockRejectedValueOnce(new Error("The exact prepared application page is no longer open."));
      expect(f.service.refillForReview(id, attempt)).toBe(true);
      await vi.waitFor(() => expect(f.applications.getApplication(id)?.state).toBe("failed"));
      expect(f.applications.getWork(id)?.attempt).toBe(attempt);
      expect(f.service.refillForReview(id, attempt)).toBe(false);
      ++attempt;
    }
    f.authorizeSending.mockClear();
    f.browser.focusRetainedApplicationPage.mockResolvedValue(true);
    expect(f.service.refillForReview(id, attempt + 1)).toBe(false);
    expect(f.service.refillForReview(id, attempt)).toBe(true);
    expect(f.service.refillForReview(id, attempt)).toBe(false);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(page === "failed" ? 3 : 2));
    const refill = f.execute.mock.calls.at(-1)![1];
    expect(refill.startingUrl).toBe(f.applications.getWork(id)?.reviewCard?.pageUrl);
    expect(refill.reopenFromAddress ?? false).toBe(page !== "retained");
    expect(refill).toMatchObject({
      applyAutomationMode: "confirm_before_submit", mode: "prepare_only",
      submitAuthorized: false,
    });
    expect(refill.instructions?.join(" ")).toContain("Refill for review");
    expect(f.authorizeSending).not.toHaveBeenCalled();
    f.releases.shift()!(questionPausedResult);
    await vi.waitFor(() => expect(f.applications.getApplication(id)).toMatchObject({
      state: "needs_you", mode: "autonomous_submit", attempt: attempt + 1,
    }));
    expect(preparation.replays.at(-1)).toMatchObject({
      answers: [{ question: "Full name", answer: "Alex Synthetic" }],
    });
    expect(f.applications.isReviewRefill(id)).toBe(false);
    expect(f.applications.getSubmissionReceipt(id)).toBeNull();
    expect(f.browser.focusRetainedApplicationPage).toHaveBeenCalledWith(
      "target_site", `application_${id}_attempt_${attempt + 1}`,
    );
    expect(f.authorizeSending).not.toHaveBeenCalled();
    f.service.stop();
  },
);

it("allows reclaiming question-only missing_candidate_answer pauses and closes own-browser and settled non-waiting uncertain tabs immediately", async () => {
  const f = await setup(3);
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  await f.service.start();
  const [jobQuestion, jobOwnBrowser, jobUncertain] = f.ids as [
    number,
    number,
    number,
  ];

  // 1) Question-only Needs-you pause (blocker.code === "missing_candidate_answer"):
  // reclaimable once durable reviewCard/work commits.
  preparation.notReadyToSend = true;
  preparation.answers = [
    {
      question: "Full name",
      answer: "Alex Synthetic",
      source: "your profile",
      written: false,
      groundedIn: [],
    },
  ];
  f.applications.applyJobs({ selection: { ids: [jobQuestion] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
  const questionCall = f.execute.mock.calls[0]![1];
  const questionRow = f.applications.forJobs([jobQuestion])[0]!;
  const questionPausedResult = ApplyExecutionResultSchema.parse({
    ...ready(),
    state: "paused",
    blocker: {
      code: "missing_candidate_answer",
      summary: "Need salary expectation",
      detail: "Need salary expectation",
      questionIds: ["q_salary"],
      sourceDebugEvidenceRefIds: [],
      url: "https://replica.test/jobs/0/apply",
    },
    questions: [
      {
        id: "q_salary",
        prompt: "Annual salary expectation",
        kind: "salary_expectation",
        isRequired: true,
        status: "detected",
        answerControlType: "text",
        answerOptions: [],
        detectedAt: new Date().toISOString(),
      },
    ],
  });
  f.releases.shift()!(questionPausedResult);
  await vi.waitFor(() =>
    expect(f.applications.getApplication(questionRow.id)?.state).toBe(
      "needs_you",
    ),
  );
  expect(questionCall.canReclaimWaitingPage?.(questionPausedResult)).toBe(true);

  const resultId = questionCall.applicationPageBindingKey!;
  const getApplicationPageState = vi.fn<
    NonNullable<BrowserSessionRuntime["getApplicationPageState"]>
  >(() => Promise.resolve({ resultId, state: "reopenable", reason: null } as const));
  const reopenApplicationPage = vi.fn<
    NonNullable<BrowserSessionRuntime["reopenApplicationPage"]>
  >(() => Promise.resolve({ resultId, state: "open", reason: null } as const));
  Object.assign(f.browser, { getApplicationPageState, reopenApplicationPage });
  await expect(f.service.open(questionRow.id)).resolves.toEqual({
    opened: true, retained: true,
  });
  expect(reopenApplicationPage).toHaveBeenCalledExactlyOnceWith("target_site", resultId);
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(f.applications.getApplication(questionRow.id)).toMatchObject({
    state: "needs_you", attempt: questionRow.attempt,
  });
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();

  // An unsupported, mixed page can still be visited. Never pretend that
  // its saved answers or résumé were reinstated by visiting the address.
  getApplicationPageState.mockResolvedValueOnce({
    resultId, state: "needs_preparing", reason: "unsupported_form",
  });
  await expect(f.service.open(questionRow.id)).resolves.toEqual({
    opened: true, retained: false,
  });
  expect(f.browser.openSession).toHaveBeenCalledOnce();
  expect(reopenApplicationPage).toHaveBeenCalledOnce();
  expect(f.execute).toHaveBeenCalledOnce();

  // 2) Own-browser handoff (blocker.code === "browser_blocked"): closes dead embedded tab immediately.
  f.browser.releaseApplicationPageBinding.mockClear();
  preparation.blocker = {
    code: "browser_blocked",
    requiresPerson: true,
    summary: "Turnstile rejected embedded browser.",
    detail: "Finish in your own browser.",
    nextActionLabel: "Open in my browser",
  };
  preparation.finalUrl = "https://replica.test/jobs/1/apply";
  f.applications.applyJobs({ selection: { ids: [jobOwnBrowser] } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  const ownBrowserRow = f.applications.forJobs([jobOwnBrowser])[0]!;
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(ownBrowserRow.id)?.state).toBe(
      "blocked",
    ),
  );
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    `application_${ownBrowserRow.id}_attempt_${ownBrowserRow.attempt}`,
  );
  preparation.blocker = null;

  // 3) Settled non-waiting outcome_uncertain: closes its tab immediately.
  f.browser.releaseApplicationPageBinding.mockClear();
  f.applications.applyJobs(
    { selection: { ids: [jobUncertain] } },
    "autonomous_submit",
  );
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(3));
  const uncertainRow = f.applications.forJobs([jobUncertain])[0]!;
  await preparation.recordSendOutcome!({
    sendCallId: "uncertain_call_close_tab",
    outcome: "uncertain",
    evidence: "Application scheduled with optional video intro prompt.",
    pageUrl: "https://replica.test/jobs/2/apply",
  });
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.getApplication(uncertainRow.id)?.state).toBe(
      "uncertain",
    ),
  );
  expect(f.browser.releaseApplicationPageBinding).toHaveBeenCalledWith(
    "target_site",
    `application_${uncertainRow.id}_attempt_${uncertainRow.attempt}`,
  );
});

it("reopens a confirmation that only reported scheduled delivery, checks it without sending, and keeps every record across restarts; a scheduled interview stays confirmed", async () => {
  const f = await setup(2, 1, { onDisk: true });
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  const finalAction = vi.fn();
  Object.assign(f.browser, { executeExactlyOneFinalAction: finalAction });
  const report: Record<string, unknown> = {};
  const sendFacts = (jobs: ReturnType<typeof openJobStore>) => ({
    finalPresses: finalAction.mock.calls.length,
    sendAuthorizations: f.authorizeSending.mock.calls.length,
    armedMarkers: Number(
      (jobs.sql("SELECT COUNT(*) AS n FROM send_markers").get() as { n: number })
        .n,
    ),
    ledgerKeys: Number(
      (jobs.sql("SELECT COUNT(*) AS n FROM send_keys").get() as { n: number })
        .n,
    ),
    ledgerRecords: Number(
      (
        jobs.sql("SELECT COUNT(*) AS n FROM send_outcomes").get() as {
          n: number;
        }
      ).n,
    ),
  });
  const view = (
    applications: ReturnType<typeof createApplicationStore>,
    jobs: ReturnType<typeof openJobStore>,
    id: number,
  ) => {
    const row = applications.getApplication(id)!;
    const tracker = jobs
      .sql("SELECT status, applied_at FROM tracker WHERE job_id = ?")
      .get(row.jobId) as { status: string; applied_at: number | null };
    return {
      state: row.state,
      submittedAt: row.submittedAt,
      tracker: tracker.status,
      receipt: applications.getSubmissionReceipt(id)?.outcome ?? null,
      history: applications
        .getSendHistory(id)
        .map((record) => ({
          outcome: record.outcome,
          reason: record.browserAction?.reason ?? null,
          verifiedAt: record.verifiedAt,
          evidence: record.evidence.map((entry) => entry.summary),
        })),
    };
  };

  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  const delivery =
    "After pressing Send application the dialog closed and the job page showed “Application scheduled” with an “Undo · 5:00” control and the banner “Your application will be sent in a few minutes.”";
  const interview =
    "After pressing Submit the page said “Thanks, we received your application” and offered a scheduled interview slot for this role on Dec 18.";
  for (const [index, evidence] of [delivery, interview].entries()) {
    await vi.waitFor(() =>
      expect(f.execute).toHaveBeenCalledTimes(index + 1),
    );
    expect(
      await preparation.recordSendOutcome!({
        sendCallId: `call-${index}`,
        inferSendCallId: true,
        outcome: "confirmed",
        evidence,
        pageUrl: `https://replica.test/jobs/${index}`,
      }),
    ).toMatchObject({ recorded: true });
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.forJobs([f.ids[index]!])[0]?.state).toBe(
        "submitted",
      ),
    );
  }
  const [scheduled, interviewed] = f.ids.map(
    (jobId) => f.applications.forJobs([jobId])[0]!,
  );
  const before = sendFacts(f.jobs);
  report.afterRun = {
    sends: before,
    scheduledDelivery: view(f.applications, f.jobs, scheduled!.id),
    scheduledInterview: view(f.applications, f.jobs, interviewed!.id),
  };

  // The person doubts the scheduled delivery and reopens it. Nothing sends.
  const reopened = await reopenConfirmedSend({
    applications: f.applications,
    repository: guards,
    id: scheduled!.id,
    note: "The site only said Application scheduled.",
  });
  expect(reopened).toMatchObject({
    reopened: true,
    outcome: { outcome: "outcome_uncertain" },
  });
  // Reopening twice, or reopening an unconfirmed send, changes nothing.
  expect(
    await reopenConfirmedSend({
      applications: f.applications,
      repository: guards,
      id: scheduled!.id,
    }),
  ).toEqual({ reopened: false, reason: "not_confirmed" });
  expect(view(f.applications, f.jobs, scheduled!.id)).toMatchObject({
    state: "uncertain",
    submittedAt: null,
    tracker: "applying",
    receipt: "outcome_uncertain",
  });
  expect(f.applications.getSendReview(scheduled!.id)?.uncertainCount).toBe(1);
  expect(view(f.applications, f.jobs, interviewed!.id)).toMatchObject({
    state: "submitted",
    tracker: "applied",
    receipt: "submitted",
  });
  report.afterReopen = {
    sends: sendFacts(f.jobs),
    scheduledDelivery: view(f.applications, f.jobs, scheduled!.id),
    scheduledInterview: view(f.applications, f.jobs, interviewed!.id),
  };

  // Restart: the reopened state and both records come back from disk.
  f.service.stop();
  f.jobs.close();
  const restart = () => {
    const jobs = openJobStore(f.dbPath);
    const applications = createApplicationStore(jobs);
    const authorityRepository = createSendGuards(jobs);
    const service = createApplicationService({
      ...f.deps,
      jobs,
      applications,
      authorityRepository,
    });
    cleanups.unshift(() => {
      service.stop();
      try {
        jobs.close();
      } catch {
        // Closed by the test.
      }
    });
    return { jobs, applications, service };
  };
  const first = restart();
  await first.service.start();
  expect(view(first.applications, first.jobs, scheduled!.id)).toEqual(
    (report.afterReopen as { scheduledDelivery: unknown }).scheduledDelivery,
  );
  expect(
    first.applications.getSendHistory(scheduled!.id).map((r) => r.outcome),
  ).toEqual(["submitted", "outcome_uncertain"]);
  report.afterFirstRestart = {
    sends: sendFacts(first.jobs),
    scheduledDelivery: view(first.applications, first.jobs, scheduled!.id),
    scheduledInterview: view(first.applications, first.jobs, interviewed!.id),
  };

  // A verification-only check sees what was recorded and why it reopened.
  const executions = f.execute.mock.calls.length;
  const check = first.service.checkUncertainSend(scheduled!.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledTimes(executions + 1),
  );
  const checkInput = f.execute.mock.calls.at(-1)![1];
  expect(checkInput).toMatchObject({
    mode: "prepare_only",
    submitAuthorized: false,
  });
  const ledgerLine = (checkInput.instructions ?? []).find((line) =>
    line.startsWith("Send ledger:"),
  )!;
  expect(ledgerLine).toContain("Application scheduled");
  expect(ledgerLine).toContain("The person reopened this send for checking");
  expect(ledgerLine).toContain("The site only said Application scheduled.");
  expect(checkInput.instructions).toContain(UNCERTAIN_SEND_CHECK_INSTRUCTION);
  expect(UNCERTAIN_SEND_CHECK_INSTRUCTION).toContain(
    "A scheduled interview, assessment or review for this role",
  );
  const refused = await preparation.submitApplication!({
    callId: "never",
    actionRef: "submit",
    actionLabel: "Send application",
  });
  expect(refused.outcome).toBeNull();
  const receiptKey = first.applications.getSubmissionReceipt(scheduled!.id)!
    .idempotencyKey;
  expect(
    await preparation.recordSendOutcome!({
      sendCallId: receiptKey,
      outcome: "confirmed",
      evidence:
        "The site's Applied list now shows this posting as Sent on Dec 12, and a confirmation email for this role is in the inbox.",
      pageUrl: "https://replica.test/applied",
    }),
  ).toMatchObject({ recorded: true });
  f.releases.shift()!();
  expect(await check).toMatchObject({
    checked: true,
    state: "submitted",
    outcome: "submitted",
  });
  first.service.stop();
  first.jobs.close();

  // Second restart: all three records, the original evidence included.
  const second = restart();
  await second.service.start();
  const settled = view(second.applications, second.jobs, scheduled!.id);
  expect(settled).toMatchObject({
    state: "submitted",
    tracker: "applied",
    receipt: "submitted",
  });
  expect(settled.history.map((r) => r.outcome)).toEqual([
    "submitted",
    "outcome_uncertain",
    "submitted",
  ]);
  expect(settled.history[0]!.evidence[0]).toBe(delivery);
  const after = sendFacts(second.jobs);
  expect(after).toEqual({
    ...before,
    ledgerRecords: before.ledgerRecords + 2,
  });
  expect(finalAction).not.toHaveBeenCalled();
  report.afterCheckAndSecondRestart = {
    sends: after,
    scheduledDelivery: settled,
    scheduledInterview: view(second.applications, second.jobs, interviewed!.id),
  };
  if (process.env.NESTOR_RECEIPT_SCENARIO_REPORT)
    await writeFile(
      process.env.NESTOR_RECEIPT_SCENARIO_REPORT,
      `${JSON.stringify(report, null, 2)}\n`,
    );
});

// Stop reasons, the model's own finish after a not-sent record, and send
// calls refused before any press (synthetic replica postings only).
const stopScenarioReport: Record<string, unknown> = {};
async function writeStopScenarioReport() {
  if (process.env.NESTOR_STOP_SCENARIO_REPORT)
    await writeFile(
      process.env.NESTOR_STOP_SCENARIO_REPORT,
      `${JSON.stringify(stopScenarioReport, null, 2)}\n`,
    );
}

function restartedService(f: Awaited<ReturnType<typeof setup>>) {
  f.service.stop();
  f.jobs.close();
  const jobs = openJobStore(f.dbPath);
  const applications = createApplicationStore(jobs);
  const authorityRepository = createSendGuards(jobs);
  const service = createApplicationService({
    ...f.deps,
    jobs,
    applications,
    authorityRepository,
  });
  cleanups.unshift(() => {
    service.stop();
    jobs.close();
  });
  return { jobs, applications, authorityRepository, service };
}

it("a person's Stop records who stopped it, and the next start keeps that reason instead of an unrecorded one", async () => {
  const f = await setup(2, undefined, { onDisk: true });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalled());
  const [running, queued] = f.applications.forJobs(f.ids);
  expect(await f.service.stopApplication(running!.id, "person")).toBe(true);
  expect(await f.service.stopApplication(queued!.id, "assistant")).toBe(true);
  // The aborted run settles nothing over the person's stop.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const before = [running, queued].map((row) =>
    f.applications.getApplication(row!.id),
  );
  expect(before.map((row) => [row?.state, row?.error])).toEqual([
    ["stopped", APPLICATION_STOP_REASONS.person],
    ["stopped", APPLICATION_STOP_REASONS.assistant],
  ]);
  const restarted = restartedService(f);
  await restarted.service.start();
  const after = [running, queued].map((row) =>
    restarted.applications.getApplication(row!.id),
  );
  expect(after.map((row) => [row?.state, row?.error])).toEqual(
    before.map((row) => [row?.state, row?.error]),
  );
  stopScenarioReport.personStop = {
    beforeRestart: before.map((row) => ({
      state: row?.state,
      error: row?.error,
    })),
    afterRestart: after.map((row) => ({
      state: row?.state,
      error: row?.error,
    })),
  };
  await writeStopScenarioReport();
});

it.each([
  {
    name: "already applied",
    sendOutcome: "failed" as const,
    finish: {
      state: "cancelled" as const,
      detail: "Your application was already received on Nov 28.",
      alreadyApplied: {
        evidence: "Your application was already received on Nov 28.",
        appliedDate: "Nov 28",
      },
    },
    expected: {
      state: "skipped",
      error: "Your application was already received on Nov 28.",
      receipt: "not_submitted",
    },
  },
  {
    name: "model skip reason",
    sendOutcome: "failed" as const,
    finish: {
      state: "cancelled" as const,
      detail: "Not sent: this posting was already sent as application 35.",
      skipReason: "Not sent: this posting was already sent as application 35.",
    },
    expected: {
      state: "skipped",
      error: "Not sent: this posting was already sent as application 35.",
      receipt: "not_submitted",
    },
  },
  {
    name: "closed posting",
    sendOutcome: "failed" as const,
    finish: {
      state: "failed" as const,
      detail: "The employer says this posting is closed.",
      blocker: {
        code: "application_closed" as const,
        summary: "Posting closed",
        detail: "Applications are closed.",
        userActionKind: null,
        questionIds: [],
        sourceDebugEvidenceRefIds: [],
        url: "https://replica.test/closed",
      },
    },
    expected: {
      state: "closed",
      error: "The employer says this posting is closed.",
      receipt: "not_submitted",
    },
  },
  {
    name: "already applied after an uncertain send",
    sendOutcome: "uncertain" as const,
    finish: {
      state: "cancelled" as const,
      detail: "The portal lists an earlier application.",
      alreadyApplied: { evidence: "The portal lists an earlier application." },
    },
    // The unsettled send keeps precedence; the model's note never makes it sent.
    expected: { state: "uncertain", error: null, receipt: "outcome_uncertain" },
  },
])(
  "the model's finish after a $sendOutcome send ($name) survives finalization and a restart",
  async ({ name, sendOutcome, finish, expected }) => {
    const f = await setup(1, undefined, { onDisk: true });
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    preparation.notReadyToSend = true;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const row = f.applications.listApplications().rows[0]!;
    expect(
      await preparation.recordSendOutcome!({
        sendCallId: "prior-application-send",
        outcome: sendOutcome,
        evidence: "The site answered: an application already exists.",
        pageUrl: "https://replica.test/apply",
      }),
    ).toMatchObject({ recorded: true });
    f.releases.shift()!({ ...ready(), ...finish });
    const view = (store: typeof f.applications) => {
      const current = store.listApplications().rows[0]!;
      return {
        state: current.state,
        error: current.error,
        receipt: store.getSubmissionReceipt(row.id)?.outcome ?? null,
      };
    };
    await vi.waitFor(() =>
      expect(view(f.applications).state).toBe(expected.state),
    );
    expect(view(f.applications)).toEqual(expected);
    const ledger = await guards.listSubmissionOutcomeRecords();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.evidence[0]?.summary).toBe(
      "The site answered: an application already exists.",
    );
    const restarted = restartedService(f);
    await restarted.service.start();
    expect(view(restarted.applications)).toEqual(expected);
    expect(
      await restarted.authorityRepository.listSubmissionOutcomeRecords(),
    ).toHaveLength(1);
    stopScenarioReport[`finish:${name}`] = view(restarted.applications);
    await writeStopScenarioReport();
  },
);

it("send calls refused before any press, refused by Nestor's own page read, and pressed are recorded apart and explained", async () => {
  const f = await setup(1, undefined, { onDisk: true });
  const guards = createSendGuards(f.jobs);
  f.deps.authorityRepository = guards;
  preparation.notReadyToSend = true;
  const observedBeforeSend = {
    pageUrl: "https://replica.test/jobs/0",
    headings: ["Apply for this job"],
    step: { label: null, index: null, total: null },
    answeredFields: ["Country"],
    missingRequiredFields: [],
    invalidFields: [],
  };
  const beforeSend = {
    observation: observedBeforeSend,
    review: {
      reviewFilled: [
        {
          ref: "c0",
          label: "Country",
          questionKind: "other" as const,
          at: "2026-12-13T12:00:00.000Z",
          answer: {
            kind: "other" as const,
            value: "Kosovo",
            sourceId: "profile.0",
            sourceKind: "profile" as const,
            provenanceLabel: "your profile",
            groundedIn: [],
          },
        },
      ],
      reviewAttachments: [],
    },
  };
  const control = {
    identity: { ref: "submit", signature: "c".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit",
    formIndex: -1,
    action: { origin: "https://replica.test", safePath: "/jobs/0" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "a".repeat(64) },
    page: { origin: "https://replica.test", safePath: "/jobs/0" },
    complete: true,
    controls: [control],
  };
  const facts = (issued: boolean) => ({
    actionAttempted: issued,
    actionIssued: issued,
    actionCompleted: issued,
    pageBefore: observation.page,
    pageAfter: observation.page,
    urlChanged: false,
    requestsObservedDuringAction: 0,
    requestsAfterClick: [],
  });
  // The first call's control is gone before the ledger is touched; the
  // second reaches the ledger but Nestor cannot read the page to press; the
  // third presses and the site does not confirm.
  const observe = vi
    .fn()
    .mockResolvedValueOnce({ ...observation, controls: [] })
    .mockResolvedValue(observation);
  const action = vi
    .fn<NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>>()
    .mockResolvedValueOnce({
      outcome: "not_submitted",
      reason: "observation_failed",
      observation: null,
      control: null,
      facts: facts(false),
    })
    .mockResolvedValueOnce({
      outcome: "outcome_uncertain",
      reason: "action_issued",
      observation,
      control,
      facts: facts(true),
    });
  Object.assign(f.browser, {
    observeApplicationForm: observe,
    executeExactlyOneFinalAction: action,
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } }, "autonomous_submit");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  const row = f.applications.listApplications().rows[0]!;
  const send = (callId: string) =>
    preparation.submitApplication!(
      { callId, actionRef: "submit", actionLabel: "Submit" },
      beforeSend,
    );
  const stale = await send("stale-control");
  const unread = await send("page-unread");
  const pressed = await send("pressed");
  expect(stale.outcome).toBeNull();
  expect(stale.content).toContain("No press was issued for this call");
  expect(unread.outcome).toBe("not_submitted");
  expect(unread.content).toContain(
    "could not read the page just before the press",
  );
  expect(unread.content).toContain("Nestor's failure");
  expect(unread.content).toContain("No press was issued on the page");
  expect(pressed.outcome).toBe("outcome_uncertain");
  expect(action).toHaveBeenCalledTimes(2);
  const ledger = await guards.listSubmissionOutcomeRecords();
  expect(ledger.map((record) => record.outcome).sort()).toEqual([
    "not_submitted",
    "outcome_uncertain",
  ]);
  const presses = (progress: ApplicationAttemptProgress | null | undefined) =>
    (progress?.sends ?? []).map(({ sendCallId, press }) => ({
      sendCallId: sendCallId.replace(/^model_send_application_\d+_/u, ""),
      issued: press?.issued,
      outcome: press?.outcome ?? null,
      reason: press?.reason ?? null,
    }));
  const expected = [
    {
      sendCallId: "stale-control",
      issued: false,
      outcome: null,
      reason: "immediate_recheck_failed",
    },
    {
      sendCallId: "page-unread",
      issued: false,
      outcome: "not_submitted",
      reason: "observation_failed",
    },
    {
      sendCallId: "pressed",
      issued: true,
      outcome: "outcome_uncertain",
      reason: "action_issued",
    },
  ];
  expect(
    presses(f.applications.getAttemptProgress(row.id, row.attempt)),
  ).toEqual(expected);
  f.releases.shift()!();
  await vi.waitFor(() =>
    expect(f.applications.getApplication(row.id)?.state).toBe("uncertain"),
  );
  const restarted = restartedService(f);
  await restarted.service.start();
  const persisted = restarted.applications.getAttemptProgress(
    row.id,
    row.attempt,
  );
  expect(presses(persisted)).toEqual(expected);
  expect(
    persisted?.sends?.find(
      ({ press }) => press?.reason === "observation_failed",
    )?.press?.explanation,
  ).toContain("This was Nestor's failure");
  stopScenarioReport.sendCalls = {
    modelToldAfterStaleControl: stale.content,
    modelToldAfterPageUnread: unread.content.split(
      " Inspect the current page",
    )[0],
    ledgerRecords: ledger.length,
    progressSendsAfterRestart: persisted?.sends?.map(
      ({ sendCallId, press }) => ({
        sendCallId,
        press,
      }),
    ),
  };
  await writeStopScenarioReport();
});

// Connectivity loss before any send (ADR 0079: our failures are retried, not
// handed to the person; a possible send is never prepared again by our code).
// The desktop wires `connectivity` to Electron's net.isOnline(), the reading
// Chromium uses when a page load fails with ERR_INTERNET_DISCONNECTED.
describe("connectivity lost before any send", () => {
  const unreachable = () =>
    ApplyExecutionResultSchema.parse({
      state: "failed",
      summary: "Job Finder could not open the application page",
      detail:
        "The dedicated browser could not load this employer page, so preparation stopped before the page opened. Nothing was filled, attached, or submitted.",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Retry preparation",
      blocker: {
        code: "application_page_unreachable",
        summary: "Job Finder could not open the application page.",
      },
    });
  const network = (initiallyOnline: boolean) => {
    let online = initiallyOnline;
    return {
      watch: { isOnline: () => online },
      set(next: boolean) {
        online = next;
      },
    };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  it("leaves the attempt untouched if the network drops while the browser starts", async () => {
    const f = await setup(1);
    const net = network(true);
    let ready!: () => void;
    const waitForBrowserReady = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          ready = resolve;
        }),
    );
    const service = createApplicationService({
      ...f.deps,
      connectivity: net.watch,
      waitForBrowserReady,
    });
    cleanups.unshift(() => service.stop());
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await service.start();
    await vi.waitFor(() => expect(waitForBrowserReady).toHaveBeenCalledOnce());

    net.set(false);
    ready();
    await settle();
    expect(f.applications.forJobs(f.ids)[0]).toMatchObject({
      state: "queued",
      attempt: 0,
    });
    expect(f.execute).not.toHaveBeenCalled();
    net.set(true);
    service.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.forJobs(f.ids)[0]).toMatchObject({
        state: "ready",
        attempt: 1,
      }),
    );
  });

  it("goes back in the queue, waits while offline, and finishes once the network returns", async () => {
    const f = await setup(1);
    preparation.notReadyToSend = true;
    const net = network(true);
    f.deps.connectivity = net.watch;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const first = f.applications.listApplications().rows[0]!;
    net.set(false);
    f.releases.shift()!(unreachable());
    await vi.waitFor(() =>
      expect(f.applications.getApplication(first.id)?.state).toBe("queued"),
    );
    f.service.wake();
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.service.isActive()).toBe(false);
    expect(f.applications.needsYou.list().total).toBe(0);

    net.set(true);
    f.service.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(first.id)).toMatchObject({
        state: "ready",
        attempt: first.attempt + 1,
      }),
    );
    expect(f.applications.needsYou.list().total).toBe(0);
  });

  it("requeues a run that threw while the network was down", async () => {
    const f = await setup(1);
    preparation.notReadyToSend = true;
    const net = network(true);
    f.deps.connectivity = net.watch;
    f.execute.mockImplementationOnce(() => {
      net.set(false);
      return Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED"));
    });
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const id = f.applications.listApplications().rows[0]!.id;
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(f.applications.getApplication(id)).toMatchObject({
        state: "queued",
        attempt: 1,
      }),
    );
    f.service.wake();
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    net.set(true);
    f.service.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(f.applications.getApplication(id)?.state).toBe("ready"),
    );
  });

  it("counts an outage seen during the run even if the network is back by the time it fails", async () => {
    const f = await setup(1);
    preparation.notReadyToSend = true;
    const net = network(true);
    f.deps.connectivity = net.watch;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    net.set(false);
    // The queue reads the platform while the run is still going.
    f.service.wake();
    await settle();
    net.set(true);
    f.releases.shift()!(unreachable());
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  });

  it("leaves an ordinary failure with the network up as Failed, without a retry", async () => {
    const f = await setup(1);
    f.deps.connectivity = network(true).watch;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const id = f.applications.listApplications().rows[0]!.id;
    f.releases.shift()!(unreachable());
    await vi.waitFor(() =>
      expect(f.applications.getApplication(id)?.state).toBe("failed"),
    );
    f.service.wake();
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
  });

  it.each([true, false])("only checks an outage that affected the send (offline at send %s)", async (lostAtSend) => {
    const f = await setup(1);
    const net = network(true);
    f.deps.connectivity = net.watch;
    let row: { id: number; jobId: number; attempt: number } | null = null;
    f.execute.mockImplementationOnce(async () => {
      row = f.applications.listApplications().rows[0]!;
      const at = new Date().toISOString();
      const uncertain = SubmissionOutcomeRecordSchema.parse({
        id: "uncertain-send",
        preflightId: "preflight",
        idempotencyKey: "model-send",
        authorityEnvelopeId: "permission",
        authorityRevision: 1,
        jobId: String(row.jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_${row.attempt}`,
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      Object.assign(f.deps.authorityRepository, {
        getSubmissionIdempotencyRecord: () =>
          Promise.resolve({ outcomeId: uncertain.id }),
      });
      vi.mocked(
        f.deps.authorityRepository.listSubmissionOutcomeRecords,
      ).mockResolvedValue([uncertain]);
      net.set(false);
      if (!lostAtSend) {
        // Lose the network during preparation, recover, then send online.
        f.service.wake();
        await settle();
        net.set(true);
      }
      throw new Error("The employer has not acknowledged this application");
    });
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(row).not.toBeNull());
    if (!lostAtSend) {
      await vi.waitFor(() =>
        expect(f.applications.getApplication(row!.id)?.state).toBe("uncertain"),
      );
      await settle();
      expect(f.applications.hasPendingReceiptCheck()).toBe(false);
      expect(f.execute).toHaveBeenCalledOnce();
      return;
    }
    await vi.waitFor(() =>
      expect(f.applications.getApplication(row!.id)).toMatchObject({
        state: "uncertain", receiptCheckPending: true, attempt: 1,
      }),
    );
    expect(f.applications.listApplications({state: "uncertain"}).rows).toEqual([]);
    expect(f.applications.getSendReview(row!.id)?.uncertainCount).toBe(1);
    expect(f.execute).toHaveBeenCalledOnce();
    net.set(true);
    f.service.wake();
    f.service.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    const check = f.execute.mock.calls[1]![1];
    expect(check.submitAuthorized).toBe(false);
    expect(check.instructions).toContain(UNCERTAIN_SEND_CHECK_INSTRUCTION);
    expect(check.instructions?.join(" ")).toContain("sendCallId=model-send");
    const joined = f.service.checkUncertainSend(row!.id);
    f.releases.shift()!();
    expect(await joined).toMatchObject({checked: true, state: "uncertain"});
    f.service.wake();
    await settle();
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.authorizeSending).not.toHaveBeenCalled();
    expect(f.applications.hasPendingReceiptCheck()).toBe(false);
    expect(f.applications.listApplications({state:"uncertain"}).rows).toMatchObject([
      {id: row!.id, state: "uncertain", attempt: 1, uncertainSendCount: 1},
    ]);
  });

  async function startReceiptCheck() {
    const f = await setup(1, 1);
    const net = network(true);
    const access = scriptedAiAccess();
    f.deps.connectivity = net.watch;
    f.deps.aiAccess = access.watch;
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const row = f.applications.claimNext()!;
    f.applications.beginSubmission(row.id, row.attempt);
    f.applications.scheduleReceiptCheck(row.id, row.attempt);
    f.applications.submissionUnknown(row.id, row.attempt);
    await f.service.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect(f.execute.mock.calls[0]![1].submitAuthorized).toBe(false);
    return { f, row, net, access };
  }

  it("restarts the same receipt check after a second outage while the only worker was busy", async () => {
    const { f, row, net } = await startReceiptCheck();
    const joined = f.service.checkUncertainSend(row.id);
    const signal = f.execute.mock.calls[0]![2]?.signal;
    net.set(false);
    f.service.wake();
    expect(signal?.aborted).toBe(true);
    net.set(true);
    f.service.wake();
    expect(await joined).toMatchObject({ checked: false });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    expect(f.applications.getApplication(row.id)).toMatchObject({
      attempt: 1, state: "uncertain", receiptCheckPending: true,
    });
    expect(f.execute.mock.calls[1]![1].submitAuthorized).toBe(false);
    f.releases.at(-1)!();
    await vi.waitFor(() => expect(f.applications.hasPendingReceiptCheck()).toBe(false));
    expect(f.authorizeSending).not.toHaveBeenCalled();
    expect(f.onError).not.toHaveBeenCalled();
  });

  it("retains the investigation until AI access returns after reconnect", async () => {
    const { f, row, access } = await startReceiptCheck();
    const activity = createActivityStore(f.jobs);
    expect(activity.feed().applications[0]?.receiptCheckRunning).toBe(true);
    access.set("blocked");
    f.releases.shift()!(unreachable());
    await settle();
    expect(f.applications.hasPendingReceiptCheck()).toBe(true);
    expect(activity.feed().applications[0]?.receiptCheckRunning).toBeUndefined();
    expect(activity.feed().running).toBe(0);
    expect(f.execute).toHaveBeenCalledOnce();
    access.set("available");
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    expect(activity.feed().applications[0]?.receiptCheckRunning).toBe(true);
    expect(activity.feed().running).toBe(1);
    expect(f.execute.mock.calls[1]![1].submitAuthorized).toBe(false);
    f.releases.shift()!();
    await vi.waitFor(() => expect(f.applications.hasPendingReceiptCheck()).toBe(false));
    expect(f.applications.getApplication(row.id)).toMatchObject({ attempt: 1, state: "uncertain" });
    expect(f.authorizeSending).not.toHaveBeenCalled();
  });

  it("distinguishes a failed investigation from inconclusive evidence until a manual recheck", async () => {
    const { f, row } = await startReceiptCheck();
    f.releases.shift()!(unreachable());
    await vi.waitFor(() => expect(f.applications.getApplication(row.id)).toMatchObject({
      attempt: 1, state: "uncertain", receiptCheckInterruption: "failed",
    }));
    expect(f.applications.hasPendingReceiptCheck()).toBe(false);
    const manual = f.service.checkUncertainSend(row.id);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    f.releases.shift()!();
    expect(await manual).toMatchObject({ checked: true, state: "uncertain" });
    expect(f.applications.getApplication(row.id)?.receiptCheckInterruption).toBeUndefined();
    expect(f.authorizeSending).not.toHaveBeenCalled();
  });

  it("keeps an interrupted receipt check through restart and pause, without sweeping other uncertain sends", async () => {
    const f = await setup(2, 1, { onDisk: true });
    f.applications.applyJobs({selection:{ids:f.ids}});
    const interrupted = f.applications.claimNext()!;
    const other = f.applications.claimNext()!;
    for (const row of [interrupted, other]) {
      f.applications.beginSubmission(row.id, row.attempt);
      if (row === interrupted) f.applications.scheduleReceiptCheck(row.id, row.attempt);
    }
    f.applications.submissionUnknown(other.id, other.attempt);
    f.service.stop();
    f.jobs.close();
    const jobs = openJobStore(f.dbPath);
    const applications = createApplicationStore(jobs);
    const net = network(false);
    let paused = false;
    const restarted = createApplicationService({
      ...f.deps, jobs, applications, connectivity: net.watch, isPaused: () => Promise.resolve(paused),
    });
    cleanups.unshift(() => {
      restarted.stop();
      jobs.close();
    });
    await restarted.start();
    await settle();
    expect(applications.pendingReceiptChecks().map(r => r.id)).toEqual([interrupted.id]);
    expect(applications.listApplications({state: "uncertain"}).rows.map(r => r.id)).toEqual([other.id]);
    paused = true;
    net.set(true);
    restarted.wake();
    await settle();
    expect(f.execute).not.toHaveBeenCalled();
    paused = false;
    restarted.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect(f.execute.mock.calls[0]![1].instructions).toContain(UNCERTAIN_SEND_CHECK_INSTRUCTION);
    expect(await restarted.stopApplication(interrupted.id)).toBe(true);
    restarted.wake();
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(applications.hasPendingReceiptCheck()).toBe(false);
    expect(applications.getApplication(interrupted.id)?.receiptCheckInterruption).toBe("stopped");
    expect(applications.getApplication(other.id)?.receiptCheckInterruption).toBeUndefined();
    expect(f.onError).not.toHaveBeenCalled();
    expect(applications.listApplications({state: "uncertain"}).rows).toHaveLength(2);
    expect(f.authorizeSending).not.toHaveBeenCalled();
  });

  it("keeps the requeued application across a restart and runs it once the network is back", async () => {
    const f = await setup(1, undefined, { onDisk: true });
    preparation.notReadyToSend = true;
    const net = network(true);
    f.deps.connectivity = net.watch;
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const id = f.applications.listApplications().rows[0]!.id;
    net.set(false);
    f.releases.shift()!(unreachable());
    await vi.waitFor(() =>
      expect(f.applications.getApplication(id)?.state).toBe("queued"),
    );
    f.service.stop();
    f.jobs.close();

    const jobs = openJobStore(f.dbPath);
    const applications = createApplicationStore(jobs);
    const restarted = createApplicationService({ ...f.deps, jobs, applications });
    cleanups.unshift(() => {
      restarted.stop();
      jobs.close();
    });
    await restarted.start();
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(applications.getApplication(id)?.state).toBe("queued");
    net.set(true);
    restarted.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    f.releases.shift()!();
    await vi.waitFor(() =>
      expect(applications.getApplication(id)?.state).toBe("ready"),
    );
  });

  it("respects a Stop or a pause: a stopped run is not requeued, and a paused queue stays put after the network returns", async () => {
    const f = await setup(2, 1);
    preparation.notReadyToSend = true;
    const net = network(true);
    f.deps.connectivity = net.watch;
    let paused = false;
    f.deps.isPaused = () => Promise.resolve(paused);
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    const [stoppedId, pausedId] = f.applications
      .listApplications()
      .rows.map((row) => row.id)
      .sort((a, b) => a - b);
    // The person stops the running one while the network is down.
    net.set(false);
    f.service.wake();
    await f.service.stopApplication(stoppedId!);
    await vi.waitFor(() =>
      expect(f.applications.getApplication(stoppedId!)?.state).toBe("stopped"),
    );
    paused = true;
    net.set(true);
    f.service.wake();
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.applications.getApplication(stoppedId!)?.state).toBe("stopped");
    expect(f.applications.getApplication(pausedId!)?.state).toBe("queued");
    paused = false;
    f.service.wake();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    expect(f.execute.mock.calls[1]![1].applicationPageBindingKey).toContain(
      `application_${pausedId}_`,
    );
    expect(f.applications.getApplication(stoppedId!)?.state).toBe("stopped");
  });

  it("distinguishes lost in-flight receipt-check progress from a committed outcome across restarts", async () => {
    const f = await setup(1, 1, { onDisk: true });
    const net = network(true);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.deps.connectivity = net.watch;
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const row = f.applications.claimNext()!;
    const identity = applicationIdentity(row.id, row.attempt);
    const at = new Date().toISOString();
    f.applications.setResumeArtifact(
      row.id,
      row.attempt,
      {
        id: "r_restart_check_1",
        jobId: String(row.jobId),
        source: "tailored_export",
        fileName: "resume.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve("resume.pdf"),
        sha256: "77".repeat(32),
        approvedAt: at,
      },
      "digest-restart-check-1",
    );
    const prePressProgress = {
      pageUrl: "https://replica.test/apply/1",
      step: { label: null, index: null, total: null },
      filledFields: ["Full name", "Cover letter"],
      filledValues: [
        { field: "Full name", value: "Robin Ashford" },
        { field: "Cover letter", value: "Unique token TOK-1" },
      ],
      uploadedFiles: [{ field: "Resume", fileName: "resume.pdf" }],
    };
    f.applications.saveAttemptProgress(row.id, row.attempt, prePressProgress);
    const preflightId = `preflight_${identity.resultId}`;
    const sendCallId = `send_${identity.resultId}`;
    const initialUncertain = SubmissionOutcomeRecordSchema.parse({
      id: `outcome_${preflightId}`,
      preflightId,
      idempotencyKey: sendCallId,
      authorityEnvelopeId: "env-1",
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    f.jobs
      .sql(
        "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run(
        `key_${preflightId}`,
        sendCallId,
        preflightId,
        JSON.stringify({
          id: `key_${preflightId}`,
          idempotencyKey: sendCallId,
          preflightId,
          authorityEnvelopeId: "env-1",
          authorityRevision: 1,
          ...identity,
          jobId: String(row.jobId),
          status: "outcome_uncertain",
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
          outcomeId: initialUncertain.id,
          outcome: "outcome_uncertain",
        }),
      );
    f.jobs
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(
        initialUncertain.id,
        String(row.jobId),
        JSON.stringify(initialUncertain),
      );
    f.applications.beginSubmission(row.id, row.attempt);
    f.applications.scheduleReceiptCheck(row.id, row.attempt);
    f.applications.recordSubmission(row.id, row.attempt, initialUncertain);

    // Phase 1: Automatic check starts, records in-flight investigations, then
    // crashes/restarts BEFORE record_send_outcome commits (lost progress only).
    await f.service.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    preparation.saveProgress!({
      pageUrl: "https://replica.test/apply/1",
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [],
      investigations: [
        { channel: "employer_site", result: "unavailable" },
        { channel: "mailbox", result: "no_receipt_observed" },
      ],
    });
    f.service.stop();
    f.jobs.close();

    // Restart #1: pending check survives, pre-press progress is untouched, and
    // a fresh verification-only check runs automatically without resending.
    const jobs1 = openJobStore(f.dbPath);
    const apps1 = createApplicationStore(jobs1);
    const guards1 = createSendGuards(jobs1);
    const restarted1 = createApplicationService({
      ...f.deps,
      jobs: jobs1,
      applications: apps1,
      authorityRepository: guards1,
      connectivity: net.watch,
    });
    cleanups.unshift(() => {
      restarted1.stop();
      jobs1.close();
    });
    expect(apps1.hasPendingReceiptCheck()).toBe(true);
    expect(apps1.getAttemptProgress(row.id, row.attempt)).toMatchObject({
      filledValues: prePressProgress.filledValues,
    });
    await restarted1.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));

    // Phase 2: Second check records investigations AND commits outcome="confirmed"
    // to the send ledger, then restarts BEFORE executeApplicationFlow returns.
    preparation.saveProgress!({
      pageUrl: "https://replica.test/apply/1",
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [],
      investigations: [
        { channel: "employer_site", result: "unavailable" },
        { channel: "mailbox", result: "receipt_observed" },
      ],
    });
    const recorded = await preparation.recordSendOutcome!({
      sendCallId,
      outcome: "confirmed",
      evidence: "Mailbox confirmed delivery after employer portal was unavailable.",
      pageUrl: "https://replica.test/apply/1",
    });
    expect(recorded.recorded).toBe(true);
    restarted1.stop();
    jobs1.close();

    // Restart #2: committed outcome is durable (NOT lost!), pending check is
    // cleared, and no third verification or send runs.
    const jobs2 = openJobStore(f.dbPath);
    const apps2 = createApplicationStore(jobs2);
    const guards2 = createSendGuards(jobs2);
    const restarted2 = createApplicationService({
      ...f.deps,
      jobs: jobs2,
      applications: apps2,
      authorityRepository: guards2,
      connectivity: net.watch,
    });
    cleanups.unshift(() => {
      restarted2.stop();
      jobs2.close();
    });
    await restarted2.start();
    await settle();
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.authorizeSending).not.toHaveBeenCalled();
    expect(apps2.hasPendingReceiptCheck()).toBe(false);
    expect(apps2.getApplication(row.id)?.state).toBe("submitted");
    expect(jobs2.getJob(row.jobId)?.stage).toBe("applied");
    expect(
      apps2.getSubmissionReceipt(row.id)?.evidence[0]?.receiptCheck,
    ).toEqual({
      automatic: true,
      investigations: [
        { channel: "employer_site", result: "unavailable" },
        { channel: "mailbox", result: "receipt_observed" },
      ],
    });
  });

  it("schedules an automatic receipt check on restart after a crash between receipt and persistence without sweeping already-uncertain siblings", async () => {
    const f = await setup(2, 2, { onDisk: true });
    const net = network(true);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.deps.connectivity = net.watch;
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const crashed = f.applications.claimNext()!;
    const alreadyUncertain = f.applications.claimNext()!;
    const at = new Date().toISOString();

    const seedOutcome = (row: typeof crashed, suffix: string) => {
      const identity = applicationIdentity(row.id, row.attempt);
      const preflightId = `preflight_${suffix}`;
      const sendCallId = `send_${suffix}`;
      const outcome = SubmissionOutcomeRecordSchema.parse({
        id: `outcome_${suffix}`,
        preflightId,
        idempotencyKey: sendCallId,
        authorityEnvelopeId: "env-1",
        authorityRevision: 1,
        ...identity,
        jobId: String(row.jobId),
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      f.jobs
        .sql("INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)")
        .run(
          `key_${suffix}`,
          sendCallId,
          preflightId,
          JSON.stringify({
            id: `key_${suffix}`,
            idempotencyKey: sendCallId,
            preflightId,
            authorityEnvelopeId: "env-1",
            authorityRevision: 1,
            ...identity,
            jobId: String(row.jobId),
            status: "outcome_uncertain",
            revision: 1,
            createdAt: at,
            updatedAt: at,
            armedAt: at,
            revokedAt: null,
            outcomeId: outcome.id,
            outcome: "outcome_uncertain",
          }),
        );
      f.jobs
        .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
        .run(outcome.id, String(row.jobId), JSON.stringify(outcome));
      return { outcome, sendCallId };
    };

    // `crashed` was still `running` with a current-attempt `outcome_uncertain`
    // ledger record and NO pending `application_receipt_checks` row (killed
    // after 200 OK receipt before `record_send_outcome("confirmed")` persisted).
    const crashedSend = seedOutcome(crashed, "after_receipt_before_persist");
    // `alreadyUncertain` already finished its check earlier and sits in Needs you.
    const siblingSend = seedOutcome(alreadyUncertain, "already_uncertain_sibling");
    f.applications.beginSubmission(alreadyUncertain.id, alreadyUncertain.attempt);
    f.applications.recordSubmission(
      alreadyUncertain.id,
      alreadyUncertain.attempt,
      siblingSend.outcome,
    );

    f.service.stop();
    f.jobs.close();

    const jobs1 = openJobStore(f.dbPath);
    const apps1 = createApplicationStore(jobs1);
    const guards1 = createSendGuards(jobs1);
    const restarted = createApplicationService({
      ...f.deps,
      jobs: jobs1,
      applications: apps1,
      authorityRepository: guards1,
      connectivity: net.watch,
    });
    cleanups.unshift(() => {
      restarted.stop();
      jobs1.close();
    });
    await restarted.start();

    expect(apps1.getApplication(crashed.id)).toMatchObject({
      state: "uncertain",
      attempt: 1,
      receiptCheckPending: true,
    });
    expect(apps1.getApplication(alreadyUncertain.id)).toMatchObject({
      state: "uncertain",
      attempt: 1,
    });
    expect(apps1.getApplication(alreadyUncertain.id)?.receiptCheckPending).toBeUndefined();

    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    expect(f.execute.mock.calls[0]![1].job.id).toBe(String(crashed.jobId));
    expect(f.execute.mock.calls[0]![1].submitAuthorized).toBe(false);
    expect(f.execute.mock.calls[0]![1].instructions).toContain(
      UNCERTAIN_SEND_CHECK_INSTRUCTION,
    );

    preparation.saveProgress!({
      pageUrl: "https://replica.test/employer/applied",
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [],
      investigations: [{ channel: "employer_site", result: "receipt_observed" }],
    });
    const recorded = await preparation.recordSendOutcome!({
      sendCallId: crashedSend.sendCallId,
      outcome: "confirmed",
      evidence: "Employer portal confirmed receipt after crash recovery.",
      pageUrl: "https://replica.test/employer/applied",
    });
    expect(recorded.recorded).toBe(true);
    f.releases.shift()!();

    await vi.waitFor(() =>
      expect(apps1.getApplication(crashed.id)?.state).toBe("submitted"),
    );
    expect(apps1.hasPendingReceiptCheck()).toBe(false);
    expect(apps1.getApplication(alreadyUncertain.id)?.state).toBe("uncertain");
    expect(
      apps1.getSubmissionReceipt(crashed.id)?.evidence[0]?.receiptCheck,
    ).toEqual({
      automatic: true,
      investigations: [{ channel: "employer_site", result: "receipt_observed" }],
    });
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.authorizeSending).not.toHaveBeenCalled();
  });

  it("settles a genuinely undelivered interrupted send to failed via automatic receipt check with zero auto-resend, then allows explicit re-Apply", async () => {
    const f = await setup(1, 1, { onDisk: true });
    const net = network(true);
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.deps.connectivity = net.watch;
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const row = f.applications.claimNext()!;
    const identity = applicationIdentity(row.id, row.attempt);
    const at = new Date().toISOString();
    const sendCallId = `send_undelivered_${row.id}`;
    const preflightId = `pre_undelivered_${row.id}`;
    const initialUncertain = SubmissionOutcomeRecordSchema.parse({
      id: `outcome_undelivered_${row.id}`,
      preflightId,
      idempotencyKey: sendCallId,
      authorityEnvelopeId: "env-1",
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    f.jobs
      .sql("INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)")
      .run(
        `key_undelivered_${row.id}`,
        sendCallId,
        preflightId,
        JSON.stringify({
          id: `key_undelivered_${row.id}`,
          idempotencyKey: sendCallId,
          preflightId,
          authorityEnvelopeId: "env-1",
          authorityRevision: 1,
          ...identity,
          jobId: String(row.jobId),
          status: "outcome_uncertain",
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
          outcomeId: initialUncertain.id,
          outcome: "outcome_uncertain",
        }),
      );
    f.jobs
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(initialUncertain.id, String(row.jobId), JSON.stringify(initialUncertain));
    f.service.stop();
    f.jobs.close();

    const jobs1 = openJobStore(f.dbPath);
    const apps1 = createApplicationStore(jobs1);
    const guards1 = createSendGuards(jobs1);
    const restarted = createApplicationService({
      ...f.deps,
      jobs: jobs1,
      applications: apps1,
      authorityRepository: guards1,
      connectivity: net.watch,
    });
    cleanups.unshift(() => {
      restarted.stop();
      jobs1.close();
    });
    await restarted.start();
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    expect(f.execute.mock.calls[0]![1].submitAuthorized).toBe(false);

    preparation.saveProgress!({
      pageUrl: "https://replica.test/employer/applied",
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [],
      investigations: [
        { channel: "employer_site", result: "no_receipt_observed" },
        { channel: "mailbox", result: "no_receipt_observed" },
      ],
    });
    const recorded = await preparation.recordSendOutcome!({
      sendCallId,
      outcome: "failed",
      evidence: "Employer portal and mailbox confirm no application was received.",
      pageUrl: "https://replica.test/employer/applied",
    });
    expect(recorded.recorded).toBe(true);
    f.releases.shift()!();

    await vi.waitFor(() =>
      expect(apps1.getApplication(row.id)?.state).toBe("failed"),
    );
    expect(apps1.hasPendingReceiptCheck()).toBe(false);
    expect(apps1.getSubmissionReceipt(row.id)).toMatchObject({
      outcome: "not_submitted",
      evidence: [
        expect.objectContaining({
          receiptCheck: {
            automatic: true,
            investigations: [
              { channel: "employer_site", result: "no_receipt_observed" },
              { channel: "mailbox", result: "no_receipt_observed" },
            ],
          },
        }),
      ],
    });
    // Zero automatic retry after not_submitted.
    await settle();
    expect(f.execute).toHaveBeenCalledTimes(1);

    // Explicit user re-Apply starts attempt 2 cleanly.
    expect(restarted.retryPreparation(row.id)).toBe(true);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
    expect(apps1.getApplication(row.id)?.attempt).toBe(2);
    expect(f.execute.mock.calls[1]![1].idempotencyKey).not.toBe(sendCallId);
  });

  it("handles mistaken operator denial ('It didn't go through') to stopped, then explicit re-Apply confirming the original send without a duplicate send", async () => {
    const f = await setup(1, 1, { onDisk: true });
    const guards = createSendGuards(f.jobs);
    f.deps.authorityRepository = guards;
    f.applications.applyJobs({ selection: { ids: f.ids } });
    const row = f.applications.claimNext()!;
    const identity = applicationIdentity(row.id, row.attempt);
    const at = new Date().toISOString();
    const docSha = "88".repeat(32);
    f.applications.setResumeArtifact(
      row.id,
      row.attempt,
      {
        id: "r_mistaken_denial_1",
        jobId: String(row.jobId),
        source: "tailored_export",
        fileName: "resume.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve("resume.pdf"),
        sha256: docSha,
        approvedAt: at,
      },
      "digest-mistaken-denial-1",
    );
    const sendCallId = `send_mistaken_${row.id}`;
    const preflightId = `pre_mistaken_${row.id}`;
    f.applications.saveAttemptProgress(row.id, row.attempt, {
      pageUrl: "https://replica.test/apply/1",
      step: { label: null, index: null, total: null },
      filledFields: ["Cover letter"],
      filledValues: [{ field: "Cover letter", value: "Cover token MISTAKEN-1" }],
      uploadedFiles: [{ field: "Resume", fileName: "resume.pdf" }],
      sends: [
        {
          sendCallId,
          observation: {
            pageUrl: "https://replica.test/apply/1",
            headings: ["Apply"],
            step: { label: null, index: null, total: null },
            answeredFields: ["Cover letter"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: ApplicationReviewCardSchema.parse({
            siteLabel: "Replica",
            pageUrl: "https://replica.test/apply/1",
            answers: [
              {
                question: "Cover letter",
                answer: "Cover token MISTAKEN-1",
                source: "generated",
                written: true,
              },
            ],
            attachments: [
              {
                field: "Resume",
                label: "Resume",
                fileName: "resume.pdf",
                savedSha256: docSha,
                documentId: "r_mistaken_denial_1",
              },
            ],
            letter: null,
            preparedAt: at,
          }),
        },
      ],
    });
    const initialUncertain = SubmissionOutcomeRecordSchema.parse({
      id: `outcome_mistaken_${row.id}`,
      preflightId,
      idempotencyKey: sendCallId,
      authorityEnvelopeId: "env-1",
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    f.jobs
      .sql("INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)")
      .run(
        `key_mistaken_${row.id}`,
        sendCallId,
        preflightId,
        JSON.stringify({
          id: `key_mistaken_${row.id}`,
          idempotencyKey: sendCallId,
          preflightId,
          authorityEnvelopeId: "env-1",
          authorityRevision: 1,
          ...identity,
          jobId: String(row.jobId),
          status: "outcome_uncertain",
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
          outcomeId: initialUncertain.id,
          outcome: "outcome_uncertain",
        }),
      );
    f.jobs
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(initialUncertain.id, String(row.jobId), JSON.stringify(initialUncertain));
    f.applications.beginSubmission(row.id, row.attempt);
    f.applications.recordSubmission(row.id, row.attempt, initialUncertain);

    // Operator mistakenly clicks "It didn't go through" (keyed resolution).
    const deniedOutcome = SubmissionOutcomeRecordSchema.parse({
      ...initialUncertain,
      id: `outcome_mistaken_${row.id}_denied`,
      outcome: "not_submitted",
      verifiedAt: at,
      evidence: [
        {
          id: `ev_mistaken_${row.id}_denied`,
          kind: "operator_confirmation",
          observedAt: at,
          destination: { origin: "https://replica.test", safePath: "/apply/1" },
          artifactRefId: null,
          summary: "You reported that this application was not sent.",
        },
      ],
      retry: { eligible: false, blockReason: "policy_decision" },
    });
    const denied = await guards.resolveSubmissionOutcome({
      expectedOutcomeId: initialUncertain.id,
      expectedIdempotencyRevision: 1,
      outcome: deniedOutcome,
    });
    expect(denied.status).toBe("recorded");
    expect(f.applications.getApplication(row.id)).toMatchObject({
      state: "stopped",
      error: "You reported that this application was not sent.",
      submittedAt: null,
    });

    // Start service: zero automatic resend after operator denial.
    await f.service.start();
    await settle();
    expect(f.execute).not.toHaveBeenCalled();

    // Operator explicitly clicks Apply again -> attempt 2 opens site, sees earlier receipt, confirms attempt 1!
    expect(f.service.retryPreparation(row.id)).toBe(true);
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
    expect(f.applications.getApplication(row.id)?.attempt).toBe(2);

    const confirmed = await preparation.recordSendOutcome!({
      sendCallId,
      outcome: "confirmed",
      evidence: "Employer portal confirms attempt 1 was already received.",
      pageUrl: "https://replica.test/employer/applied",
    });
    expect(confirmed.recorded).toBe(true);
    f.releases.shift()!();

    await vi.waitFor(() =>
      expect(f.applications.getApplication(row.id)?.state).toBe("submitted"),
    );
    expect(f.jobs.getJob(row.jobId)?.stage).toBe("applied");
    expect(f.applications.getWork(row.id)?.reviewCard?.answers).toContainEqual(
      expect.objectContaining({
        question: "Cover letter",
        answer: "Cover token MISTAKEN-1",
      }),
    );
    expect(f.applications.getSendHistory(row.id).map((r) => r.outcome)).toEqual([
      "outcome_uncertain",
      "not_submitted",
      "submitted",
    ]);
    expect(f.authorizeSending).not.toHaveBeenCalled();
  });
});

it("reopens a Ready form held in the paired browser there once its tab is gone, never in the built-in browser", async () => {
  const f = await setup(1);
  const openApplicationHandoff = vi
    .fn<NonNullable<BrowserSessionRuntime["openApplicationHandoff"]>>()
    .mockResolvedValue(true);
  const getApplicationPageState = vi
    .fn<NonNullable<BrowserSessionRuntime["getApplicationPageState"]>>()
    .mockResolvedValue({
      resultId: "stale_built_in",
      state: "needs_preparing",
      reason: "unsupported_form",
    });
  const reopenApplicationPage = vi.fn<
    NonNullable<BrowserSessionRuntime["reopenApplicationPage"]>
  >();
  Object.assign(f.browser, {
    openApplicationHandoff,
    getApplicationPageState,
    reopenApplicationPage,
  });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  // Fill in for me finished in Chrome: Ready, with its owner kept.
  f.releases.shift()!(
    ApplyExecutionResultSchema.parse({ ...ready(), companionBrowserId: "paired" }),
  );
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  expect(f.applications.getWork(row.id)?.execution.companionBrowserId).toBe(
    "paired",
  );
  // The Chrome tab closed or Nestor restarted: no page is retained, and built-in
  // native snapshot restoration must never intercept a paired-browser form.
  expect(await f.service.open(row.id)).toEqual({
    opened: true,
    retained: false,
  });
  expect(getApplicationPageState).not.toHaveBeenCalled();
  expect(reopenApplicationPage).not.toHaveBeenCalled();
  expect(openApplicationHandoff).toHaveBeenCalledExactlyOnceWith(
    "target_site",
    `application_${row.id}_attempt_${row.attempt}`,
    expect.objectContaining({
      companionBrowserId: "paired",
      detail: expect.stringContaining("Finish and send it here") as unknown,
    }),
  );
  expect(f.browser.openSession).not.toHaveBeenCalled();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.authorizeSending).not.toHaveBeenCalled();
});

it("a Ready form the built-in browser held still reopens by address there", async () => {
  const f = await setup(1);
  const openApplicationHandoff = vi
    .fn<NonNullable<BrowserSessionRuntime["openApplicationHandoff"]>>()
    .mockResolvedValue(true);
  Object.assign(f.browser, { openApplicationHandoff });
  await f.service.start();
  f.applications.applyJobs({ selection: { ids: f.ids } });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.releases.shift()!(ready());
  await vi.waitFor(() =>
    expect(f.applications.listApplications().rows[0]?.state).toBe("ready"),
  );
  const row = f.applications.listApplications().rows[0]!;
  expect(await f.service.open(row.id)).toEqual({
    opened: true,
    retained: false,
  });
  expect(openApplicationHandoff).not.toHaveBeenCalled();
  expect(f.browser.openSession).toHaveBeenCalledOnce();
});

it.each([
  // A step name no list ever named still depends on the in-flight session.
  {
    finalUrl: "https://careers.replica.test/job/apply/additional-info?token=expired",
    reopened: "https://careers.replica.test/job?gh_jid=4965522101",
  },
  {
    finalUrl: "https://careers.replica.test/job/apply/step_3",
    reopened: "https://careers.replica.test/job?gh_jid=4965522101",
  },
  // A board's public /apply/<posting id>/<title> or root /apply/<slug> page is a real entry.
  {
    finalUrl: "https://acme.applytojob.replica.test/apply/Pv8Zo3DJjCh/Platform-Engineer",
    reopened: "https://acme.applytojob.replica.test/apply/Pv8Zo3DJjCh/Platform-Engineer",
  },
  {
    finalUrl: "https://careers.replica.test/apply/senior-software-engineer",
    reopened: "https://careers.replica.test/apply/senior-software-engineer",
  },
])(
  "picks a CAPTCHA handoff entry from the address's shape, not a list of step names ($finalUrl)",
  async ({ finalUrl, reopened }) => {
    const f = await setup(1);
    preparation.finalUrl = finalUrl;
    preparation.handoffEntryUrl = "https://careers.replica.test/job?gh_jid=4965522101";
    preparation.blocker = {
      code: "security_challenge",
      requiresPerson: true,
      summary: "Complete verification on the form.",
      detail: "Complete verification on the form.",
      nextActionLabel: "Open browser",
    };
    await f.service.start();
    f.applications.applyJobs({ selection: { ids: f.ids } });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    f.releases.shift()!(
      ApplyExecutionResultSchema.parse({ ...ready(), state: "paused" }),
    );
    await vi.waitFor(() =>
      expect(f.applications.needsYou.list().rows).toMatchObject([
        { kind: "captcha", pageUrl: reopened },
      ]),
    );
  },
);

it("lets the person's approved letter replace an earlier letter on a person-initiated Send", () => {
  // The no-edit rule still stands for every other field.
  expect(PERSON_SEND_INSTRUCTION).toContain(
    "DO NOT tick, untick, fill, or edit ANY field or optional checkbox unless the site reports a blocking validation error",
  );
  expect(PERSON_SEND_INSTRUCTION).toContain(
    "The one exception is the person's own letter: when this run has an Approved application letter, it is their latest edit and part of what they are sending",
  );
  expect(PERSON_SEND_INSTRUCTION).toContain('upload documentId "letter"');
  expect(PERSON_SEND_INSTRUCTION).toContain(
    "with the approved letter instead of any earlier letter, then send",
  );
});
