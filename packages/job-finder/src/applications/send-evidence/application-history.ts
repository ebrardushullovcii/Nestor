import { type CandidateApplicationHistory } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import {
  type PriorSiteSendOutcome,
  priorSiteSendFacts,
} from "./prior-send-facts";

type ApplyHistorySnapshot = {
  origin: string;
  history: CandidateApplicationHistory;
  priorSiteSendOutcomes: PriorSiteSendOutcome[];
  openNeedsYouQuestions?: ReturnType<
    ApplicationStore["needsYou"]["openQuestions"]
  >;
};

/** Both views of a press come from one snapshot, including on receipt-only runs. */
export function createApplyHistoryReader(
  applications: ApplicationStore,
  company: string,
  { includeOpenQuestions = true } = {},
) {
  // The running conversation holds the snapshot it was given. A form left open
  // for the person must not keep a copy of the whole history once that ends.
  let last: WeakRef<ApplyHistorySnapshot> | undefined;
  return async (origin: string) => {
    const { history, outcomes, preflightOrigins } = applications.applyHistory();
    const cached = last?.deref();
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
    const snapshot: ApplyHistorySnapshot = {
      origin,
      history,
      priorSiteSendOutcomes,
      ...questions,
    };
    last = new WeakRef(snapshot);
    return snapshot;
  };
}
