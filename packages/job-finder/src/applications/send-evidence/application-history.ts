import { type CandidateApplicationHistory } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import {
  type PriorSiteSendOutcome,
  priorSiteSendFacts,
} from "./prior-send-facts";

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
