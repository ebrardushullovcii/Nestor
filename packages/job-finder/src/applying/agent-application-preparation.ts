import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  withModelProviderProgress,
} from "@nestor/ai-providers";
import {
  APPLICATION_DOCUMENT_GROUNDING,
  applicationFacts,
  buildCoverLetterRequest,
  createApplyPageHands,
  runApplyAgent,
  type ApplyAgentResult,
  type ApplyAuthority,
  type ApplyDocument,
  type LLMClient,
} from "@nestor/browser-agent";
import {
  buildPreparationResult,
  loadVerifiedResumeBytes,
  type ExecuteApplicationFlowInput,
} from "@nestor/browser-runtime";
import {
  browserAgentPermissionsOf,
  intendedAccountEmail,
  isNonApplicationFormNoiseAnswer,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  normalizeFormQuestionPrompt,
  resumeDocumentReference,
  sanitizeReviewGroundingEntries,
  sanitizeReviewUserLabel,
} from "@nestor/contracts";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolveListingCountry } from "./questions";
import { replayWithApprovedLetter } from "./prepared-application-snapshot";
import { toResumeJob } from "../resumes/write-resume";
import type { ApplicationLetterDependencies } from "./application-letter-provider";
import { createApplicationLetterProvider } from "./application-letter-provider";
import {
  originalProfileResume,
  resolveApplicationDocumentMimeType,
  resumeDocumentLabel,
  toApplyAuthority,
  type ApplyPreparationInput,
} from "./apply-preparation-authority";
import {
  decideApplySubmissionHandoff,
  type ApplySubmissionHandoff,
} from "./apply-submission-handoff";
import type {
  JobFinderDocumentManager,
  RenderedLetterArtifact,
} from "../shared/workspace-service-contracts";

export {
  originalProfileResume,
  resolveApplicationDocumentMimeType,
  resumeDocumentLabel,
  type ApplyPreparationInput,
};

import type {
  ApplicationAttemptBlocker,
  ApplicationAttemptCheckpoint,
  ApplicationAttemptExternalWriteEvidence,
  ApplicationAttemptQuestion,
  ApplicationAuthorityEnvelope,
  ApplicationReviewCard,
  ApplyExecutionModelUse,
  ApplyExecutionResult,
  ApplyPageSession,
  CandidateProfile,
  CandidateApplicationHistory,
  CandidateReusableAnswer,
  JobDetail,
  JobFinderSettings,
  JobSearchPreferences,
  SavedJob,
} from "@nestor/contracts";
import {
  AiBehaviorPreferenceSchema,
  ApplicationReviewCardSchema,
  CoverLetterPreferenceSchema,
  type ApplyAgentTiming,
} from "@nestor/contracts";
/**
 * Runs one application through the agent loop and reports it the way the rest
 * of the product already expects.
 *
 * Workflow decisions live in `browser-agent` and browser mechanics live in
 * `browser-runtime`; this is the seam Job Finder owns between them. It
 * verifies the resume bytes, installs the guard that stops a prepare-only run
 * from transmitting anything, hands the agent a page, and turns what comes
 * back into the application record that gets persisted.
 */

export interface AgentApplicationPreparationInput {
  companion?: Parameters<typeof runApplyAgent>[0]["companion"];
  /**
   * The open application page, with its safety mechanics. Playwright's `Page`
   * never crosses this boundary: the browser layer keeps it.
   */
  session: ApplyPageSession;
  /** The runtime's live URL for this exact bound page. */
  currentUrl?: string;
  /** The saved permission this run works inside, when there is one. */
  envelope?: ApplicationAuthorityEnvelope | null;
  executionInput: ApplyPreparationInput;
  applicationRecordId?: string;
  searchPreferences?: JobSearchPreferences | undefined;
  llmClient: LLMClient;
  modelContextWindowTokens?: number;
  questionReadCacheScope?: object;
  initialQuestionContexts?: Parameters<
    typeof runApplyAgent
  >[0]["initialQuestionContexts"];
  initialPickerAttempts?: Parameters<
    typeof runApplyAgent
  >[0]["initialPickerAttempts"];
  initialUnansweredPickerQuestions?: Parameters<
    typeof runApplyAgent
  >[0]["initialUnansweredPickerQuestions"];
  startedAt: string;
  /** What the person would call this site. */
  siteLabel: string;
  /** Who the model is, for the privacy receipt: "OpenCode Go", "muse-spark-1.3". */
  providerLabel?: string | null;
  modelLabel?: string | null;
  /** Optional user-owned per-employer pacing facts for this application. */
  employerPacing?: Parameters<
    typeof runApplyAgent
  >[0]["sources"]["employerPacing"];
  /** Active site-level application quota cooldown for this origin, if any. */
  siteQuotaCooldown?: Parameters<
    typeof runApplyAgent
  >[0]["sources"]["siteQuotaCooldown"];
  onProgress?: Parameters<typeof runApplyAgent>[0]["onProgress"];
  submitApplication?: Parameters<typeof runApplyAgent>[0]["submitApplication"];
  recordSendOutcome?: Parameters<typeof runApplyAgent>[0]["recordSendOutcome"];
  readReusableAnswers?: Parameters<
    typeof runApplyAgent
  >[0]["readReusableAnswers"];
  reusableAnswers?: CandidateReusableAnswer[];
  history?: CandidateApplicationHistory;
  relatedPostings?: JobDetail["relatedPostings"];
  uploadsConfirmedByPerson?: readonly string[];
  earlierAttachments?: Parameters<
    typeof runApplyAgent
  >[0]["earlierAttachments"];
  priorUploadReceipts?: Parameters<
    typeof runApplyAgent
  >[0]["priorUploadReceipts"];
  earlierActivity?: Parameters<typeof runApplyAgent>[0]["earlierActivity"];
  earlierQuestionAnswers?: Parameters<
    typeof runApplyAgent
  >[0]["earlierQuestionAnswers"];
  pendingQuestions?: Parameters<typeof runApplyAgent>[0]["pendingQuestions"];
  openNeedsYouQuestions?: Parameters<
    typeof runApplyAgent
  >[0]["openNeedsYouQuestions"];
  earlierAttemptProgress?: Parameters<
    typeof runApplyAgent
  >[0]["earlierAttemptProgress"];
  uncertainSendObservations?: Parameters<
    typeof runApplyAgent
  >[0]["uncertainSendObservations"];
  reportedNonDeliveries?: Parameters<
    typeof runApplyAgent
  >[0]["reportedNonDeliveries"];
  priorUncertainSendIds?: Parameters<
    typeof runApplyAgent
  >[0]["priorUncertainSendIds"];
  receiptOnly?: Parameters<typeof runApplyAgent>[0]["receiptOnly"];
  priorWaitingSend?: Parameters<typeof runApplyAgent>[0]["priorWaitingSend"];
  readApplicationHistory?: Parameters<
    typeof runApplyAgent
  >[0]["readApplicationHistory"];
  readPriorSiteSendOutcomes?: Parameters<
    typeof runApplyAgent
  >[0]["readPriorSiteSendOutcomes"];
  saveAttemptProgress?: Parameters<
    typeof runApplyAgent
  >[0]["saveAttemptProgress"];
  siteProfile?: Parameters<typeof runApplyAgent>[0]["siteProfile"];
  saveSendObservation?: Parameters<
    typeof runApplyAgent
  >[0]["saveSendObservation"];
  /** What an earlier run left on this form, to bring a closed page back. */
  replay?: Parameters<typeof runApplyAgent>[0]["replay"];
  /**
   * The letter the earlier run put on this form. When the person approved a
   * different letter since, the replay carries theirs in its place.
   */
  earlierLetterText?: string | null;
  /**
   * Writes and renders the letter this application sends. Omitted when the
   * caller has no way to produce one, in which case a form that asks for a
   * letter pauses for the person.
   */
  letters?: Omit<ApplicationLetterDependencies, "application" | "signal">;
  /**
   * Told what the finished form amounts to, so the run loop can hand it to the
   * submission path without re-deriving it from the persisted record.
   */
  onPrepared?: (outcome: {
    result: ApplyAgentResult;
    handoff: ApplySubmissionHandoff;
    reviewCard: ApplicationReviewCard;
  }) => void;
  signal?: AbortSignal;
  now?: () => Date;
}

export function toApplyDocuments(
  executionInput: ApplyPreparationInput,
  original?: ApplyDocument,
): ApplyDocument[] {
  const resume: ApplyDocument = {
    id: `document_resume_${executionInput.resumeArtifact.id}`,
    ...(executionInput.resumeArtifact.sha256
      ? { sha256: executionInput.resumeArtifact.sha256 }
      : {}),
    fileName: executionInput.resumeArtifact.fileName,
    mimeType: resolveApplicationDocumentMimeType(
      executionInput.resumeArtifact.fileName,
    ),
    label: resumeDocumentLabel(executionInput.resumeArtifact),
    kind: "resume",
    loadBytes: () => loadVerifiedResumeBytes(executionInput.resumeArtifact),
  };

  // The person's own files keep their kind. Every one of them used to arrive
  // as "other", so a cover letter added under Profile › Files was never
  // "already available" to the agent, and it wrote a fresh letter beside the
  // one the person had chosen.
  const attachments = (executionInput.applicationAttachments ?? []).map(
    (attachment): ApplyDocument => ({
      id: `document_asset_${attachment.assetId}`,
      ...(attachment.assetId === `${executionInput.resumeArtifact.id}_docx` &&
      attachment.sha256
        ? { sha256: attachment.sha256 }
        : {}),
      fileName: attachment.fileName,
      mimeType: attachment.mime,
      label: attachment.prompt,
      kind:
        attachment.assetKind ??
        (attachment.questionKind === "cover_letter"
          ? "cover_letter"
          : attachment.questionKind === "resume"
            ? "resume"
            : attachment.questionKind === "portfolio"
              ? "portfolio"
              : "other"),
      loadBytes: () => attachment.loadVerifiedBytes(),
    }),
  );

  return original && executionInput.resumeArtifact.source !== "original_upload"
    ? [resume, ...attachments, original]
    : [resume, ...attachments];
}

