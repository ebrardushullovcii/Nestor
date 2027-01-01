import { type CandidateReusableAnswer } from "@nestor/contracts";
import type { ApplyAnswerSources } from "../types";
import {
  applicationOwnerFacts,
  extractResumeSkillsFromText,
} from "./owner-facts";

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
