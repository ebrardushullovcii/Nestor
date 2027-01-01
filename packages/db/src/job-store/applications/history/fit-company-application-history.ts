import {
  normalizeEmployerKey,
  type FitCompanyApplicationHistory,
  type FitCompanyRecordedOutcome,
} from "@nestor/contracts";
import { readCachedFitCompanyApplicationHistory } from "../../fit/fit-company-history-cache";
import type { JobStore } from "../../shared/store";
import { fitCompanyHistoryContext } from "./fit-company-history-context";
import { readFitApplicationAttempts } from "./fit-application-attempts";
import { readFitLedgerHistory } from "./fit-ledger-history";
import { readFitTrackerHistory } from "./fit-tracker-history";
import { readFitPostingHistory } from "./fit-posting-read-history";

function buildFitCompanyApplicationHistoryMap(
  store: JobStore,
  filterNames?: ReadonlySet<string>,
): Map<string, FitCompanyApplicationHistory> {
  const context = fitCompanyHistoryContext(filterNames);
  readFitApplicationAttempts(store, context);
  readFitLedgerHistory(store, context);
  readFitTrackerHistory(store, context);
  readFitPostingHistory(store, context);
  const { working } = context;
  const history = new Map<string, FitCompanyApplicationHistory>();
  for (const [name, facts] of working) {
    history.set(name, {
      ...(facts.priorPostingReads.length
        ? { priorPostingReads: facts.priorPostingReads }
        : {}),
      priorSends: facts.priorSends,
      priorStops: facts.priorStops,
      ...(facts.recordedOutcomes.length
        ? {
            recordedOutcomes:
              facts.recordedOutcomes as readonly FitCompanyRecordedOutcome[],
          }
        : {}),
    });
  }
  return history;
}

/**
 * Confirmed sends, stopped attempts, and recorded application/send/tracker
 * outcomes for the employers in a fit batch, including recorded form URLs
 * from application_details and send_outcomes.
 */
export function readFitCompanyApplicationHistory(
  store: JobStore,
  companies: readonly string[],
) {
  const names = new Set(companies.map(normalizeEmployerKey).filter(Boolean));
  if (!names.size) return new Map<string, FitCompanyApplicationHistory>();

  return readCachedFitCompanyApplicationHistory(
    store,
    names,
    buildFitCompanyApplicationHistoryMap,
  );
}