/**
 * The record only carries the blocker codes the product already acts on.
 * Anything a person has to handle themselves lands on manual review; the plain
 * sentence saying which one it was travels in `summary` and `detail`.
 */
const BLOCKER_CODES: Record<
  NonNullable<ApplyAgentResult["pauses"][number]["blocker"]>["code"],
  ApplicationAttemptBlocker["code"]
> = {
  site_login_required: "site_login_required",
  account_creation_required: "requires_manual_review",
  security_challenge: "requires_manual_review",
  multi_factor_required: "requires_manual_review",
  person_step_required: "requires_manual_review",
  application_closed: "application_closed",
  application_page_unreachable: "application_page_unreachable",
  site_saves_as_you_go: "site_saves_as_you_go",
  browser_blocked: "browser_blocked",
};

/**
 * Every question the run handed back, in page order and without repeats.
 *
 * A pause carries all of them now; the single `question` is still read for a
 * pause built before that.
 */
function toQuestions(result: ApplyAgentResult): ApplicationAttemptQuestion[] {
  const byId = new Map<string, ApplicationAttemptQuestion>();
  for (const pause of result.pauses) {
    const questions =
      pause.questions && pause.questions.length > 0
        ? pause.questions
        : pause.question
          ? [pause.question]
          : [];
    for (const question of questions) {
      if (!byId.has(question.id)) {
        byId.set(question.id, question);
      }
    }
  }
  return [...byId.values()];
}

function toBlocker(
  result: ApplyAgentResult,
  questions: readonly ApplicationAttemptQuestion[],
): ApplicationAttemptBlocker | null {
  if (result.applicationClosed)
    return {
      code: "application_closed",
      userActionKind: null,
      summary: result.reason,
      detail: result.reason,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: result.finalUrl,
    };
  const blocked = result.pauses.find((pause) => pause.blocker !== null);
  if (blocked?.blocker) {
    return {
      code: BLOCKER_CODES[blocked.blocker.code],
      userActionKind:
        blocked.blocker.code === "person_step_required"
          ? "other"
          : blocked.blocker.code === "security_challenge" &&
              blocked.blocker.requiresPerson === true
            ? "captcha"
            : null,
      // The agent's own sentence is the report the person acts on. Keep the
      // page-derived blocker detail as supporting evidence, but do not replace
      // the agent's explanation with a generic wrapper.
      summary: result.reason,
      detail: blocked.blocker.detail,
      // An on-page step beside open questions still waits on those answers
      // (Ensono #729 lost its question links to a self-note step).
      questionIds: questions.map((question) => question.id),
      sourceDebugEvidenceRefIds: [],
      // The page it actually happened on, so opening it lands where the person
      // has to act rather than back on the listing. When the next action is
      // about one site — allowing it to save as you go — that site wins.
      url: blocked.blocker.host
        ? `https://${blocked.blocker.host}`
        : result.finalUrl,
    };
  }
  if (questions.length > 0) {
    return {
      code: "missing_candidate_answer",
      userActionKind: questions.every(
        (question) => question.answerControlType === "file",
      )
        ? "manual_upload"
        : null,
      summary: result.reason,
      detail: result.reason,
      questionIds: questions.map((question) => question.id),
      sourceDebugEvidenceRefIds: [],
      url: result.finalUrl,
    };
  }
  // An eligibility choice alone is a Needs-you card built from
  // `eligibilityConflictConfirmation`, not a step on the open page. Stamping
  // it as a manual on-page step pinned its tab against waiting-form
  // reclamation and raised a "needs a human" banner over a page that held
  // nothing for the person to do there.
  if (result.eligibilityConflictConfirmation) return null;
  if (result.outcome === "paused") {
    return {
      code: "requires_manual_review",
      userActionKind: "other",
      summary: result.reason,
      detail: result.reason,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: result.finalUrl,
    };
  }
  // A run that said it was stuck never reached the end of the form. Without a
  // blocker it read as "Ready to send" beside its own sentence saying the
  // form could not be reached; the record now says it could not apply and
  // offers another go.
  if (result.outcome === "stuck") {
    return {
      code: "requires_manual_review",
      userActionKind: null,
      summary: result.reason,
      detail: result.reason,
      questionIds: [],
      sourceDebugEvidenceRefIds: [],
      url: result.finalUrl,
    };
  }
  return null;
}

function toCheckpoints(
  result: ApplyAgentResult,
  jobId: string,
  startedAt: string,
): ApplicationAttemptCheckpoint[] {
  // Each line is stamped with the moment it was written, not with the run's
  // start: a trail where every step happened "at 19:41" is no trail.
  const lines: ApplyAgentResult["timeline"] =
    result.timeline.length > 0
      ? result.timeline
      : result.notes.map((text) => ({ at: startedAt, text }));
  return lines.map((line, index) => ({
    id: `checkpoint_${jobId}_agent_${index + 1}`,
    at: line.at,
    label: line.label ?? "Working through the form",
    detail: line.text,
    state: "in_progress" as const,
    visualEvidence: [],
  }));
}

/** What the run wrote on the site, for the receipt: each field, each file. */
function toExternalWrites(
  result: ApplyAgentResult,
): ApplicationAttemptExternalWriteEvidence[] {
  return [
    ...result.filled.map((entry) => ({
      category:
        entry.questionKind === "personal_info"
          ? ("profile_field" as const)
          : ("application_answer" as const),
      fieldLabel: entry.label,
      occurredAt: entry.at,
      verified: false,
    })),
    ...result.attachments.map((entry) => ({
      category: "resume_attachment" as const,
      fieldLabel: entry.controlLabel,
      occurredAt: entry.at,
      verified: false,
    })),
  ];
}

/** The model this run talked to, for the receipt. Empty only when it never did. */
function toModelUse(
  result: ApplyAgentResult,
  input: Pick<AgentApplicationPreparationInput, "providerLabel" | "modelLabel">,
  startedAt: string,
): ApplyExecutionModelUse[] {
  if (result.modelTurns === 0) {
    return [];
  }
  return [
    {
      purpose: "application_answering",
      providerLabel: input.providerLabel?.trim() || "Job Finder's assistant",
      modelLabel: input.modelLabel?.trim() || null,
      occurredAt: startedAt,
      turns: result.modelTurns,
    },
  ];
}

function nextActionFor(result: ApplyAgentResult): string {
  if (
    result.applicationClosed ||
    result.outcome === "skipped" ||
    result.outcome === "declined"
  )
    return "Find another job";
  const blocked = result.pauses.find((pause) => pause.blocker !== null);
  if (blocked?.blocker) {
    if (blocked.blocker.code === "application_closed")
      return "Find another job";
    return blocked.blocker.nextActionLabel;
  }
  const questions = toQuestions(result);
  const files = questions.filter(
    (question) => question.answerControlType === "file",
  );
  if (files.length === questions.length && files.length > 0) {
    return files.length === 1
      ? `Add the required ${files[0]!.prompt
          .split(" — ")
          .at(-1)!
          .replace(/[\s*:]+$/u, "")
          .replace(/\s+upload$/iu, "")
          .toLowerCase()}`
      : "Add the required files";
  }
  if (files.length > 0)
    return "Add the required files and answer the remaining questions";
  if (questions.length > 0) return "Answer the form's questions and continue";
  if (result.outcome === "stuck") {
    return "Try again, or open the listing and apply on the site";
  }
  return result.outcome === "awaiting_your_review"
    ? "Review it and send it"
    : "Open the application and finish it";
}

function summaryFor(result: ApplyAgentResult): string {
  return (
    result.reason.trim() ||
    "Job Finder stopped before finishing this application."
  );
}

/**
 * Runs the apply loop and turns a thrown error into an answer.
 *
 * Anything can throw: a page read, a schema that refuses a value, a browser
 * that went away. When it does, this run still has to end as something the
 * person can see, or they are left with a record that says it is running, a
 * button that does nothing, and no way back.
 */
async function runApplyAgentSafely(
  input: AgentApplicationPreparationInput,
  config: Parameters<typeof runApplyAgent>[0],
): Promise<
  | { ok: true; result: ApplyAgentResult }
  | {
      ok: false;
      detail: string;
      timing?: ApplyAgentTiming;
      requestRejected?: true;
    }
> {
  let timing: ApplyAgentTiming | undefined;
  try {
    return {
      ok: true,
      result: await runApplyAgent(
        {
          ...config,
          onTiming: (value) => {
            timing = value;
          },
        },
        input.llmClient,
      ),
    };
  } catch (error) {
    if (getRejectedModelRequest(error))
      return {
        ok: false,
        ...(timing ? { timing } : {}),
        detail: NESTOR_REQUEST_REJECTED_MESSAGE,
        requestRejected: true,
      };
    // The AI account refused the call: say that, and Apply picks the
    // application up again by itself once calls go through.
    const access = getAiProviderAccessFailure(error);
    if (access)
      return {
        ok: false,
        ...(timing ? { timing } : {}),
        detail: access.message,
      };
    const reason =
      error instanceof Error && error.message.trim()
        ? error.message.trim().replace(/\.?$/u, ".")
        : "Something went wrong while it was working through the form.";
    return {
      ok: false,
      ...(timing ? { timing } : {}),
      detail: `Job Finder hit a problem on ${input.siteLabel} it could not work around. ${reason} Nothing was sent, and anything it filled in is still on the page.`,
    };
  }
}

function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

