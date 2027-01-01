import { isSameEmployer } from "@nestor/browser-agent";
import type {
  CandidateApplicationHistory,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  compactPriorSendEvidence,
  pickAuthoritativePostingUrl,
} from "./prior-send-evidence";

export interface PriorSiteSendOutcome {
  outcome: SubmissionOutcomeRecord["outcome"];
  attemptedAt: string;
  evidence: string[];
  applicationId?: number;
  company?: string;
  title?: string;
  submittedAt?: string | null;
  postingUrl?: string;
  state?: string;
}

export async function priorSiteSendFacts(
  origin: string,
  parsedOutcomes: readonly SubmissionOutcomeRecord[],
  getPreflightOrigin: (id: string) => Promise<string | null>,
  options?: {
    applications?: readonly CandidateApplicationHistory["applications"][number][];
    company?: string;
  },
): Promise<PriorSiteSendOutcome[]> {
  const knownApplications = options?.applications ?? [];
  const byRecordId = new Map(
    knownApplications.map((app) => [`application_${app.id}`, app]),
  );
  const byJobId = new Map(
    knownApplications.map((app) => [String(app.jobId), app]),
  );
  // Pre-collect ALL employers observed on `origin` (target company, known
  // applications, and ledger records matching `origin`) and detect multiple
  // distinct employers pairwise so detection is strictly order-independent.
  const employersOnOrigin = new Set<string>();
  const addOriginEmployer = (company: string | undefined) => {
    const name = company?.trim();
    if (name) employersOnOrigin.add(name);
  };
  addOriginEmployer(options?.company);
  for (const app of knownApplications) {
    function readPriorAppOrigins() {
      return [
        URL.parse(app.applyUrl ?? "")?.origin,
        URL.parse(app.url)?.origin,
        ...(app.recordedUrls?.map((url) => URL.parse(url)?.origin) ?? []),
        ...(app.submissionOutcome?.evidence.map(
          (item) => item.destination.origin,
        ) ?? []),
      ];
    }
    const appOrigins = readPriorAppOrigins();
    if (!appOrigins.includes(origin)) continue;
    addOriginEmployer(app.company);
  }
  await Promise.all(
    parsedOutcomes.map(async (record) => {
      const app =
        byRecordId.get(record.applicationRecordId) ??
        byJobId.get(record.jobId) ??
        undefined;
      if (!app) return;
      const evidenceOnOrigin = record.evidence.some(
        (item) => item.destination.origin === origin,
      );
      if (evidenceOnOrigin) {
        addOriginEmployer(app.company);
        return;
      }
      if ((await getPreflightOrigin(record.preflightId)) === origin) {
        addOriginEmployer(app.company);
      }
    }),
  );
  const companies = [...employersOnOrigin];
  let multiEmployerOrigin = false;
  for (let i = 0; i < companies.length && !multiEmployerOrigin; i++) {
    for (let j = i + 1; j < companies.length; j++) {
      if (!isSameEmployer(companies[i], companies[j])) {
        multiEmployerOrigin = true;
        break;
      }
    }
  }
  const matchedApplicationIds = new Set<number>();

  const settledIdempotencyKeys = new Set<string>();
  const settledPreflightIds = new Set<string>();
  for (const record of parsedOutcomes) {
    if (record.outcome !== "outcome_uncertain") {
      if (record.idempotencyKey) {
        settledIdempotencyKeys.add(record.idempotencyKey);
      } else if (record.preflightId) {
        settledPreflightIds.add(record.preflightId);
      }
    }
  }

  const history = await Promise.all(
    parsedOutcomes.map((record) =>
      readPriorSiteSend({
        record,
        settledIdempotencyKeys,
        settledPreflightIds,
        byRecordId,
        byJobId,
        options,
        multiEmployerOrigin,
        origin,
        getPreflightOrigin,
        matchedApplicationIds,
      }),
    ),
  );

  const results = history.filter(
    (entry): entry is PriorSiteSendOutcome => entry !== null,
  );

  addEarlierApplications({
    knownApplications,
    matchedApplicationIds,
    options,
    origin,
    multiEmployerOrigin,
    results,
  });

  return results.sort((a, b) => a.attemptedAt.localeCompare(b.attemptedAt));
}

