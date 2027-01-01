import type { ApplyAgentConfig, ApplyAnswer } from "../types";
import { storedFacts } from "../facts/stored-facts";

/**
 * Resolve the source the model cited. The value on the page is recorded
 * separately, since a source can be adapted or combined with other facts.
 */
export function citedStoredSource(
  config: ApplyAgentConfig,
  sourceId: string,
): Pick<ApplyAnswer, "sourceKind" | "provenanceLabel"> | null {
  if (sourceId.startsWith("employerAnswer.")) {
    // The person's answer given for another role at this employer.
    const earlier = config.earlierQuestionAnswers?.find(
      (entry) => entry.storedFactId === sourceId && entry.priorRole,
    );
    return earlier?.priorRole
      ? {
          sourceKind: "answer_library",
          provenanceLabel: `your answer for ${earlier.priorRole.title} at ${earlier.priorRole.company}`,
        }
      : null;
  }
  if (
    !sourceId.startsWith("profile.") &&
    !sourceId.startsWith("answerLibrary.")
  )
    return null;
  const fact = storedFacts(config.sources, {
    payDisclosed: config.authority.salaryDisclosure === "answer_from_profile",
  }).find((entry) => entry.sourceId === sourceId);
  if (!fact) return null;
  const saved =
    fact.sourceKind === "answer_library"
      ? config.sources.reusableAnswers.find(
          (answer) => `answerLibrary.${answer.id}` === sourceId,
        )
      : undefined;
  return {
    sourceKind: fact.sourceKind,
    // The same words the review uses when a grounding note names this answer.
    provenanceLabel: saved
      ? `your saved answer "${saved.question}"`
      : fact.provenanceLabel,
  };
}