export function resolveApplicationPreparationTarget(input: {
  executionInput: ApplyPreparationInput;
  currentUrl?: string;
}): { targetUrl: string; isContinuation: boolean } {
  const configuredUrl =
    input.executionInput.job.applicationUrl ??
    input.executionInput.job.canonicalUrl;
  const isContinuation =
    !input.executionInput.reopenFromAddress &&
    Boolean(input.executionInput.startingUrl?.trim());
  const permittedOrigins = new Set(
    [
      originOf(configuredUrl),
      ...(input.executionInput.applyAllowedOrigins ?? []).map(originOf),
    ].filter((origin): origin is string => origin !== null),
  );
  const currentUrl = input.currentUrl?.trim() ?? "";
  const currentOrigin = originOf(currentUrl);

  // The browser runtime owns the exact Page binding. Its live URL, observed
  // after an authorized sign-in or other setup, is newer than the persisted
  // checkpoint and listing URLs. Only trust it inside this application's
  // already-authorized origins.
  if (currentOrigin && permittedOrigins.has(currentOrigin)) {
    return { targetUrl: currentUrl, isContinuation };
  }

  const persistedStart = input.executionInput.startingUrl?.trim();
  return {
    targetUrl:
      persistedStart && originOf(persistedStart)
        ? persistedStart
        : configuredUrl,
    isContinuation,
  };
}

export async function runAgentApplicationPreparation(
  input: AgentApplicationPreparationInput,
): Promise<ApplyExecutionResult> {
  const { executionInput, startedAt } = input;
  const now = input.now ?? (() => new Date());

  const { targetUrl, isContinuation } =
    resolveApplicationPreparationTarget(input);
  const authority = toApplyAuthority(executionInput);
  const allowedOrigins = [...authority.allowedOrigins];
  const activeAuthority: ApplyAuthority = {
    ...authority,
    allowedOrigins,
  };
  const activeEnvelope = input.envelope ?? null;
  const rawHands = createApplyPageHands(input.session, now);
  const hands = input.receiptOnly
    ? {
        ...rawHands,
        clickElement: (
          ref: string,
          options?: Parameters<typeof rawHands.clickElement>[1],
        ) => {
          if (options?.applicationSend) {
            return Promise.resolve({
              ok: false as const,
              error:
                "Verification-only check: application send and continuation clicks are disabled.",
            });
          }
          return rawHands.clickElement(ref, options);
        },
      }
    : rawHands;
  // Whichever explicit edit the person saved most recently (this application's
  // edit or the job's Shortlisted letter), else drafts (getLatestApprovedCoverLetter
  // keeps that order). Only with neither does Apply write a letter.
  const approvedLetterText = await input.letters?.getApprovedText?.(
    executionInput.job.id,
    input.applicationRecordId,
  );
  const applicationInstructions = executionInput.instructions ?? [];
  const resolvedReplay = replayWithApprovedLetter(
    input.replay,
    approvedLetterText,
    input.earlierLetterText,
  );
  const outcome = await runApplyAgentSafely(input, {
    hands,
    ...(input.companion ? { companion: input.companion } : {}),
    ...(input.recordSendOutcome
      ? { recordSendOutcome: input.recordSendOutcome }
      : {}),
    ...(input.submitApplication
      ? { submitApplication: input.submitApplication }
      : {}),
    ...(input.modelContextWindowTokens
      ? { modelContextWindowTokens: input.modelContextWindowTokens }
      : {}),
    safety: input.session,
    ...(input.questionReadCacheScope
      ? { questionReadCacheScope: input.questionReadCacheScope }
      : {}),
    ...(input.readReusableAnswers
      ? { readReusableAnswers: input.readReusableAnswers }
      : {}),
    ...(input.initialQuestionContexts
      ? { initialQuestionContexts: input.initialQuestionContexts }
      : {}),
    ...(input.initialPickerAttempts
      ? { initialPickerAttempts: input.initialPickerAttempts }
      : {}),
    ...(input.uploadsConfirmedByPerson?.length
      ? { uploadsConfirmedByPerson: input.uploadsConfirmedByPerson }
      : {}),
    ...(input.earlierAttachments?.length
      ? { earlierAttachments: input.earlierAttachments }
      : {}),
    ...(input.priorUploadReceipts?.length
      ? { priorUploadReceipts: input.priorUploadReceipts }
      : {}),
    ...(input.earlierActivity?.length
      ? { earlierActivity: input.earlierActivity }
      : {}),
    earlierQuestionAnswers: input.earlierQuestionAnswers,
    pendingQuestions: input.pendingQuestions,
    openNeedsYouQuestions: input.openNeedsYouQuestions,
    earlierAttemptProgress: input.earlierAttemptProgress,
    uncertainSendObservations: input.uncertainSendObservations,
    reportedNonDeliveries: input.reportedNonDeliveries,
    ...(input.priorUncertainSendIds?.length
      ? { priorUncertainSendIds: input.priorUncertainSendIds }
      : {}),
    ...(input.receiptOnly ? { receiptOnly: true } : {}),
    priorWaitingSend: input.priorWaitingSend,
    readApplicationHistory: input.readApplicationHistory,
    readPriorSiteSendOutcomes: input.readPriorSiteSendOutcomes,
    saveAttemptProgress: input.saveAttemptProgress,
    siteProfile: input.siteProfile,
    saveSendObservation: input.saveSendObservation,
    // The person's latest letter edit wins over the letter an earlier run
    // recorded, for a Send, a reopened page and a replay after restart alike.
    ...(resolvedReplay ? { replay: resolvedReplay } : {}),
    ...(input.initialUnansweredPickerQuestions
      ? {
          initialUnansweredPickerQuestions:
            input.initialUnansweredPickerQuestions,
        }
      : {}),
    intermediateWritesAuthorized:
      executionInput.intermediateMutationsAuthorized === true,
    browserPermissions: browserAgentPermissionsOf(executionInput.settings),
    ...(executionInput.readIntendedAccountEmail
      ? { readIntendedAccountEmail: executionInput.readIntendedAccountEmail }
      : {}),
    ...(executionInput.readBrowserPermissions
      ? { readBrowserPermissions: executionInput.readBrowserPermissions }
      : {}),
    accountCreationAuthorized: browserAgentPermissionsOf(
      executionInput.settings,
    ).createAccounts,
    authority: activeAuthority,
    sources: {
      ...(input.history ? { history: input.history } : {}),
      relatedPostings: input.relatedPostings,
      profile: executionInput.profile,
      ...(executionInput.listingDiscovery
        ? { listingDiscovery: executionInput.listingDiscovery }
        : {}),
      preferences: input.searchPreferences,
      resumeText:
        executionInput.resumeArtifact.textContent ??
        (executionInput.resumeArtifact.source === "original_upload"
          ? executionInput.profile.baseResume.textContent
          : null),
      selectedResume: {
        source: executionInput.resumeArtifact.source,
        level: executionInput.resumeArtifact.level,
        ...(executionInput.resumeArtifact.writerInferences?.length
          ? { writerInferences: executionInput.resumeArtifact.writerInferences }
          : {}),
        ...(executionInput.resumeArtifact.skills?.length
          ? { skills: executionInput.resumeArtifact.skills }
          : {}),
      },
      posting: {
        title: executionInput.job.title,
        company: executionInput.job.company,
        location: executionInput.job.location,
        resolvedCountry: resolveListingCountry(executionInput.job.location),
        description: executionInput.job.description,
      },
      ...(approvedLetterText != null ? { approvedLetterText } : {}),
      ...(input.employerPacing ? { employerPacing: input.employerPacing } : {}),
      ...(input.siteQuotaCooldown !== undefined
        ? { siteQuotaCooldown: input.siteQuotaCooldown }
        : {}),
      reusableAnswers: input.reusableAnswers ?? [],
      // A direct listing can lead to a shared profile even when the board
      // has not yet been saved as a source. Keep the original available.
      documents: toApplyDocuments(
        executionInput,
        input.siteProfile?.original ??
          originalProfileResume(executionInput.profile.baseResume),
      ),
    },
    application: {
      jobId: executionInput.job.id,
      applicationId: executionInput.idempotencyKey ?? executionInput.job.id,
      ...(executionInput.applicationPageBindingKey
        ? { resultId: executionInput.applicationPageBindingKey }
        : {}),
      ...(input.applicationRecordId
        ? { applicationRecordId: input.applicationRecordId }
        : {}),
      startingUrl: targetUrl,
      ...(input.receiptOnly
        ? {
            applicationOrigin: new URL(
              executionInput.job.applicationUrl ??
                executionInput.job.canonicalUrl,
            ).origin,
          }
        : {}),
      ...(applicationInstructions.length
        ? { instructions: applicationInstructions }
        : {}),
      ...(isContinuation &&
      !(input.companion?.state === "active" && input.companion.previous)
        ? {
            continuation: {
              sourceUrls: [
                executionInput.startingUrl,
                executionInput.job.applicationUrl,
                executionInput.job.canonicalUrl,
              ].filter(
                (url): url is string =>
                  typeof url === "string" && url.trim().length > 0,
              ),
            },
          }
        : {}),
    },
    siteLabel: input.siteLabel,
    writing: AiBehaviorPreferenceSchema.parse(
      executionInput.settings.aiBehavior ?? {},
    ).applying,
    ...(input.letters
      ? {
          letters: createApplicationLetterProvider({
            ...input.letters,
            // The application's own edit, else the job's letter from
            // Shortlisted: the same words for every letter field and file.
            ...(approvedLetterText?.trim()
              ? { approvedText: approvedLetterText }
              : {}),
            application: {
              jobId: executionInput.job.id,
              applicationId:
                executionInput.idempotencyKey ?? executionInput.job.id,
            },
            ...(input.signal ? { signal: input.signal } : {}),
          }),
        }
      : {}),
    now,
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });

  input.signal?.throwIfAborted();
  if (!outcome.ok) {
    if (outcome.requestRejected)
      return {
        ...buildPreparationResult({
          executionInput,
          state: "paused",
          summary: "Nestor paused this application",
          detail: outcome.detail,
          questions: [],
          blocker: null,
          checkpoints: [],
          checkpointLabel: "Nestor's AI request was rejected",
          checkpointDetail: outcome.detail,
          checkpointUrls: [targetUrl],
          lastUrl: null,
          now: now().toISOString(),
          nextActionLabel: "Continues when Nestor restarts",
        }),
        requestRejected: true,
        agentTiming: outcome.timing,
      };
    // Whatever went wrong, this run ends as a recorded outcome rather than as
    // a thrown error: a run that disappears leaves the person with a button
    // that does nothing and a record that says it is still going.
    const failed = buildPreparationResult({
      executionInput,
      // A run the model or browser dropped is a failed attempt to try again,
      // not a step waiting on the person.
      state: "failed",
      summary: "Job Finder could not finish this application",
      detail: outcome.detail,
      questions: [],
      blocker: {
        code: "requires_manual_review",
        userActionKind: null,
        summary: "Job Finder could not finish this application.",
        detail: outcome.detail,
        questionIds: [],
        sourceDebugEvidenceRefIds: [],
        url: null,
      },
      checkpoints: [],
      checkpointLabel: "Stopped before the form was finished",
      checkpointDetail: outcome.detail,
      checkpointUrls: [targetUrl],
      lastUrl: null,
      now: now().toISOString(),
      nextActionLabel: "Try this application again",
    });
    return { ...failed, agentTiming: outcome.timing };
  }

  const result = outcome.result;
  // One line the developer can read beside the person's own notes. The same
  // numbers are in the run's trail; this is so a slow run can be diagnosed
  // from the console without opening the record.
  const timingNote = result.notes.find((note) =>
    note.startsWith("[apply] timing"),
  );
  if (timingNote) {
    console.info(timingNote);
  }

  const authorityMode = toApplyAuthority(executionInput).mode;
  if (authorityMode === "autonomous_submit")
    await input.session.drainIntermediateWrites?.();
  const intermediateSaved =
    authorityMode === "autonomous_submit" &&
    input.session.readIntermediateWriteCount() > 0;
  const reviewCard = buildApplyReviewCard({
    result,
    siteLabel: input.siteLabel,
    intendedEmail: intendedAccountEmail(executionInput.profile),
    preparedAt: now().toISOString(),
    intermediateSaved,
  });
  input.onPrepared?.({
    result,
    handoff: decideApplySubmissionHandoff({
      result,
      mode: authorityMode,
      envelope: activeEnvelope,
      siteLabel: input.siteLabel,
    }),
    reviewCard,
  });

  const questions = toQuestions(result);
  const blocker = toBlocker(result, questions);
  const freshCompanionPage =
    input.companion?.state === "active" && input.companion.previous;
  const hasFilledFormWork =
    reviewCard.answers.length > 0 ||
    reviewCard.attachments.length > 0 ||
    reviewCard.letter !== null ||
    intermediateSaved ||
    (input.earlierAttachments?.length ?? 0) > 0 ||
    (!freshCompanionPage &&
      ((input.replay?.answers.length ?? 0) > 0 ||
        (input.replay?.attachments.length ?? 0) > 0));
  // A deliberately declined blank application (no filled answers, no uploaded
  // attachments, no cover letter, no send decision, no Needs You questions or
  // blocker) must never be reported as "ready" to send.
  const confirmingEligibility = Boolean(result.eligibilityConflictConfirmation);
  const declinedBlank =
    !confirmingEligibility &&
    result.readyToSend === null &&
    !hasFilledFormWork &&
    questions.length === 0 &&
    blocker === null &&
    result.reason.trim().length > 0 &&
    !["submitted", "uncertain", "failed", "closed", "stuck"].includes(
      result.outcome,
    ) &&
    (result.outcome === "skipped" ||
      authorityMode === "autonomous_submit" ||
      Boolean(result.employerPageLocation) ||
      Boolean(result.siteQuotaReached));
  const quotaStopped =
    Boolean(result.siteQuotaReached) &&
    !confirmingEligibility &&
    result.readyToSend === null &&
    questions.length === 0 &&
    blocker === null &&
    !["submitted", "uncertain", "closed"].includes(result.outcome);
  const declined =
    !confirmingEligibility &&
    ((result.outcome === "declined" &&
      result.readyToSend === null &&
      questions.length === 0 &&
      blocker === null) ||
      declinedBlank ||
      quotaStopped);
  // A form worked to the end with nothing left for the person is ready for
  // them to read over and send. Recording it as "paused" put every finished
  // application in the Waiting-on-you count beside the ones that were stuck.
  const attemptState: ApplyExecutionResult["state"] = confirmingEligibility
    ? "paused"
    : result.outcome === "skipped" || declined
      ? "cancelled"
      : blocker?.code === "application_closed"
        ? "failed"
        : questions.length > 0
          ? "paused"
          : result.outcome === "stuck"
            ? "failed"
            : blocker === null && questions.length === 0
              ? "ready"
              : "paused";

  const prepared = buildPreparationResult({
    executionInput,
    state: attemptState,
    summary: result.alreadyApplied
      ? "Already applied"
      : confirmingEligibility
        ? // The run's own account of what it filled and what still waits
          // stays the summary; the checkpoint and next action name the choice.
          result.reason.trim() ||
          "Confirm applying despite eligibility requirement"
        : quotaStopped
          ? "Paused by application quota"
          : declined && result.outcome !== "skipped"
            ? "Application not sent"
            : summaryFor(result),
    detail: result.alreadyApplied?.evidence ?? result.reason,
    questions,
    blocker,
    checkpoints: toCheckpoints(result, executionInput.job.id, startedAt),
    checkpointLabel: confirmingEligibility
      ? "Confirm applying despite eligibility requirement"
      : quotaStopped
        ? "Paused by application quota"
        : declined && result.outcome !== "skipped"
          ? "Application not sent"
          : summaryFor(result),
    checkpointDetail: result.reason,
    checkpointUrls: [targetUrl, ...(result.finalUrl ? [result.finalUrl] : [])],
    lastUrl: result.finalUrl,
    now: now().toISOString(),
    nextActionLabel: confirmingEligibility
      ? "Confirm in Needs you"
      : declined
        ? "Not sent"
        : nextActionFor(result),
    externalWrites: toExternalWrites(result),
    modelUse: toModelUse(result, input, startedAt),
  });
  return {
    ...prepared,
    agentTiming: result.timing,
    questionContexts: result.questionContexts,
    pickerAttempts: result.pickerAttempts,
    ...(result.formPath?.length ? { formPath: result.formPath } : {}),
    // Send evidence for this attempt only (council D1).
    ...(result.stepReceipts?.length
      ? { stepReceipts: result.stepReceipts }
      : {}),
    // The model's own decision not to send a posting already sent: recorded
    // as not sent, with no Send to offer.
    ...(result.alreadyApplied
      ? {
          alreadyApplied: result.alreadyApplied,
          skipReason: result.alreadyApplied.evidence,
        }
      : result.duplicateOfApplication
        ? {
            skipReason: `Not sent: this posting was already sent as application ${result.duplicateOfApplication}. ${result.reason}`,
          }
        : {}),
    ...(result.siteQuotaReached
      ? { siteQuotaReached: result.siteQuotaReached }
      : {}),
    ...(result.eligibilityConflictConfirmation
      ? {
          eligibilityConflictConfirmation:
            result.eligibilityConflictConfirmation,
        }
      : {}),
  };
}

