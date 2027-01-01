import {
  type ApplyPreparationInput,
  resolveApplicationDocumentMimeType,
  resumeDocumentLabel,
  originalProfileResume,
} from "./apply-preparation-authority";
import type { runApplyAgent } from "@nestor/browser-agent";
import {
  type ApplyDocument,
  createApplyPageHands,
  type ApplyAuthority,
} from "@nestor/browser-agent";
import { loadVerifiedResumeBytes } from "@nestor/browser-runtime";
import type { AgentApplicationPreparationInput } from "./apply-agent-preparation-input";
import { browserAgentPermissionsOf } from "@nestor/contracts";
import { resolveListingCountry } from "../review/application-form-questions";

function toApplyDocuments(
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
export function applicationPageHands(
  input: AgentApplicationPreparationInput,
  now: () => Date,
) {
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
  return hands;
}

export function applyRunBindings(
  input: AgentApplicationPreparationInput,
  hands: ReturnType<typeof applicationPageHands>,
) {
  return {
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
  };
}

export function applyRunPermissions(
  input: AgentApplicationPreparationInput,
  resolvedReplay: Parameters<typeof runApplyAgent>[0]["replay"],
  activeAuthority: ApplyAuthority,
) {
  const { executionInput } = input;
  return {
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
  };
}

export function applyRunSources(
  input: AgentApplicationPreparationInput,
  approvedLetterText: string | null | undefined,
): Parameters<typeof runApplyAgent>[0]["sources"] {
  const { executionInput } = input;
  return {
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
  };
}

export function applyRunApplication(
  input: AgentApplicationPreparationInput,
  targetUrl: string,
  isContinuation: boolean,
  applicationInstructions: NonNullable<ApplyPreparationInput["instructions"]>,
): Parameters<typeof runApplyAgent>[0]["application"] {
  const { executionInput } = input;
  return {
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
  };
}
