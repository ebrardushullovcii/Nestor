import { ensureFactsSnapshot } from "../needs-you/answers/saved/answer-facts-snapshot";
import { factsRecheckReview } from "../needs-you/answers/reuse/answer-recheck";
import { recordFactsRecheck } from "../needs-you/answers/reuse/answer-recheck-writes";
import {
  applicationContext,
  type ApplicationContext,
} from "./preparation/application-context";
import { applicationHistoryReads } from "./history/application-history-reads";
import { applicationQueue } from "./queue/application-queue";
import { applicationInstructions } from "./preparation/application-instructions";
import { receiptChecks } from "./submissions/receipt-checks";
import { applicationReceipts } from "./submissions/application-receipts";

import { attemptResumeFiles } from "./preparation/attempt-resume-files";
import { attemptProgress } from "./queue/attempt-progress";

import { preparationWork } from "./queue/preparation-work";
import { preparationReview } from "./preparation/preparation-review";
import { personSendFlags } from "./submissions/person-send-flags";
import { preparationRetry, preparationAccess } from "./queue/preparation-retry";
import { submissionStart } from "./submissions/submission-start";
import { submissionRecord } from "./submissions/submission-record";
import { uncertainSendResolution } from "./submissions/uncertain-send-resolution";
import { applicationLists } from "./history/application-lists";
import { applicationClaims } from "./queue/application-claims";
import {
  applicationWorkOutcomes,
  unsentOutcomes,
} from "./queue/application-work-outcomes";

import { querySameUrlSendLedgerMatches } from "../sends/ledger/posting-send-ledger";
import { createPacingAndQuotaMethods } from "../sends/pacing/pacing-and-quota";
import type { JobStore } from "../shared/store";
import { compactFitEvidenceText } from "./history/fit-evidence";
import type { PriorPostingSendMatch } from "../sends/ledger/posting-ledger-types";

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

export function applicationOrigins(context: Pick<ApplicationContext, "sql">) {
  const { sql } = context;
  return {
    recordOrigin(id: number, origin: string): void {
      origin = new URL(origin).origin;
      if (!/^https?:/u.test(origin))
        throw new Error("An application site must use HTTP or HTTPS.");
      sql(
        "INSERT OR IGNORE INTO application_origins (application_id, origin) VALUES (?, ?)",
      ).run(id, origin);
    },

    originsForApplications(ids: readonly number[]): string[] {
      return (
        sql(
          "SELECT DISTINCT origin FROM application_origins WHERE application_id IN (SELECT value FROM json_each(?))",
        ).all(JSON.stringify(ids)) as Array<{ origin: string }>
      ).map((row) => row.origin);
    },

    /**
     * Whether an application not yet sent keeps its prepared form at this
     * exact address. Durable, so it still holds after a restart, when the
     * browser no longer knows which tabs it filled.
     */
    holdsFormAt(url: string): boolean {
      return Boolean(
        sql(
          `SELECT 1 FROM applications a JOIN application_details d ON d.application_id = a.id
           WHERE a.state NOT IN ('submitted', 'uncertain')
             AND json_extract(d.review_json, '$.pageUrl') = ? LIMIT 1`,
        ).get(url),
      );
    },
  };
}
