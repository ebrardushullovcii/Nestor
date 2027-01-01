import { applicationModelFactsMessages } from "../facts/model-facts";
import type { ApplyRun } from "../run/apply-run";
import { priorSiteSendMessages } from "../facts/earlier-attempts";

export type TurnFacts = ReturnType<typeof buildTurnFacts>;

/** The person's facts, history and open questions as the model reads them on this turn. */
export function buildTurnFacts(
  chat: {
    run: ApplyRun;
    openingSources: ApplyRun["config"]["sources"];
    origin: string;
    signInSessions: string;
    sharedGuidance: string;
  },
  snapshot: HistorySnapshot,
  formUrl: string | undefined,
  frozenUnrelatedHistory?: ReturnType<
    typeof applicationModelFactsMessages
  >["unrelatedHistoryPrefix"],
) {
  const { run, openingSources, origin, signInSessions, sharedGuidance } = chat;
  const outcomes = snapshot?.priorSiteSendOutcomes;
  const openQuestions =
    snapshot?.openNeedsYouQuestions ?? run.input.openNeedsYouQuestions;
  const facts = applicationModelFactsMessages(
    snapshot
      ? { ...openingSources, history: snapshot.history }
      : openingSources,
    run.input.authority.salaryDisclosure === "answer_from_profile",
    run.config.application.applicationRecordId,
    openQuestions,
    run.config.application.startingUrl,
    formUrl,
    frozenUnrelatedHistory,
  );
  const priorSiteSends = priorSiteSendMessages(
    outcomes?.length ? { origin, outcomes } : undefined,
  );
  const completeHistoryEnd = facts.completeHistory.at(-1);
  return {
    openQuestions,
    unrelatedHistoryPrefix: facts.unrelatedHistoryPrefix,
    // Ignore unrelated-employer updates and URL changes that do not alter
    // employer/posting/send/question facts so the provider KV prefix cache
    // stays intact and unrelated history blocks never shift or shrink mid-run.
    relevantFingerprint: JSON.stringify([
      facts.relevantFingerprint,
      priorSiteSends,
    ]),
    stableLeadBreakpoints: [
      facts.owner,
      ...(completeHistoryEnd ? [completeHistoryEnd] : []),
      ...(facts.savedAnswers ? [facts.savedAnswers] : []),
      ...(facts.openQuestions ? [facts.openQuestions] : []),
    ],
    messages: [
      facts.owner,
      ...facts.completeHistory,
      ...(facts.savedAnswers ? [facts.savedAnswers] : []),
      // Place job-independent rules and browser sign-in facts ahead of
      // volatile partialHistory/openQuestions/per-job blocks so prefix KV
      // caches stay warm across consecutive batch jobs and mid-run updates.
      ...(sharedGuidance ? [sharedGuidance] : []),
      signInSessions,
      ...(facts.partialHistory ? [facts.partialHistory] : []),
      ...(facts.openQuestions ? [facts.openQuestions] : []),
      facts.job,
      ...priorSiteSends,
    ].map((content) => ({ role: "user" as const, content })),
  };
}

export type HistorySnapshot = Awaited<ReturnType<ReadHistory>> | undefined;

export type ReadHistory = NonNullable<
  ApplyRun["config"]["readApplicationHistory"]
>;