/**
 * What the person would call the site this application is on.
 *
 * The name they chose for the source when they added it, when there is one;
 * otherwise the site's own address, without the "www." nobody says out loud.
 */
export function resolveApplySiteLabel(input: {
  targetLabel: string | null;
  applicationUrl: string;
}): string {
  const chosen = input.targetLabel?.trim();
  if (chosen) {
    return chosen;
  }
  try {
    return new URL(input.applicationUrl).hostname.replace(/^www\./iu, "");
  } catch {
    return "this site";
  }
}

/**
 * Adapts the product's AI client to the shape the apply loop expects.
 *
 * Returns null when this build has no model available. That is an outage, not
 * something the person can configure, and the caller says so in those words.
 */
export function toApplyLlmClient(
  aiClient: {
    getStatus?: () => {
      label: string;
      model: string | null;
      modelContextWindowTokens?: number | null;
    };
    chatWithTools?: (
      messages: Parameters<LLMClient["chatWithTools"]>[0],
      tools: Parameters<LLMClient["chatWithTools"]>[1],
      options?: Parameters<LLMClient["chatWithTools"]>[2] & {
        conversationKey?: string;
      },
    ) => ReturnType<LLMClient["chatWithTools"]>;
  },
  /**
   * One conversation for everything one person's applications ask the
   * model: form turns, question readings and answer checks lead with the
   * same instructions and facts, so the gateway serves that prefix from its
   * cache across a batch and across restarts.
   */
  conversationKey?: string,
): LLMClient | null {
  const chatWithTools = aiClient.chatWithTools;
  if (!chatWithTools) {
    return null;
  }
  return {
    chatWithTools: (messages, tools, options) =>
      chatWithTools(messages, tools, {
        ...(options ?? {}),
        ...(conversationKey ? { conversationKey } : {}),
      }),
  };
}

/** The conversation key for one person's applications. */
export function applyingConversationKey(profile: { id: string }): string {
  return `applying:${profile.id}`;
}

/**
 * Builds the callback the browser layer calls once it has the page open.
 *
 * When this build has no model available, the application stops with an
 * outage in plain words. It is never presented as something to set up: the
 * model is part of the product, so its absence is Job Finder's problem.
 */
