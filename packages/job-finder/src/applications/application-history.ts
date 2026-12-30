import {
  SubmissionOutcomeRecordSchema,
  type CandidateApplicationHistory,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import {
  selectEffectiveSendOutcomes,
  submissionOutcomeOrder,
  type SendGuards,
  type SendKeyPointerForSelection,
} from "@nestor/db/job-store";
import type { SubmitPreparedApplicationRepository } from "../applying/apply-submission-handoff";
import {
  type PriorSiteSendOutcome,
  priorSiteSendFacts,
} from "./prior-send-facts";

/**
 * Resolves the effective send outcome per idempotency key from the append-only
 * ledger using the same shared `selectEffectiveSendOutcomes` rule as Fit and
 * `sentPages`. Loads `send_keys` once via `listSubmissionIdempotencyRecords`
 * when available instead of reloading the full key table per historical key,
 * falling back to cached `getSubmissionIdempotencyRecord` calls only for
 * minimal test stubs.
 */
async function selectEffectivePriorOutcomes(
  repository: Partial<
    Pick<
      SendGuards,
      "listSubmissionIdempotencyRecords" | "getSubmissionIdempotencyRecord"
    >
  >,
  parsedOutcomes: readonly {
    record: SubmissionOutcomeRecord;
    rowOrder: number;
  }[],
): Promise<SubmissionOutcomeRecord[]> {
  if (parsedOutcomes.length === 0) return [];

  let keyPointers: SendKeyPointerForSelection[] = [];
  if (repository.listSubmissionIdempotencyRecords) {
    const records = await repository.listSubmissionIdempotencyRecords();
    keyPointers = records.map((record) => ({
      idempotencyKey: record.idempotencyKey,
      preflightId: record.preflightId,
      outcomeId: record.outcomeId,
      outcome: record.outcome,
    }));
  } else if (repository.getSubmissionIdempotencyRecord) {
    const distinctKeys = [
      ...new Set(
        parsedOutcomes
          .map(({ record }) => record.idempotencyKey.trim())
          .filter((key) => key.length > 0),
      ),
    ];
    const fetched = await Promise.all(
      distinctKeys.map((key) =>
        repository.getSubmissionIdempotencyRecord!(key),
      ),
    );
    keyPointers = fetched.flatMap((record) =>
      record
        ? [
            {
              idempotencyKey: record.idempotencyKey,
              preflightId: record.preflightId,
              outcomeId: record.outcomeId,
              outcome: record.outcome,
            },
          ]
        : [],
    );
  }

  return selectEffectiveSendOutcomes(
    parsedOutcomes.map(({ record, rowOrder }) => ({
      rowOrder,
      id: record.id,
      jobId: record.jobId,
      outcome: record.outcome,
      idempotencyKey: record.idempotencyKey,
      preflightId: record.preflightId,
      attemptedAt: record.attemptedAt,
      verifiedAt: record.verifiedAt,
      evidence: record.evidence,
      item: record,
    })),
    keyPointers,
  );
}

/** Recorded site evidence is supplied as facts, without interpreting the site's words. */
export async function readPriorSiteSendOutcomes(
  repository: Pick<
    SubmitPreparedApplicationRepository,
    "listSubmissionOutcomeRecords" | "getSubmissionPreflightRecord"
  > &
    Partial<
      Pick<
        SendGuards,
        "listSubmissionIdempotencyRecords" | "getSubmissionIdempotencyRecord"
      >
    >,
  origin: string,
  options?: {
    applications?: readonly CandidateApplicationHistory["applications"][number][];
    company?: string;
  },
): Promise<PriorSiteSendOutcome[]> {
  const outcomes = await repository.listSubmissionOutcomeRecords();
  const allParsedOutcomes = outcomes.flatMap((entry, index) => {
    const parsed = SubmissionOutcomeRecordSchema.safeParse(entry);
    return parsed.success
      ? [
          {
            record: parsed.data,
            rowOrder: submissionOutcomeOrder(entry) ?? index,
          },
        ]
      : [];
  });
  const parsedOutcomes = await selectEffectivePriorOutcomes(
    repository,
    allParsedOutcomes,
  );

  const preflightOriginById = new Map<string, Promise<string | null>>();
  const getPreflightOrigin = (preflightId: string): Promise<string | null> => {
    const existing = preflightOriginById.get(preflightId);
    if (existing) return existing;
    const origin = repository
      .getSubmissionPreflightRecord(preflightId)
      .then((record) => record?.origin ?? null);
    preflightOriginById.set(preflightId, origin);
    return origin;
  };

  return priorSiteSendFacts(
    origin,
    parsedOutcomes,
    getPreflightOrigin,
    options,
  );
}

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
