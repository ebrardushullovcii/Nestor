import {
  ApplyExecutionResultSchema,
  type ApplyExecutionResult,
  type ApplicationAttemptQuestion,
} from "@nestor/contracts";
import {
  inferConsentInterruptKind,
  type CatalogApplication,
  type ResultDraft,
  readCatalogApplication,
  type CatalogRun,
} from "./flow-inputs";

function resumeQuestion({
  job,
  now,
  resumeArtifact,
  resumeLabel,
}: CatalogRun): ApplicationAttemptQuestion {
  const { id, fileName } = resumeArtifact;
  return {
    id: `question_${job.id}_resume_upload`,
    prompt: "Upload the approved tailored resume.",
    kind: "resume",
    isRequired: true,
    detectedAt: now,
    answerOptions: [],
    suggestedAnswers: [
      {
        id: `suggested_answer_${job.id}_resume_upload`,
        text: fileName,
        sourceKind: "resume",
        sourceId: id,
        confidenceLabel: "user-approved resume",
        provenance: [
          {
            id: `answer_provenance_resume_${id}`,
            sourceKind: "resume",
            sourceId: id,
            label: resumeLabel,
            snippet: fileName,
          },
        ],
      },
    ],
    submittedAnswer: fileName,
    status: "submitted",
  };
}

const openedWithResume = ({ checkpoint, resumeArtifact }: CatalogRun) => [
  checkpoint(
    "open_listing",
    "Opened Easy Apply",
    "The catalog runtime validated the listing and started the Easy Apply flow.",
    "in_progress",
  ),
  checkpoint(
    "resume_attached",
    "Attached selected resume",
    `Attached the selected application resume '${resumeArtifact.fileName}'.`,
    "in_progress",
  ),
];

const resumeConsent = (
  { job, now, resumeArtifact, resumeLabel }: CatalogRun,
  run: string,
) => ({
  id: `consent_${job.id}_resume_use`,
  kind: "resume_use" as const,
  label: "Use the selected resume for this apply flow",
  status: "approved" as const,
  decidedAt: now,
  detail: `${resumeLabel} (${resumeArtifact.id}) stayed selected for this ${run}.`,
});

function resumeMissing(run: CatalogRun): ResultDraft {
  const refused =
    "The catalog runtime refused to continue without an approved resume export file path.";
  return {
    ...run.shared,
    state: "failed",
    summary: "Approved resume export is missing",
    detail:
      "The apply flow cannot continue until the selected application resume is available.",
    questions: [],
    blocker: run.blocker(
      "missing_resume",
      "The approved tailored resume export is missing.",
      refused,
    ),
    consentDecisions: [],
    nextActionLabel: "Re-export and approve the tailored resume",
    checkpoints: [
      ...run.resumed,
      {
        ...run.checkpoint(
          "asset_missing",
          "Resume export missing",
          refused,
          "failed",
        ),
        visualEvidence: run.visual.visualEvidence,
      },
    ],
  };
}

function pathUnsupported(run: CatalogRun): ResultDraft {
  const stopped =
    "The deterministic catalog runtime stopped before entering an unsupported or external branch.";
  return {
    ...run.shared,
    state: "unsupported",
    summary: "Easy Apply path is unsupported",
    detail: `${run.job.title} at ${run.job.company} no longer exposes a supported Easy Apply path for this slice.`,
    questions: [],
    blocker: run.blocker(
      "unsupported_apply_path",
      "The saved job no longer exposes a supported Easy Apply path.",
      stopped,
    ),
    consentDecisions: [],
    nextActionLabel: "Inspect the listing manually",
    checkpoints: [
      ...run.resumed,
      run.checkpoint(
        "unsupported",
        "Unsupported apply path",
        stopped,
        "unsupported",
      ),
    ],
  };
}

type ConsentKind = NonNullable<ReturnType<typeof inferConsentInterruptKind>>;