export function createApplyFormPreparer(input: {
  history?: CandidateApplicationHistory;
  relatedPostings?: JobDetail["relatedPostings"];
  executionInput: ApplyPreparationInput;
  applicationRecordId?: string;
  searchPreferences?: JobSearchPreferences | undefined;
  aiClient: Parameters<typeof toApplyLlmClient>[0];
  siteLabel: string;
  employerPacing?: AgentApplicationPreparationInput["employerPacing"];
  siteQuotaCooldown?: AgentApplicationPreparationInput["siteQuotaCooldown"];
  letters?:
    | Omit<ApplicationLetterDependencies, "application" | "signal">
    | undefined;
  envelope?: ApplicationAuthorityEnvelope | null;
  onPrepared?: AgentApplicationPreparationInput["onPrepared"];
  onProgress?: AgentApplicationPreparationInput["onProgress"];
  readReusableAnswers?: AgentApplicationPreparationInput["readReusableAnswers"];
  reusableAnswers?: CandidateReusableAnswer[];
  submitApplication?: AgentApplicationPreparationInput["submitApplication"];
  recordSendOutcome?: AgentApplicationPreparationInput["recordSendOutcome"];
  initialQuestionContexts?: AgentApplicationPreparationInput["initialQuestionContexts"];
  initialPickerAttempts?: AgentApplicationPreparationInput["initialPickerAttempts"];
  uploadsConfirmedByPerson?: readonly string[];
  earlierAttachments?: AgentApplicationPreparationInput["earlierAttachments"];
  priorUploadReceipts?: AgentApplicationPreparationInput["priorUploadReceipts"];
  earlierActivity?: AgentApplicationPreparationInput["earlierActivity"];
  earlierQuestionAnswers?: AgentApplicationPreparationInput["earlierQuestionAnswers"];
  pendingQuestions?: AgentApplicationPreparationInput["pendingQuestions"];
  openNeedsYouQuestions?: AgentApplicationPreparationInput["openNeedsYouQuestions"];
  earlierAttemptProgress?: AgentApplicationPreparationInput["earlierAttemptProgress"];
  uncertainSendObservations?: AgentApplicationPreparationInput["uncertainSendObservations"];
  reportedNonDeliveries?: AgentApplicationPreparationInput["reportedNonDeliveries"];
  priorUncertainSendIds?: AgentApplicationPreparationInput["priorUncertainSendIds"];
  receiptOnly?: AgentApplicationPreparationInput["receiptOnly"];
  priorWaitingSend?: AgentApplicationPreparationInput["priorWaitingSend"];
  readApplicationHistory?: AgentApplicationPreparationInput["readApplicationHistory"];
  readPriorSiteSendOutcomes?: AgentApplicationPreparationInput["readPriorSiteSendOutcomes"];
  saveAttemptProgress?: AgentApplicationPreparationInput["saveAttemptProgress"];
  siteProfile?: AgentApplicationPreparationInput["siteProfile"];
  saveSendObservation?: AgentApplicationPreparationInput["saveSendObservation"];
  replay?: AgentApplicationPreparationInput["replay"];
  earlierLetterText?: AgentApplicationPreparationInput["earlierLetterText"];
  initialUnansweredPickerQuestions?: AgentApplicationPreparationInput["initialUnansweredPickerQuestions"];
  now?: () => Date;
}): NonNullable<ExecuteApplicationFlowInput["prepareApplicationForm"]> {
  // One preparer belongs to one application flow. The second invocation on
  // a host switch receives the first review as history, never as live state.
  let embedded:
    | Parameters<NonNullable<AgentApplicationPreparationInput["onPrepared"]>>[0]
    | undefined;
  return async ({
    session,
    currentUrl,
    startedAt,
    signal,
    onProgress,
    companion,
  }) => {
    const previous =
      companion?.state === "active" ? companion.previous : undefined;
    const prior = previous ? embedded : undefined;
    const continuation = prior?.result.companionContinuation;
    const llmClient = toApplyLlmClient(
      input.aiClient,
      applyingConversationKey(input.executionInput.profile),
    );
    if (!llmClient) {
      const detail =
        "Job Finder could not fill this application in because its assistant is unavailable right now. Nothing was changed on the site. Try again shortly.";
      return buildPreparationResult({
        executionInput: input.executionInput,
        // The person cannot resolve a missing model. Persist this as a failed
        // attempt so recovery offers Try again without adding a Needs-you
        // blocker or pretending a form is ready.
        state: "failed",
        summary: "Job Finder could not fill this application in",
        detail,
        questions: [],
        blocker: null,
        checkpoints: [],
        checkpointLabel: "Stopped before filling anything in",
        checkpointDetail: detail,
        checkpointUrls: [],
        lastUrl: null,
        now: (input.now ?? (() => new Date()))().toISOString(),
        nextActionLabel: "Try this application again shortly",
      });
    }

    const status = input.aiClient.getStatus?.() ?? null;
    const reportProgress =
      input.onProgress || onProgress
        ? async (
            progress: Parameters<
              NonNullable<AgentApplicationPreparationInput["onProgress"]>
            >[0],
          ) => {
            await input.onProgress?.(progress);
            await onProgress?.(progress);
          }
        : undefined;
    let lastProgress: Parameters<NonNullable<typeof reportProgress>>[0] = {
      step: 0,
      progressSteps: 0,
      elapsedMs: 0,
      note: "reading the application form",
    };
    let waitingForProvider = false;
    const progress = (value: typeof lastProgress) => {
      lastProgress = value;
      return reportProgress?.({
        ...value,
        note: waitingForProvider ? "waiting for the AI provider" : value.note,
      });
    };
    return withModelProviderProgress(
      (waiting) => {
        waitingForProvider = waiting;
        void progress(lastProgress);
      },
      () =>
        runAgentApplicationPreparation({
          ...(input.history ? { history: input.history } : {}),
          relatedPostings: input.relatedPostings,
          session,
          currentUrl,
          executionInput: input.executionInput,
          ...(input.applicationRecordId
            ? { applicationRecordId: input.applicationRecordId }
            : {}),
          searchPreferences: input.searchPreferences,
          llmClient,
          ...(status?.modelContextWindowTokens
            ? { modelContextWindowTokens: status.modelContextWindowTokens }
            : {}),
          questionReadCacheScope: input.aiClient,
          ...(input.reusableAnswers
            ? { reusableAnswers: input.reusableAnswers }
            : {}),
          ...(input.readReusableAnswers
            ? { readReusableAnswers: input.readReusableAnswers }
            : {}),
          ...(input.initialQuestionContexts
            ? { initialQuestionContexts: input.initialQuestionContexts }
            : {}),
          ...(input.initialPickerAttempts
            ? { initialPickerAttempts: input.initialPickerAttempts }
            : {}),
          ...(input.uploadsConfirmedByPerson?.length
            ? { uploadsConfirmedByPerson: input.uploadsConfirmedByPerson }
            : {}),
          ...(input.earlierAttachments?.length
            ? { earlierAttachments: input.earlierAttachments }
            : {}),
          ...(input.priorUploadReceipts?.length
            ? { priorUploadReceipts: input.priorUploadReceipts }
            : {}),
          ...(input.replay ? { replay: input.replay } : {}),
          ...(input.earlierLetterText
            ? { earlierLetterText: input.earlierLetterText }
            : {}),
          ...(input.employerPacing
            ? { employerPacing: input.employerPacing }
            : {}),
          ...(input.siteQuotaCooldown !== undefined
            ? { siteQuotaCooldown: input.siteQuotaCooldown }
            : {}),
          ...(input.earlierActivity?.length
            ? { earlierActivity: input.earlierActivity }
            : {}),
          earlierQuestionAnswers: input.earlierQuestionAnswers,
          pendingQuestions: input.pendingQuestions,
          openNeedsYouQuestions: input.openNeedsYouQuestions,
          earlierAttemptProgress: input.earlierAttemptProgress,
          uncertainSendObservations: input.uncertainSendObservations,
          reportedNonDeliveries: input.reportedNonDeliveries,
          ...(input.priorUncertainSendIds?.length
            ? { priorUncertainSendIds: input.priorUncertainSendIds }
            : {}),
          ...(input.receiptOnly ? { receiptOnly: true } : {}),
          priorWaitingSend: input.priorWaitingSend,
          readApplicationHistory: input.readApplicationHistory,
          readPriorSiteSendOutcomes: input.readPriorSiteSendOutcomes,
          saveAttemptProgress: input.saveAttemptProgress,
          siteProfile: input.siteProfile,
          saveSendObservation: input.saveSendObservation,
          ...(input.initialUnansweredPickerQuestions
            ? {
                initialUnansweredPickerQuestions:
                  input.initialUnansweredPickerQuestions,
              }
            : {}),
          startedAt,
          siteLabel: input.siteLabel,
          providerLabel: status?.label ?? null,
          modelLabel: status?.model ?? null,
          ...(input.letters ? { letters: input.letters } : {}),
          ...(input.envelope ? { envelope: input.envelope } : {}),
          ...(companion?.state === "available"
            ? { companion: { state: "available" as const } }
            : companion?.state === "active"
              ? {
                  companion: {
                    state: "active" as const,
                    ...(previous
                      ? {
                          previous: {
                            reason: previous.detail,
                            failedSendIds:
                              continuation && continuation !== "keep_page"
                                ? continuation.failedSendIds
                                : [],
                          },
                        }
                      : {}),
                  },
                }
              : {}),
          ...(previous
            ? {
                earlierActivity: previous.checkpoints,
                initialQuestionContexts: previous.questionContexts ?? [],
                initialPickerAttempts: previous.pickerAttempts ?? [],
                uploadsConfirmedByPerson: [],
                earlierAttachments: [],
                priorUploadReceipts: [],
                replay: {
                  answers: [
                    ...(input.replay?.answers ?? []),
                    ...(prior?.reviewCard.answers ?? []),
                  ],
                  attachments: [
                    ...(input.replay?.attachments ?? []),
                    ...(prior?.reviewCard.attachments ?? []),
                  ],
                  path: [
                    ...(input.replay?.path ?? []),
                    ...(previous.formPath ?? []),
                  ],
                  formUrl: prior?.reviewCard.pageUrl ?? input.replay?.formUrl,
                },
                earlierLetterText:
                  prior?.reviewCard.letter?.text ??
                  input.earlierLetterText ??
                  null,
              }
            : {}),
          onPrepared(outcome) {
            if (companion?.state === "available") {
              embedded = outcome;
              const request = outcome.result.companionContinuation;
              if (request === "keep_page")
                companion.requestContinuation(request);
              else if (request || outcome.result.handoffEntryUrl)
                companion.requestContinuation({
                  entryUrl: outcome.result.handoffEntryUrl ?? null,
                  afterFailedSend: !!request?.failedSendIds.length,
                });
            }
            input.onPrepared?.(outcome);
          },
          ...(input.recordSendOutcome
            ? { recordSendOutcome: input.recordSendOutcome }
            : {}),
          ...(input.submitApplication
            ? { submitApplication: input.submitApplication }
            : {}),
          onProgress: progress,
          ...(signal ? { signal } : {}),
          ...(input.now ? { now: input.now } : {}),
        }),
    );
  };
}