type KnownApplication = CandidateApplicationHistory["applications"][number];
type HistoryOptions = Parameters<typeof priorSiteSendFacts>[3];
type PriorSiteSendInput = {
  record: SubmissionOutcomeRecord;
  settledIdempotencyKeys: Set<string>;
  settledPreflightIds: Set<string>;
  byRecordId: Map<string, KnownApplication>;
  byJobId: Map<string, KnownApplication>;
  options: HistoryOptions;
  multiEmployerOrigin: boolean;
  origin: string;
  getPreflightOrigin: (id: string) => Promise<string | null>;
  matchedApplicationIds: Set<number>;
};
async function readPriorSiteSend(
  input: PriorSiteSendInput,
): Promise<PriorSiteSendOutcome | null> {
  const {
    record,
    settledIdempotencyKeys,
    settledPreflightIds,
    byRecordId,
    byJobId,
    options,
    multiEmployerOrigin,
    origin,
    getPreflightOrigin,
    matchedApplicationIds,
  } = input;
  const {
    preflightId,
    idempotencyKey,
    outcome,
    attemptedAt,
    verifiedAt,
    evidence,
    browserAction,
    applicationRecordId,
    jobId,
  } = record;
  function wasSettledPreviously() {
    return (
      outcome === "outcome_uncertain" &&
      ((idempotencyKey && settledIdempotencyKeys.has(idempotencyKey)) ||
        (!idempotencyKey && settledPreflightIds.has(preflightId)))
    );
  }
  if (wasSettledPreviously()) {
    return null;
  }
  const app =
    byRecordId.get(applicationRecordId) ?? byJobId.get(jobId) ?? undefined;
  function matchesPostingEmployer() {
    return Boolean(
      options?.company && app && isSameEmployer(app.company, options.company),
    );
  }
  const matchesTargetCompany = matchesPostingEmployer();
  if (multiEmployerOrigin && options?.company && !matchesTargetCompany) {
    return null;
  }
  const sameOriginEvidence = evidence.filter(
    (item) => item.destination.origin === origin,
  );
  const summaries = sameOriginEvidence.map((item) =>
    compactPriorSendEvidence(item.summary),
  );
  let preflightMatchesOrigin = false;
  function shouldReadPriorSendOrigin() {
    return (
      browserAction?.detail ||
      (outcome === "submitted" && sameOriginEvidence.length === 0)
    );
  }
  if (
    shouldReadPriorSendOrigin() &&
    (await getPreflightOrigin(preflightId)) === origin
  ) {
    preflightMatchesOrigin = true;
    if (browserAction?.detail)
      summaries.push(compactPriorSendEvidence(browserAction.detail));
  }
  const sameOriginMatch =
    sameOriginEvidence.length > 0 || preflightMatchesOrigin;
  function matchesPriorSendEvidence() {
    if (outcome === "submitted") {
      if (!sameOriginMatch && !matchesTargetCompany) return false;
      if (matchesTargetCompany && summaries.length === 0) {
        summaries.push(
          ...evidence.map((item) => compactPriorSendEvidence(item.summary)),
        );
        if (browserAction?.detail)
          summaries.push(compactPriorSendEvidence(browserAction.detail));
      }
    } else {
      if (!sameOriginMatch || summaries.length === 0) return false;
    }

    return true;
  }
  if (!matchesPriorSendEvidence()) return null;
  // A refused press does not stand for a send made another way: the
  // application's own receipt is added below unless this record is it.
  if (
    app &&
    (outcome !== "not_submitted" ||
      !app.submissionOutcome ||
      app.submissionOutcome.idempotencyKey === idempotencyKey)
  )
    matchedApplicationIds.add(app.id);
  function describePriorSendApplication() {
    function resolveRecordedPostingUrl() {
      return app
        ? pickAuthoritativePostingUrl(
            app,
            outcome === "submitted"
              ? evidence
              : (app.submissionOutcome?.evidence ?? []),
            origin,
          )
        : undefined;
    }
    const postingUrl = resolveRecordedPostingUrl();
    return {
      outcome,
      attemptedAt,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(preflightId ? { preflightId } : {}),
      evidence: uniqueStrings(summaries.filter(Boolean)),
      ...(app
        ? {
            applicationId: app.id,
            company: app.company,
            title: app.title,
            // The time of the send that went out, never beside a refusal.
            submittedAt:
              outcome === "not_submitted"
                ? null
                : (app.submittedAt ??
                  (outcome === "submitted"
                    ? (verifiedAt ?? attemptedAt)
                    : null)),
            ...(postingUrl ? { postingUrl } : {}),
            state: app.state,
          }
        : outcome === "submitted" && verifiedAt
          ? { submittedAt: verifiedAt }
          : {}),
    };
  }
  return describePriorSendApplication();
}
function addEarlierApplications(input: {
  knownApplications: readonly KnownApplication[];
  matchedApplicationIds: Set<number>;
  options: HistoryOptions;
  origin: string;
  multiEmployerOrigin: boolean;
  results: PriorSiteSendOutcome[];
}) {
  const {
    knownApplications,
    matchedApplicationIds,
    options,
    origin,
    multiEmployerOrigin,
    results,
  } = input;
  // Also include confirmed submitted applications for the same employer (or
  // single-employer origin) not already represented by a ledger record above.
  for (const app of knownApplications) {
    if (matchedApplicationIds.has(app.id)) continue;
    const isSubmitted = app.submissionOutcome
      ? app.submissionOutcome.outcome === "submitted"
      : app.state === "submitted";
    if (!isSubmitted) continue;
    const matchesCompany = Boolean(
      options?.company && isSameEmployer(app.company, options.company),
    );
    function readSavedApplicationOrigins() {
      return [
        URL.parse(app.applyUrl ?? "")?.origin,
        URL.parse(app.url)?.origin,
        ...(app.recordedUrls?.map((url) => URL.parse(url)?.origin) ?? []),
        ...(app.submissionOutcome?.evidence.map(
          (item) => item.destination.origin,
        ) ?? []),
      ];
    }
    const appOrigins = readSavedApplicationOrigins();
    const matchesOrigin = !multiEmployerOrigin && appOrigins.includes(origin);
    if (!matchesCompany && !matchesOrigin) continue;
    function readEarlierEvidence() {
      return uniqueStrings(
        (
          app.submissionOutcome?.evidence.map((item) =>
            compactPriorSendEvidence(item.summary),
          ) ?? []
        ).filter(Boolean),
      );
    }
    const evidenceSummaries = readEarlierEvidence();
    const postingUrl = pickAuthoritativePostingUrl(
      app,
      app.submissionOutcome?.evidence ?? [],
      origin,
    );
    function buildEarlierSendOutcome(): PriorSiteSendOutcome {
      return {
        outcome: "submitted",
        attemptedAt:
          app.submissionOutcome?.attemptedAt ??
          app.submittedAt ??
          app.updatedAt,
        evidence: evidenceSummaries,
        applicationId: app.id,
        company: app.company,
        title: app.title,
        submittedAt:
          app.submittedAt ??
          app.submissionOutcome?.verifiedAt ??
          app.submissionOutcome?.attemptedAt ??
          null,
        ...(postingUrl ? { postingUrl } : {}),
        state: app.state,
      };
    }
    results.push(buildEarlierSendOutcome());
  }
}
