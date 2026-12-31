import { ensureFactsSnapshot } from "../needs-you/answers/answer-facts-snapshot";
import { factsRecheckReview } from "../needs-you/answers/answer-recheck";
import { recordFactsRecheck } from "../needs-you/answers/answer-recheck-writes";
import { applicationContext } from "./application-context";
import { applicationHistoryReads } from "./application-history-reads";
import { applicationQueue } from "./application-queue";
import { applicationInstructions } from "./application-instructions";
import { receiptChecks } from "./receipt-checks";
import { applicationReceipts } from "./application-receipts";
import { applicationOrigins } from "./application-origins";
import { attemptResumeFiles } from "./attempt-resume-files";
import { attemptProgress } from "./attempt-progress";
import { preparationAccess } from "./preparation-access";
import { preparationWork } from "./preparation-work";
import { preparationReview } from "./preparation-review";
import { personSendFlags } from "./person-send-flags";
import { preparationRetry } from "./preparation-retry";
import { submissionStart } from "./submission-start";
import { submissionRecord } from "./submission-record";
import { uncertainSendResolution } from "./uncertain-send-resolution";
import { applicationLists } from "./application-lists";
import { applicationClaims } from "./application-claims";
import { applicationWorkOutcomes } from "./application-work-outcomes";
import { unsentOutcomes } from "./unsent-outcomes";

import { querySameUrlSendLedgerMatches } from "../sends/posting-send-ledger";

import { createPacingAndQuotaMethods } from "../sends/pacing-and-quota";
import type { JobStore } from "../shared/store";

import { compactFitEvidenceText } from "./fit-evidence";
import type { PriorPostingSendMatch } from "../sends/posting-ledger-types";

export function createApplicationStore(store: JobStore) {
  const context = applicationContext(store);
  return {
    ...applicationHistoryReads(context),
    ...applicationQueue(context),
    getApplication: context.getApplication,
    ...applicationInstructions(context),
    ...receiptChecks(context),
    ...applicationReceipts(context),
    ...applicationOrigins(context),
    ...attemptResumeFiles(context),
    ...attemptProgress(context),
    ...preparationAccess(context),
    ...preparationWork(context),
    ...preparationReview(context),
    ...personSendFlags(context),
    ...preparationRetry(context),
    ...submissionStart(context),
    ...submissionRecord(context),
    ...uncertainSendResolution(context),
    ...applicationLists(context),
    ...applicationClaims(context),
    ...applicationWorkOutcomes(context),
    ...unsentOutcomes(context),
    ...createPacingAndQuotaMethods(store, context.sql, context.changed),
    needsYou: context.needsYou,
    /** The model's review of waiting forms after the person's facts change. */
    factsRecheck: {
      ensureSnapshot: () => store.transaction(() => ensureFactsSnapshot(store)),
      review: (settledBy: number) => factsRecheckReview(store, settledBy),
      record: (
        revision: number,
        considered: readonly number[],
        reopen: readonly number[],
      ) => recordFactsRecheck(store, revision, considered, reopen),
    },
  };
}

export type ApplicationStore = ReturnType<typeof createApplicationStore>;

export function readSameUrlSendLedgerMatches(
  store: JobStore,
  input: {
    urls: readonly (string | null | undefined)[];
    excludeApplicationId?: number;
  },
): PriorPostingSendMatch[] {
  return querySameUrlSendLedgerMatches(store, input, compactFitEvidenceText);
}