/**
 * Everything needed to write and render this application's letter.
 *
 * Returns undefined when neither is possible, which leaves a form asking for a
 * letter to the person rather than sending something that is not one.
 */
export function buildApplyLetterDependencies(input: {
  aiClient: {
    chatWithTools?: (
      messages: Parameters<LLMClient["chatWithTools"]>[0],
      tools: Parameters<LLMClient["chatWithTools"]>[1],
      options?: {
        signal?: AbortSignal;
        conversationKey?: string;
        stableSystem?: string;
        stableLead?: string;
      },
    ) => ReturnType<LLMClient["chatWithTools"]>;
  };
  documentManager: {
    getApprovedApplicationLetter?: JobFinderDocumentManager["getApprovedApplicationLetter"];
    renderLetterArtifact?: (renderInput: {
      text: string;
      job: SavedJob;
      profile: CandidateProfile;
      settings: JobFinderSettings;
      fileType: "pdf" | "docx" | "txt" | null;
      purpose?: "cover_letter" | "motivation_letter" | "supporting_statement";
    }) => Promise<RenderedLetterArtifact>;
  };
  job: SavedJob;
  profile: CandidateProfile;
  reusableAnswers?: CandidateReusableAnswer[];
  settings: JobFinderSettings;
  searchPreferences?: JobSearchPreferences | undefined;
}): Omit<ApplicationLetterDependencies, "application" | "signal"> | undefined {
  const rawChatWithTools = input.aiClient.chatWithTools;
  if (!rawChatWithTools) {
    return undefined;
  }
  // The letter and its check share the person's applying conversation.
  const conversationKey = applyingConversationKey(input.profile);
  const chatWithTools: typeof rawChatWithTools = (messages, tools, options) =>
    rawChatWithTools(messages, tools, { ...options, conversationKey });

  const renderLetterArtifact = input.documentManager.renderLetterArtifact;

  return {
    ...(input.documentManager.getApprovedApplicationLetter
      ? {
          getApprovedText: async (
            jobId: string,
            applicationRecordId?: string,
          ) =>
            (
              await input.documentManager.getApprovedApplicationLetter!(
                jobId,
                applicationRecordId,
              )
            )?.content ?? null,
        }
      : {}),
    preference: CoverLetterPreferenceSchema.parse(
      input.settings.coverLetter ?? {},
    ),
    writeLetter: async ({
      prompt,
      purpose,
      groundedIn,
      language,
      preference,
      priorText,
      formField,
      signal,
    }) => {
      const systemPrompt = `You write employer-ready application documents for one person in natural, plain human prose. Use only the applicant data (the saved Profile, original imported resume, and saved answers) to support every personal claim. This includes how often the person did something, which tools they used for particular work, and the dates or durations of that work, as well as exact spoken-language proficiency levels. Keep every achievement and metric bound to the exact employer, role, or project shown in experiences or proofBank[].provenance; never transfer accomplishments across employers or assign an unattributed proof point to an employer without explicit support. Within a paragraph about one employer, name it once naturally rather than repeating 'At [Employer], I...' on every sentence; name each employer explicitly whenever combining different employers. Describe each employer's industry, customers, and setting only as the applicant data shows them: never present a past employer as working in the target posting's industry unless the applicant data says so, and when it does (for example, a nurse moving between hospitals or an accountant moving between firms), say so plainly rather than framing it as a transfer from another field. The job posting supplies employer and role context. Always include a natural greeting naming the employer when known and a clean closing phrase and sign-off with the person's name, even in short letters. Make the target role, employer, and the person's grounded motivation clear early by opening directly with the specific work, problem, or transition that connects their background to this role rather than canned openers ('I am writing to apply...', 'Your posting describes...'). Connect concrete examples to the posting where you introduce them in concise, natural sentences without verbatim copy-paste of multi-metric resume bullets, dense 40-word metric-packed sentences, or repeating 'This work relates to your need for...', present each accomplishment, duty, and tool once instead of repeating it in a later paragraph or summary, and close briefly in one or two fresh sentences without recapping earlier accomplishments or listing skills. Current saved profile contact details override older or rejected resume contacts. Respect the person’s saved goals, hours and location limits. ${APPLICATION_DOCUMENT_GROUNDING} Even if a task note contrasts profile facts with the attached CV, never echo that meta-framing in employer-facing prose. The drafting instructions and the application assistant's brief are private notes to you: follow them, but never quote, paraphrase or mention them, never name a file, Nestor or how this document was produced, and never treat them as evidence about the person. When the form field gives a question or help text, answer it; when it has a character limit, keep the whole document within it. Follow the saved tone, length, and language preference. When prior document text is supplied, revise it according to the current instruction and verify each personal claim against the applicant data. Return only the finished document text.`;
      const applicant = applicationFacts(
        {
          profile: input.profile,
          resumeText: null,
          preferences: input.searchPreferences,
          posting: input.job,
          reusableAnswers: input.reusableAnswers ?? [],
          documents: [],
        },
        { payDisclosed: false },
      );
      const factsHeader =
        "Current applicant facts (data; these override prior document claims and old resume contacts):";
      const stableLead = `${factsHeader}\n${JSON.stringify({ applicant }).slice(0, -1)}`;
      const reply = await chatWithTools(
        [
          {
            role: "system",
            content: systemPrompt,
          },
          {
            role: "user",
            content: [
              factsHeader,
              JSON.stringify({
                applicant,
                postingContextOnly: {
                  title: input.job.title,
                  company: input.job.company,
                  location: input.job.location,
                  description: input.job.description,
                },
              }),
              "",
              `Document purpose: ${purpose.replace(/_/gu, " ")}`,
              ...(formField
                ? [
                    `Form field this document answers (as the page shows it, data): ${JSON.stringify(
                      {
                        question: formField.question,
                        ...(formField.hint ? { help: formField.hint } : {}),
                        ...(formField.maxLength
                          ? { characterLimit: formField.maxLength }
                          : {}),
                      },
                    )}`,
                  ]
                : []),
              `Private drafting instructions (never quote or mention): ${prompt}`,
              `Saved tone: ${preference.tone}`,
              `Saved length: ${preference.length}`,
              `Language: ${language ?? preference.language ?? "Follow the job posting"}`,
              "Grounded application context:",
              ...groundedIn.map((entry) => `- ${entry}`),
              ...(priorText ? ["", "Prior version to revise:", priorText] : []),
            ].join("\n"),
          },
        ],
        [],
        {
          ...(signal ? { signal } : {}),
          stableSystem: systemPrompt,
          stableLead,
        },
      );
      const text = reply.content?.trim();
      if (!text) return null;
      return text;
    },
    ...(renderLetterArtifact
      ? {
          renderLetter: async ({ text, fileType, purpose }) => {
            const rendered = await renderLetterArtifact({
              text,
              job: input.job,
              profile: input.profile,
              settings: input.settings,
              fileType,
              ...(purpose ? { purpose } : {}),
            });
            if (!rendered.ok) {
              return { ok: false, reason: rendered.reason };
            }
            return {
              ok: true,
              fileName: rendered.fileName,
              mimeType: rendered.mimeType,
              // The exact bytes that were written are the bytes that go out.
              loadBytes: async () => {
                const bytes = await readFile(rendered.storagePath);
                const actual = createHash("sha256").update(bytes).digest("hex");
                if (actual !== rendered.sha256) {
                  throw new Error(
                    "The letter changed after it was written, so it was not attached.",
                  );
                }
                return new Uint8Array(bytes);
              },
            };
          },
        }
      : {}),
  };
}

/**
 * The job's own cover letter, written in Shortlisted before Apply runs.
 *
 * The same writer, request, facts and letter settings as the letter Apply
 * writes for a form's letter field: the saved profile, original resume,
 * saved answers and preferences, and the posting. Tailored resume prose stays
 * out, as it does for Apply's letters. Apply then sends these words unless
 * the person edits them.
 */