function describeConsent(kind: ConsentKind): { label: string; detail: string } {
  if (kind === "signup")
    return {
      label: "Continue into a sign-up step for this application",
      detail:
        "The page indicates that a sign-up step is required before the application can continue.",
    };
  if (kind === "existing_account_decision")
    return {
      label: "Choose whether to continue through an existing-account path",
      detail:
        "The page asks whether you already have an account, and the run cannot assume that answer.",
    };
  return {
    label: "Continue through the manual verification step for this application",
    detail:
      "The page requires a manual verification step before the application can continue.",
  };
}

function pausedForConsent(run: CatalogRun, kind: ConsentKind): ResultDraft {
  return {
    ...run.shared,
    state: "paused",
    summary: "Apply run paused for live consent",
    detail:
      "The application flow reached a consent-gated step that requires an explicit user decision before the run can continue.",
    questions: [resumeQuestion(run), ...run.questions],
    blocker: run.blocker(
      "missing_consent",
      "A consent-gated step needs a live user decision.",
      "The deterministic catalog runtime stopped before any consent-gated branch such as sign-up, account-choice, or manual verification.",
    ),
    consentDecisions: [
      resumeConsent(run, "run"),
      {
        id: `consent_${run.job.id}_consent_interrupt`,
        kind: "manual_follow_up",
        status: "requested",
        decidedAt: null,
        ...describeConsent(kind),
      },
    ],
    nextActionLabel:
      "Review the consent request and decide whether to continue or skip this job",
    checkpoints: [
      ...run.resumed,
      ...openedWithResume(run),
      run.checkpoint(
        "consent_pause",
        "Paused for consent",
        "The run reached a consent-gated step and stopped before any consent-required branch continued.",
        "paused",
      ),
    ],
  };
}

function preparedForReview(run: CatalogRun): ResultDraft {
  const { job, questions } = run;
  const asksMore = questions.length > 0;
  return {
    ...run.shared,
    state: "paused",
    summary: asksMore
      ? "Apply copilot paused for review-ready questions"
      : "Apply copilot paused before final submit",
    detail: asksMore
      ? `${job.company} asks for additional information. The copilot captured grounded suggestions, attached the approved resume, and paused for review before any final submit.`
      : "The approved tailored resume is attached and grounded profile answers are prepared. The copilot stopped before the final submit step.",
    questions: [resumeQuestion(run), ...questions],
    blocker: asksMore
      ? run.blocker(
          "requires_manual_review",
          "Additional questions are ready for review before final submit.",
          "The deterministic catalog runtime captured grounded suggestions, then paused without clicking the final submit button.",
          questions.map((question) => question.id),
        )
      : null,
    consentDecisions: [
      resumeConsent(run, "copilot run"),
      {
        id: `consent_${job.id}_autofill_profile`,
        kind: "autofill_profile",
        label: "Use saved profile details where the form requests them",
        status: "approved",
        decidedAt: run.now,
        detail: asksMore
          ? "Grounded suggestions were prepared for review-ready questions."
          : "Grounded profile fields were prepared without needing extra review.",
      },
    ],
    nextActionLabel: asksMore
      ? "Review the prepared answers and continue manually when ready"
      : "Review the prepared application and submit manually when ready",
    checkpoints: [
      ...run.resumed,
      ...openedWithResume(run),
      run.checkpoint(
        "prepared_for_review",
        asksMore
          ? "Captured review-ready questions"
          : "Prepared application for final review",
        asksMore
          ? "Grounded answer suggestions were captured and the run paused before final submit."
          : "The supported path reached the review step and paused before final submit.",
        "paused",
      ),
    ],
  };
}

/**
 * The catalog runtime answers from a fixture rather than a page, so it never
 * fills a form in, never sends one, and never needs the preparer a live run
 * supplies.
 */
export function executeCatalogApplicationFlow(
  input: CatalogApplication,
): ApplyExecutionResult {
  const run = readCatalogApplication(input);
  const { job, resumeArtifact } = input;
  const consentKind = inferConsentInterruptKind(job.description);
  const draft = !resumeArtifact.filePath.trim()
    ? resumeMissing(run)
    : job.applyPath !== "easy_apply" || !job.easyApplyEligible
      ? pathUnsupported(run)
      : consentKind !== null
        ? pausedForConsent(run, consentKind)
        : preparedForReview(run);
  return ApplyExecutionResultSchema.parse(draft);
}
