import type { ApplyAgentResult } from "@nestor/browser-agent";
import type {
  ApplicationAttemptBlocker,
  ApplicationAttemptQuestion,
  ApplicationAttemptCheckpoint,
  ApplicationAttemptExternalWriteEvidence,
  ApplyExecutionModelUse,
} from "@nestor/contracts";
import type { AgentApplicationPreparationInput } from "./apply-agent-preparation-input";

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
export function toQuestions(
  result: ApplyAgentResult,
): ApplicationAttemptQuestion[] {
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

export function toBlocker(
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

export function toCheckpoints(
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
export function toExternalWrites(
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
export function toModelUse(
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

export function nextActionFor(result: ApplyAgentResult): string {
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

export function summaryFor(result: ApplyAgentResult): string {
  return (
    result.reason.trim() ||
    "Job Finder stopped before finishing this application."
  );
}
