import {
  normalizeFormQuestionPrompt,
  type CandidateReusableAnswer,
} from "@nestor/contracts";
import { fieldNamesAnotherPerson } from "../answers/github-username";
import type { ApplyAnswerSources, ApplyFormControl } from "../types";
import {
  applicationOwnerFacts,
  extractResumeSkillsFromText,
} from "./owner-facts";
import { requiresSavedNationalityAnswer } from "../answers/countries";

export const RESIDENCE_COUNTRY_LABELS: readonly string[] = [
  "country",
  "country of residence",
  "residence country",
  "current country",
  "what country are you based in",
  "what is your current country of residence",
];
export const PROFILE_TEXT_FIELD_LABELS: Record<string, readonly string[]> = {
  "profile.summary": ["summary", "professional summary"],
  "profile.headline": ["headline", "professional headline"],
};
export function applicantContactGroup(control: ApplyFormControl): boolean {
  // Section names describe layout, not the person a leaf question refers to.
  // Reference/supervisor exclusions inspect the whole ancestry and still win.
  return (
    !fieldNamesAnotherPerson(control) &&
    !/\b(?:former|previous|maiden|birth)\b/iu.test(
      `${control.sectionPath?.join(" ") ?? ""} ${control.groupLabel} ${control.hint ?? ""} ${control.placeholder}`,
    )
  );
}
/** A typed applicant-country reading or an explicit residence label. */
export function isExplicitResidenceCountryControl(
  control: ApplyFormControl,
): boolean {
  const label = normalizeFormQuestionPrompt(control.label);
  return (
    ((label !== "country" &&
      RESIDENCE_COUNTRY_LABELS.includes(label) &&
      applicantContactGroup(control)) ||
      (control.answerTags?.kind === "residence_country" &&
        control.answerTags.sourceId === "profile.currentCountry")) &&
    !fieldNamesAnotherPerson(control) &&
    !requiresSavedNationalityAnswer(control.label) &&
    control.asksHiringCountry !== true
  );
}

/** Empty strings and lists carry no evidence; preserve explicit unknown, No and zero. */
export function serializeApplicationData(
  value: Record<string, unknown> | readonly unknown[],
): string {
  return JSON.stringify(value, (key, entry: unknown) =>
    key === "approvalMode" ||
    key === "humanReviewRequired" ||
    entry === "" ||
    (Array.isArray(entry) && entry.length === 0)
      ? undefined
      : entry,
  );
}

/**
 * Saved records, including marked suggestions, with this application's own
 * answers and exact visible questions first. Nothing is dropped for length:
 * a missing saved answer is a question asked again.
 */
export function relevantSavedAnswers(
  answers: readonly CandidateReusableAnswer[],
  questions: readonly string[] = [],
): CandidateReusableAnswer[] {
  const normalized = questions.map(normalizeFormQuestionPrompt);
  const words = new Set(
    normalized.flatMap((question) =>
      question.split(" ").filter((word) => word.length > 3),
    ),
  );
  const score = (answer: CandidateReusableAnswer) => {
    const question = normalizeFormQuestionPrompt(answer.question);
    return (
      (answer.id.startsWith("application_") ? 10000 : 0) +
      (normalized.includes(question) ? 1000 : 0) +
      question.split(" ").filter((word) => words.has(word)).length
    );
  };
  return [...answers].sort((left, right) => score(right) - score(left));
}

/**
 * The person's facts for one application, as the model reads them (ADR 0041).
 *
 * The model gets everything Job Finder knows about the person in one place and
 * answers the form from it; no rule picks an answer per field. Saved expected
 * pay describes their application preference, not their current pay or history.
 */
export function applicationFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
) {
  return {
    ...applicationOwnerFacts(sources),
    savedAnswers: applicationSavedAnswers(sources.reusableAnswers),
    ...applicationJobFacts(sources, options),
    applicationHistory: sources.history ?? { applications: [], tracker: [] },
  };
}

export function applicationSavedAnswers(
  answers: readonly CandidateReusableAnswer[],
) {
  return answers.map(({ id, ...saved }) => ({
    ...saved,
    storedFactId: `answerLibrary.${id}`,
  }));
}

export function applicationJobFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
) {
  const attachedSkills = sources.selectedResume?.skills?.length
    ? sources.selectedResume.skills
    : extractResumeSkillsFromText(sources.resumeText);
  const sameTextAsOriginalResume =
    Boolean(sources.resumeText) &&
    sources.resumeText === sources.profile.baseResume.textContent;
  return {
    attachedResume: {
      label: sameTextAsOriginalResume
        ? "Resume selected for this application (same text as originalResume.text)."
        : sources.selectedResume || sources.resumeText
          ? "Resume selected for this application."
          : "No selected resume information supplied.",
      ...sources.selectedResume,
      ...(attachedSkills.length > 0 ? { skills: attachedSkills } : {}),
      ...(sameTextAsOriginalResume
        ? { sameTextAsOriginalResume: true }
        : { text: sources.resumeText }),
    },
    payDisclosure: options.payDisclosed,
    listingDiscovery: sources.listingDiscovery,
    taskGuidance: sources.taskInstructions,
    applicationAutomationMode: sources.applicationAutomationMode,
    ...(sources.employerPacing
      ? { employerPacing: sources.employerPacing }
      : {}),
    ...(sources.siteQuotaCooldown
      ? { siteQuotaCooldown: sources.siteQuotaCooldown }
      : {}),
  };
}

/** An explicit answer on the retained application is the person's decision. */
export function isAnswerFromThisApplication(
  answer: CandidateReusableAnswer | null,
  application: { resultId?: string; applicationRecordId?: string },
  location: string | null,
): boolean {
  const scope = answer?.applicationScope;
  if (!scope) return false;
  if (scope.location && scope.location !== location) return false;
  return Boolean(
    (application.resultId && scope.resultId === application.resultId) ||
    (application.applicationRecordId &&
      scope.applicationRecordId === application.applicationRecordId),
  );
}