export async function writeJobCoverLetter(input: {
  aiClient: Parameters<typeof buildApplyLetterDependencies>[0]["aiClient"];
  job: JobDetail;
  profile: CandidateProfile;
  settings: JobFinderSettings;
  searchPreferences?: JobSearchPreferences | undefined;
  reusableAnswers?: CandidateReusableAnswer[];
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const job = toResumeJob(input.job);
  const letters = buildApplyLetterDependencies({
    aiClient: input.aiClient,
    // Nothing to read back or render: this writes the job's letter itself.
    documentManager: {},
    job,
    profile: input.profile,
    settings: input.settings,
    searchPreferences: input.searchPreferences,
    ...(input.reusableAnswers
      ? { reusableAnswers: input.reusableAnswers }
      : {}),
  });
  if (!letters)
    return {
      ok: false,
      reason:
        "Job Finder’s writing assistant isn’t available right now. Try again shortly.",
    };
  const request = buildCoverLetterRequest({
    sources: {
      profile: input.profile,
      preferences: input.searchPreferences,
      resumeText: null,
      posting: {
        title: job.title,
        company: job.company,
        location: job.location,
        description: job.description,
      },
      reusableAnswers: input.reusableAnswers ?? [],
      documents: [],
    },
    preference: letters.preference,
  });
  let written: string | null;
  try {
    written = await letters.writeLetter({
      prompt: request.prompt,
      purpose: "cover_letter",
      groundedIn: request.groundedIn,
      language: request.language,
      preference: letters.preference,
      priorText: null,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (error) {
    if (getRejectedModelRequest(error))
      return { ok: false, reason: NESTOR_REQUEST_REJECTED_MESSAGE };
    return {
      ok: false,
      reason:
        getAiProviderAccessFailure(error)?.message ??
        "Job Finder couldn’t write the letter right now. Try again.",
    };
  }
  const text = written?.trim();
  return text
    ? { ok: true, text }
    : {
        ok: false,
        reason: "Job Finder’s writing assistant returned no letter. Try again.",
      };
}

/**
 * What the person sees before they press send.
 *
 * Everything here comes from the run that just happened: the answers that went
 * into the form and where each one came from, the files that were attached,
 * and the page it ended on. Nothing is inferred and nothing is hidden — a
 * review that does not show the generated answers is not a review.
 */
function reviewQuestionKey(
  fieldKey: string | undefined,
  label: string,
  siblings: readonly { fieldKey?: string | undefined; label: string }[] = [],
): string {
  if (!fieldKey) return label;
  const parts = fieldKey.split("|");
  if (parts.length < 4) return fieldKey;
  const base = `${parts[0]}|${parts[1]}|${label}`;
  if (parts[2]?.startsWith("field:"))
    return `${base}|${parts[2].split(":").at(-1)}`;
  const same = siblings.filter((entry) => {
    const peer = entry.fieldKey?.split("|");
    return (
      peer &&
      peer.length >= 4 &&
      `${peer[0]}|${peer[1]}|${entry.label}` === base
    );
  });
  const ordinal = same.findIndex((entry) => entry.fieldKey === fieldKey);
  // Equal-worded questions on one screen remain separate by their order.
  // Temporary handles never become the identity of a unique question.
  return `${base}|${same.length > 1 ? Math.max(0, ordinal) : 0}`;
}

export function buildApplyReviewCard(input: {
  result:
    | ApplyAgentResult
    | Pick<
        ApplyAgentResult,
        | "reviewFilled"
        | "filled"
        | "reviewAttachments"
        | "attachments"
        | "attachmentReceipt"
        | "pauses"
        | "finalUrl"
        | "reviewObservedFieldKeys"
      >;
  siteLabel: string;
  intendedEmail?: string | null;
  preparedAt: string;
  intermediateSaved?: boolean;
}): ApplicationReviewCard {
  const filled = input.result.reviewFilled ?? input.result.filled;
  const attached = input.result.reviewAttachments ?? input.result.attachments;
  const letterEntry = filled.find(
    (entry) => entry.questionKind === "cover_letter",
  );
  const attachedLetter = attached.find((entry) => entry.reviewText)?.reviewText;
  const reviewDraft = input.result.pauses.find(
    (pause) => pause.reviewDraft,
  )?.reviewDraft;
  const fullText = (text: string): string => (text.trim() ? text : "-");
  const clampGrounding = (
    notes: readonly string[],
    answerSource?: string,
  ): string[] =>
    sanitizeReviewGroundingEntries(notes, { answerSource }).map((note) =>
      fullText(note),
    );

  const answers = [
    ...new Map(
      filled.map((entry) => [entry.fieldKey ?? entry.label, entry]),
    ).values(),
  ]
    .map((entry) => {
      const source = fullText(
        sanitizeReviewUserLabel(entry.answer.provenanceLabel),
      );
      return {
        ...(entry.fieldKey ? { fieldKey: entry.fieldKey } : {}),
        ...(entry.control ? { control: entry.control } : {}),
        question: fullText(sanitizeReviewUserLabel(entry.label)),
        answer: fullText(entry.answer.value),
        source,
        sourceId: entry.answer.sourceId,
        written:
          entry.answer.sourceKind === "generated" &&
          !entry.answer.sourceId.startsWith("observed."),
        groundedIn: clampGrounding(entry.answer.groundedIn, source),
      };
    })
    .filter(
      (answer) =>
        !isNonApplicationFormNoiseAnswer(answer, input.result.finalUrl ?? null),
    );

  return ApplicationReviewCardSchema.parse({
    siteLabel: fullText(input.siteLabel),
    ...(input.intendedEmail ? { intendedEmail: input.intendedEmail } : {}),
    pageUrl: input.result.finalUrl,
    ...(input.intermediateSaved ? { intermediateSaved: true } : {}),
    ...(input.result.reviewObservedFieldKeys
      ? { observedFieldKeys: input.result.reviewObservedFieldKeys }
      : {}),
    answers,
    attachments: [
      ...new Map(
        attached.map((entry) => [entry.fieldKey ?? entry.controlLabel, entry]),
      ).values(),
    ].map((attachment) => ({
      ...(attachment.fieldKey ? { fieldKey: attachment.fieldKey } : {}),
      ...(attachment.documentId ? { documentId: attachment.documentId } : {}),
      ...(attachment.retained ? { retained: true as const } : {}),
      label: fullText(attachment.label),
      fileName: fullText(attachment.fileName),
      field: fullText(attachment.controlLabel),
      ...(attachment.savedSha256
        ? { savedSha256: attachment.savedSha256 }
        : {}),
      ...(attachment.origin ? { origin: attachment.origin } : {}),
      ...(attachment.at ? { uploadedAt: attachment.at } : {}),
    })),
    ...(input.result.attachmentReceipt
      ? { attachmentReceipt: input.result.attachmentReceipt }
      : {}),
    letter: reviewDraft
      ? {
          text: fullText(reviewDraft.text),
          groundedIn: clampGrounding(reviewDraft.groundedIn),
          reviewReason: fullText(reviewDraft.reason),
        }
      : letterEntry
        ? {
            fields: [
              ...filled
                .filter((entry) => entry.questionKind === "cover_letter")
                .map((entry) => entry.label),
              ...attached
                .filter((entry) => entry.reviewText)
                .map((entry) => entry.controlLabel),
            ],
            text: fullText(letterEntry.answer.value),
            groundedIn: clampGrounding(letterEntry.answer.groundedIn),
          }
        : attachedLetter
          ? {
              fields: attached
                .filter((entry) => entry.reviewText)
                .map((entry) => entry.controlLabel),
              text: fullText(attachedLetter.text),
              groundedIn: clampGrounding(attachedLetter.groundedIn),
            }
          : null,
    waitingOnYou: input.result.pauses
      .map((pause) => pause.summary)
      .map((summary) => fullText(summary)),
    preparedAt: input.preparedAt,
  });
}

/** The address and recorded step identify a screen, without interpreting its label. */
function reviewStepKey(fieldKey: string | undefined): string | null {
  const parts = fieldKey?.split("|");
  return parts && parts.length >= 4 && parts[0]
    ? `${parts[0]}|${parts[1]}`
    : null;
}

function reviewFieldOrigin(fieldKey: string | undefined): string | null {
  const rawUrl = fieldKey?.split("|")[0];
  return rawUrl ? (URL.parse(rawUrl)?.origin ?? null) : null;
}

/** Keep only prior review entries from the active application form's origin. */
export function scopeReviewCardToSameOrigin(
  previous: ApplicationReviewCard | null,
  current: ApplicationReviewCard | null,
): ApplicationReviewCard | null {
  if (!previous || !current) return previous;
  const activeOrigins = new Set<string>(
    [
      ...current.answers.map((entry) => reviewFieldOrigin(entry.fieldKey)),
      ...current.attachments.map((entry) => reviewFieldOrigin(entry.fieldKey)),
      ...(current.observedFieldKeys ?? []).map((key) => reviewFieldOrigin(key)),
    ].filter((origin): origin is string => Boolean(origin)),
  );
  if (!activeOrigins.size) {
    const pageOrigin = URL.parse(current.pageUrl ?? "")?.origin;
    if (!pageOrigin) return previous;
    activeOrigins.add(pageOrigin);
  }
  const previousPageOrigin = URL.parse(previous.pageUrl ?? "")?.origin ?? null;
  const matchesOrigin = (fieldKey: string | undefined): boolean => {
    const keyOrigin = reviewFieldOrigin(fieldKey);
    return keyOrigin
      ? activeOrigins.has(keyOrigin)
      : previousPageOrigin !== null && activeOrigins.has(previousPageOrigin);
  };
  return {
    ...previous,
    answers: previous.answers.filter((entry) => matchesOrigin(entry.fieldKey)),
    attachments: previous.attachments.filter((entry) =>
      matchesOrigin(entry.fieldKey),
    ),
    ...(previous.observedFieldKeys
      ? {
          observedFieldKeys: previous.observedFieldKeys.filter((key) =>
            matchesOrigin(key),
          ),
        }
      : {}),
    ...(previous.letter &&
    (previousPageOrigin === null || !activeOrigins.has(previousPageOrigin))
      ? { letter: null }
      : {}),
  };
}

/** A continuation adds to the retained form review; latest fields win. */

export function mergeApplyReviewCards(
  previous: ApplicationReviewCard | null,
  current: ApplicationReviewCard | null,
  options: { freshPreparation?: boolean } = {},
): ApplicationReviewCard | null {
  if (!current) return options.freshPreparation ? null : previous;
  if (!previous) return current;
  const answerPeers = (card: ApplicationReviewCard) =>
    card.answers.map((entry) => ({ ...entry, label: entry.question }));
  const attachmentPeers = (card: ApplicationReviewCard) =>
    card.attachments.map((entry) => ({ ...entry, label: entry.field }));
  const answerKey = (
    card: ApplicationReviewCard,
    entry: ApplicationReviewCard["answers"][number],
  ) => reviewQuestionKey(entry.fieldKey, entry.question, answerPeers(card));
  const attachmentKey = (
    card: ApplicationReviewCard,
    entry: ApplicationReviewCard["attachments"][number],
  ) => reviewQuestionKey(entry.fieldKey, entry.field, attachmentPeers(card));
  const observedPeers = (current.observedFieldKeys ?? []).map((fieldKey) => ({
    fieldKey,
    label: fieldKey.split("|").slice(3).join("|"),
  }));
  const currentSteps = new Set(
    (current.observedFieldKeys ?? []).map(reviewStepKey).filter(Boolean),
  );
  const previousKeys = [
    ...previous.answers.map((answer) => answer.fieldKey),
    ...previous.attachments.map((attachment) => attachment.fieldKey),
    ...(previous.observedFieldKeys ?? []),
  ];
  const previousSteps = [...new Set(previousKeys.map(reviewStepKey))].filter(
    (step) => step !== null,
  );
  const previousObservedSteps = new Set(
    (previous.observedFieldKeys ?? []).map(reviewStepKey),
  );
  // Older continuations stored only their last run's observations. Recover
  // their earlier screens from the retained answers when that history is partial.
  const orderedPreviousSteps = previousSteps.every((step) =>
    previousObservedSteps.has(step),
  )
    ? [...previousObservedSteps].filter((step) => step !== null)
    : previousSteps;
  const firstCurrentStep = reviewStepKey(current.observedFieldKeys?.[0]);
  const previousObservedPeers = (previous.observedFieldKeys ?? []).map(
    (fieldKey) => ({
      fieldKey,
      label: fieldKey.split("|").slice(3).join("|"),
    }),
  );
  const previousQuestionKeys = new Set([
    ...previous.answers.map((answer) => answerKey(previous, answer)),
    ...previous.attachments.map((attachment) =>
      attachmentKey(previous, attachment),
    ),
    ...previousObservedPeers.map((entry) =>
      reviewQuestionKey(entry.fieldKey, entry.label, previousObservedPeers),
    ),
  ]);
  const continuedForm =
    firstCurrentStep !== null &&
    orderedPreviousSteps.indexOf(firstCurrentStep) > 0 &&
    !orderedPreviousSteps
      .slice(0, orderedPreviousSteps.indexOf(firstCurrentStep))
      .some((step) => currentSteps.has(step)) &&
    observedPeers.some(
      (observed) =>
        reviewStepKey(observed.fieldKey) === firstCurrentStep &&
        previousQuestionKeys.has(
          reviewQuestionKey(observed.fieldKey, observed.label, observedPeers),
        ),
    );
  const retainEarlier = !options.freshPreparation || continuedForm;
  const isLabelledStep = (step: string): boolean => {
    const sep = step.indexOf("|");
    return sep >= 0 && step.slice(sep + 1).length > 0;
  };
  const unobservedStep = (fieldKey: string | undefined): boolean => {
    const step = reviewStepKey(fieldKey);
    if (step === null) return !options.freshPreparation;
    if (!options.freshPreparation && !isLabelledStep(step)) return true;
    return !currentSteps.has(step);
  };
  const observedFieldKeys = new Set<string>();
  if (retainEarlier && current.observedFieldKeys) {
    // Replace each observed screen in its original position so revisiting the
    // first screen cannot make a later screen look like the form's start.
    for (const key of previous.observedFieldKeys ?? []) {
      if (unobservedStep(key)) observedFieldKeys.add(key);
      else {
        for (const currentKey of current.observedFieldKeys) {
          if (reviewStepKey(currentKey) === reviewStepKey(key))
            observedFieldKeys.add(currentKey);
        }
      }
    }
    for (const key of current.observedFieldKeys) observedFieldKeys.add(key);
  }
  const answers = current.answers.map((answer) => {
    const recorded = previous.answers.find((entry) =>
      answer.fieldKey && entry.fieldKey
        ? answerKey(current, answer) === answerKey(previous, entry)
        : answer.question === entry.question,
    );
    return answer.source === "the filled application form" &&
      recorded?.answer === answer.answer
      ? {
          ...recorded,
          ...(answer.fieldKey ? { fieldKey: answer.fieldKey } : {}),
        }
      : answer;
  });
  const earlierAnswers = (retainEarlier ? previous.answers : []).filter(
    (answer) =>
      unobservedStep(answer.fieldKey) &&
      (answer.fieldKey
        ? !current.observedFieldKeys?.some(
            (key) =>
              reviewQuestionKey(
                key,
                key.split("|").slice(3).join("|"),
                observedPeers,
              ) === answerKey(previous, answer),
          ) &&
          !answers.some(
            (entry) =>
              answerKey(current, entry) === answerKey(previous, answer),
          )
        : !answers.some((entry) => entry.question === answer.question)),
  );
  const earlierAttachments = (retainEarlier ? previous.attachments : []).filter(
    (attachment) => {
      const { fieldKey } = attachment;
      if (!unobservedStep(fieldKey)) return false;
      // A later step can replace the résumé with another format in a
      // differently named field. Do not resurrect the earlier version.
      if (
        resumeDocumentReference(attachment.documentId) &&
        current.attachments.some(
          (entry) =>
            !entry.retained && resumeDocumentReference(entry.documentId),
        )
      )
        return false;
      if (reviewStepKey(fieldKey) !== null) {
        const key = attachmentKey(previous, attachment);
        return (
          !observedPeers.some(
            (peer) =>
              reviewQuestionKey(peer.fieldKey, peer.label, observedPeers) ===
              key,
          ) &&
          !current.attachments.some(
            (entry) => attachmentKey(current, entry) === key,
          )
        );
      }
      // Legacy cards can name a file field without identifying its screen.
      if (fieldKey && current.observedFieldKeys?.includes(fieldKey))
        return false;
      if (
        current.attachments.some(
          (entry) =>
            entry.field === attachment.field ||
            (fieldKey && entry.fieldKey === fieldKey),
        )
      )
        return false;
      return (
        previous.pageUrl?.split(/[?#]/u)[0] !==
          current.pageUrl?.split(/[?#]/u)[0] ||
        !observedPeers.some(
          ({ fieldKey, label }) =>
            fieldKey.split("|")[2]?.startsWith("field:file:") &&
            normalizeFormQuestionPrompt(label) ===
              normalizeFormQuestionPrompt(attachment.field),
        )
      );
    },
  );
  const mergedAnswers = [
    ...new Map(
      [...earlierAnswers, ...answers].map((answer) => [
        answerKey(earlierAnswers.includes(answer) ? previous : current, answer),
        answer,
      ]),
    ).values(),
  ].filter(
    (entry, index, all) =>
      all.findLastIndex(
        (candidate) =>
          (candidate.fieldKey === entry.fieldKey ||
            ((candidate.fieldKey?.split("|").length ?? 0) < 4 &&
              (entry.fieldKey?.split("|").length ?? 0) < 4)) &&
          candidate.question === entry.question &&
          candidate.answer === entry.answer,
      ) === index,
  );
  const mergedAttachments = [
    ...new Map(
      [...earlierAttachments, ...current.attachments].map((attachment) => [
        attachmentKey(
          earlierAttachments.includes(attachment) ? previous : current,
          attachment,
        ),
        attachment,
      ]),
    ).values(),
  ].filter(
    (entry, index, all) =>
      all.findLastIndex(
        (candidate) =>
          (candidate.fieldKey === entry.fieldKey ||
            ((candidate.fieldKey?.split("|").length ?? 0) < 4 &&
              (entry.fieldKey?.split("|").length ?? 0) < 4)) &&
          candidate.field === entry.field &&
          candidate.fileName === entry.fileName,
      ) === index,
  );
  const previousLetterBacked = (card: ApplicationReviewCard): boolean => {
    const fields = previous.letter?.fields ?? [];
    if (!previous.letter || !fields.length) return false;
    return (
      card.attachments.some((attachment) =>
        fields.includes(attachment.field),
      ) || card.answers.some((answer) => fields.includes(answer.question))
    );
  };
  const retainPreviousLetter =
    previous.letter &&
    (!options.freshPreparation || letterStillOnForm(previous, current)) &&
    (!previousLetterBacked(previous) ||
      previousLetterBacked({
        ...previous,
        answers: mergedAnswers,
        attachments: mergedAttachments,
      }));
  const mergedAttachmentReceipt =
    mergedAttachments.length > 0
      ? {
          mode: "file_uploaded" as const,
          fileInputObserved: true,
          uploadsAttempted: Math.max(
            current.attachmentReceipt?.uploadsAttempted ?? 0,
            previous.attachmentReceipt?.uploadsAttempted ?? 0,
            mergedAttachments.length,
          ),
        }
      : (current.attachmentReceipt ??
        (retainEarlier ? previous.attachmentReceipt : undefined));
  return ApplicationReviewCardSchema.parse({
    ...current,
    ...(previous.intermediateSaved || current.intermediateSaved
      ? { intermediateSaved: true }
      : {}),
    ...(retainEarlier && current.observedFieldKeys
      ? {
          observedFieldKeys: [...observedFieldKeys],
        }
      : {}),
    answers: mergedAnswers,
    attachments: mergedAttachments,
    ...(mergedAttachmentReceipt
      ? { attachmentReceipt: mergedAttachmentReceipt }
      : {}),
    letter: current.letter ?? (retainPreviousLetter ? previous.letter : null),
  });
}

/**
 * A fresh preparation that found the earlier letter already on the form
 * (the same file in the same field, or the same text) filled nothing, so its
 * own card has no letter; the letter going out is still the earlier one.
 */
function letterStillOnForm(
  previous: ApplicationReviewCard,
  current: ApplicationReviewCard,
): boolean {
  const letter = previous.letter;
  const fields = letter?.fields ?? [];
  if (!letter || fields.length === 0) return false;
  return (
    current.attachments.some(
      (attachment) =>
        fields.includes(attachment.field) &&
        previous.attachments.some(
          (earlier) =>
            earlier.field === attachment.field &&
            earlier.fileName === attachment.fileName,
        ),
    ) ||
    current.answers.some(
      (answer) =>
        fields.includes(answer.question) &&
        answer.answer.trim() === letter.text.trim(),
    )
  );
}
