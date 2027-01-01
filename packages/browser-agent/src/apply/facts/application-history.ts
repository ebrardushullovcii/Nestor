import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { serializeApplicationData } from "./application-facts";
import {
  buildCanonicalProfileIdentity,
  isCanonicalProfileIdentityValue,
} from "../sends/send-outcome-state";
import type { ApplyAnswerSources } from "../types";
import {
  employerTokens,
  isSameEmployer,
  normalizedUrlKey,
  hasMultipleEmployers,
  employersKnownAndIncompatible,
  type SanitizedHistoryApplication,
  sanitizeApplicationRecordUrls,
  urlOrigin,
  firstPathSegment,
  recordAddresses,
  compactUnrelatedApplication,
  normalizeJobTitle,
} from "./history-records";

// A growing partial block would change its cache key on every addition.
const HISTORY_ROWS_PER_BLOCK = 8;

const MAX_COMPLETE_UNRELATED_BLOCKS = 2;

const MAX_UNRELATED_TRACKER_ENTRIES = 16;

type History = NonNullable<ApplyAnswerSources["history"]>;

type TrackerEntry = History["tracker"][number];

type HistoryRecord = SanitizedHistoryApplication & {
  tracker?: TrackerEntry | undefined;
};

interface HistoryInput {
  sources: ApplyAnswerSources;
  applicationRecordId: string | undefined;
  startingUrl: string | undefined;
  observedUrl: string | undefined;
}

/** The person's earlier applications as the model gets them: this employer's in full, the rest short. */
export function modelHistory(input: HistoryInput) {
  const { posting, profile, relatedPostings } = input.sources;
  const { current, others, unmatchedTracker } = historyRecords(input);
  const targetCompany = current?.company ?? posting.company;
  const match = new HistoryMatch(input, current, others, targetCompany);
  const sameEmployer = others.filter((record) => match.isRelevant(record));
  const recent = recentBlocks(others);
  const tracker = trackerEntries(
    unmatchedTracker,
    (entry) =>
      match.isRelatedJob(entry.jobId) ||
      isSameEmployer(entry.company, targetCompany),
  );
  // Keep the full history for these saved jobs even when the employer
  // was recorded under different wording in an earlier application.
  const sharedPostingNumbers = new Map(
    (relatedPostings ?? []).flatMap(({ id, sharedPostingNumber }) =>
      sharedPostingNumber ? [[id, sharedPostingNumber] as const] : [],
    ),
  );
  const title = normalizeJobTitle(current?.title ?? posting.title);
  const withChoices = choicesWithoutIdentity(profile, match);
  return {
    completeBlocks: recent.completeBlocks,
    partialBlock: recent.partialBlock,
    alreadySentToEmployer: confirmedSends(
      sameEmployer,
      match,
      sharedPostingNumbers,
      title,
    ),
    unresolvedPriorSends: uncertainSends(
      sameEmployer,
      match,
      sharedPostingNumbers,
    ),
    currentApplication: current && withChoices(current),
    sameEmployerHistory: [
      ...sameEmployer.map(withChoices),
      ...tracker.sameEmployer,
    ],
    otherTrackerHistory: tracker.others,
    unrelatedHistorySummary: omittedSummary(
      recent.omitted,
      tracker.omittedCount,
    ),
  };
}

function historyRecords({ sources, applicationRecordId }: HistoryInput): {
  current: HistoryRecord | undefined;
  others: HistoryRecord[];
  unmatchedTracker: TrackerEntry[];
} {
  const tracker = new Map(
    sources.history?.tracker.map((entry) => [entry.jobId, entry]),
  );
  const applications = [...(sources.history?.applications ?? [])].sort(
    (a, b) => a.id - b.id,
  );
  let current: HistoryRecord | undefined;
  const others: HistoryRecord[] = [];
  for (const application of applications) {
    const record = {
      ...sanitizeApplicationRecordUrls(application),
      tracker: tracker.get(application.jobId),
    };
    tracker.delete(application.jobId);
    if (`application_${application.id}` === applicationRecordId) {
      current = record;
    } else {
      others.push(record);
    }
  }
  return { current, others, unmatchedTracker: [...tracker.values()] };
}

/** Which earlier applications concern the same employer, posting or site as this one. */
class HistoryMatch {
  private readonly relatedJobs: ReadonlySet<number>;
  private readonly addresses: ReadonlyMap<
    number,
    ReturnType<typeof recordAddresses>
  >;
  private readonly employerPlaces: ReadonlySet<string>;
  /** The addresses each record has in common with this application. */
  readonly sharedAddresses: ReadonlyMap<
    number,
    { url: string; current: string[]; previous: string[] }[]
  >;

  constructor(
    input: HistoryInput,
    private readonly current: HistoryRecord | undefined,
    others: readonly HistoryRecord[],
    private readonly company: string,
  ) {
    this.relatedJobs = new Set(
      input.sources.relatedPostings?.map(({ id }) => id),
    );
    this.addresses = new Map(
      others.map((record) => [record.id, recordAddresses(record)]),
    );
    const own = addressesOfThisApplication(input, current);
    this.employerPlaces = placesOfOneEmployer(
      [...own.keys()],
      [
        { company, urls: [...own.keys()] },
        ...others.map((record) => ({
          company: record.company,
          urls: this.urls(record),
        })),
      ],
    );
    this.sharedAddresses = sharedAddresses(own, this.addresses);
  }

  urls(record: HistoryRecord): string[] {
    return [...(this.addresses.get(record.id)?.keys() ?? [])];
  }

  // An address can match across employer labels. A shared host or tenant
  // alone doesn't establish that connection.
  sharesAddress(record: HistoryRecord): boolean {
    return Boolean(this.sharedAddresses.get(record.id)?.length);
  }

  isRelatedJob(jobId: number): boolean {
    return this.relatedJobs.has(jobId);
  }

  isKnownOtherEmployer(record: HistoryRecord): boolean {
    return employersKnownAndIncompatible(record.company, this.company);
  }

  isRelevant(record: HistoryRecord): boolean {
    return (
      this.isRelatedJob(record.jobId) ||
      record.jobId === this.current?.jobId ||
      isSameEmployer(record.company, this.company) ||
      this.sharesAddress(record) ||
      (!this.isKnownOtherEmployer(record) &&
        this.urls(record).some((url) =>
          sitePlaces(url).some((place) => this.employerPlaces.has(place)),
        ))
    );
  }
}

/** The addresses of this application and of the page that is open, each with what it was. */
function addressesOfThisApplication(
  { startingUrl, observedUrl }: HistoryInput,
  current: HistoryRecord | undefined,
): ReturnType<typeof recordAddresses> {
  const addresses = current
    ? recordAddresses(current)
    : new Map<string, Set<string>>();
  for (const url of [
    sanitizeRecordedUrl(startingUrl),
    sanitizeRecordedUrl(observedUrl),
  ]) {
    if (url && !addresses.has(url)) addresses.set(url, new Set(["openPage"]));
  }
  return addresses;
}

function sharedAddresses(
  own: ReturnType<typeof recordAddresses>,
  others: ReadonlyMap<number, ReturnType<typeof recordAddresses>>,
): HistoryMatch["sharedAddresses"] {
  const ownKeys = new Map<string, Set<string>>();
  for (const [url, kinds] of own) {
    const key = normalizedUrlKey(url);
    if (key) ownKeys.set(key, new Set([...(ownKeys.get(key) ?? []), ...kinds]));
  }
  const shared = new Map<
    number,
    { url: string; current: string[]; previous: string[] }[]
  >();
  for (const [id, addresses] of others) {
    shared.set(
      id,
      [...addresses].flatMap(([url, previous]) => {
        const key = normalizedUrlKey(url);
        const current = key && ownKeys.get(key);
        return current
          ? [{ url, current: [...current], previous: [...previous] }]
          : [];
      }),
    );
  }
  return shared;
}

/** The site of an address, and its first folder, which many boards give to one employer. */
function sitePlaces(url: string): string[] {
  const origin = urlOrigin(url);
  if (!origin) return [];
  const segment = firstPathSegment(url);
  return segment ? [origin, `${origin}/${segment}`] : [origin];
}

/** The sites, or folders of a shared site, where this application's addresses name one employer only. */
function placesOfOneEmployer(
  urls: readonly string[],
  named: readonly { company: string | null | undefined; urls: string[] }[],
): Set<string> {
  const companies = new Map<string, Set<string>>();
  for (const { company, urls: companyUrls } of named) {
    const name = company?.trim();
    if (!name || !employerTokens(name).length) continue;
    for (const place of companyUrls.flatMap(sitePlaces)) {
      const known = companies.get(place) ?? new Set();
      companies.set(place, known.add(name));
    }
  }
  const hasOneEmployer = (place: string) =>
    !hasMultipleEmployers([...(companies.get(place) ?? [])]);
  const places = new Set<string>();
  for (const url of urls) {
    const widest = sitePlaces(url).find(hasOneEmployer);
    if (widest) places.add(widest);
  }
  return places;
}

/**
 * Keep complete/partial history blocks employer-independent so the prompt
 * prefix cache stays stable across employers, while bounding Turn-1 size to
 * the most recent blocks and compacting non-employer fields.
 */
function recentBlocks(records: readonly HistoryRecord[]) {
  const compact = records.map(compactUnrelatedApplication);
  const completeCount = Math.floor(compact.length / HISTORY_ROWS_PER_BLOCK);
  const firstKept = Math.max(0, completeCount - MAX_COMPLETE_UNRELATED_BLOCKS);
  const omittedCount = firstKept * HISTORY_ROWS_PER_BLOCK;
  const blocks: string[] = [];
  for (let i = omittedCount; i < compact.length; i += HISTORY_ROWS_PER_BLOCK) {
    blocks.push(
      "Recorded application history, oldest first (data):\n" +
        serializeApplicationData(compact.slice(i, i + HISTORY_ROWS_PER_BLOCK)),
    );
  }
  return {
    completeBlocks: blocks.slice(0, completeCount - firstKept),
    partialBlock: blocks[completeCount - firstKept],
    omitted: compact.slice(0, omittedCount),
  };
}

/** Tracked jobs without an application: all of this employer's, and the latest of the rest. */
function trackerEntries(
  entries: readonly TrackerEntry[],
  isSame: (entry: TrackerEntry) => boolean,
) {
  const unrelated = entries.filter((entry) => !isSame(entry));
  const others = unrelated
    .slice(-MAX_UNRELATED_TRACKER_ENTRIES)
    .map((entry) => ({
      source: entry.source,
      jobId: entry.jobId,
      title: entry.title,
      company: entry.company,
      status: entry.status,
      statusAt: entry.statusAt,
      appliedAt: entry.appliedAt,
      ...(entry.events.length ? { events: entry.events } : {}),
    }));
  return {
    sameEmployer: entries.filter(isSame),
    others,
    omittedCount: unrelated.length - others.length,
  };
}

type Receipt = NonNullable<HistoryRecord["submissionOutcome"]>;

const receipt = (
  record: HistoryRecord,
  outcome: Receipt["outcome"],
): Receipt | undefined =>
  [record.submissionOutcome, ...(record.otherSendOutcomes ?? [])].find(
    (entry) => entry?.outcome === outcome,
  ) ?? undefined;

/**
 * An earlier form may have been reached via a different board or redirect.
 * A shared address is evidence to inspect, not a requisition identifier.
 */
function uncertainSends(
  records: readonly HistoryRecord[],
  match: HistoryMatch,
  sharedPostingNumbers: ReadonlyMap<number, string>,
) {
  return records.flatMap((record) => {
    const uncertain = receipt(record, "outcome_uncertain");
    if (
      !uncertain &&
      (record.submissionOutcome || record.state !== "uncertain")
    )
      return [];
    const sharedPostingNumber = sharedPostingNumbers.get(record.jobId);
    return [
      {
        applicationId: record.id,
        company: record.company,
        title: record.title,
        attemptedAt: uncertain?.attemptedAt ?? null,
        samePostingUrl: match.sharesAddress(record),
        ...(sharedPostingNumber ? { sharedPostingNumber } : {}),
        urls: match.urls(record),
      },
    ];
  });
}

/** Confirmed applications to this employer, the same posting first, then the same title. */
function confirmedSends(
  records: readonly HistoryRecord[],
  match: HistoryMatch,
  sharedPostingNumbers: ReadonlyMap<number, string>,
  title: string,
) {
  return records
    .flatMap((record) => {
      const confirmed = receipt(record, "submitted");
      if (
        !confirmed &&
        (record.submissionOutcome || record.state !== "submitted")
      )
        return [];
      const samePostingUrl = match.sharesAddress(record);
      if (match.isKnownOtherEmployer(record) && !samePostingUrl) return [];
      const sharedPostingNumber = sharedPostingNumbers.get(record.jobId);
      return {
        applicationId: record.id,
        title: record.title,
        location: record.location,
        submittedAt:
          record.submittedAt ??
          confirmed?.verifiedAt ??
          confirmed?.attemptedAt ??
          null,
        sameTitle:
          title.length > 0 && normalizeJobTitle(record.title) === title,
        ...(samePostingUrl ? { samePostingUrl: true } : {}),
        ...(sharedPostingNumber ? { sharedPostingNumber } : {}),
      };
    })
    .sort((left, right) => {
      const rank = (entry: typeof left) =>
        entry.samePostingUrl || entry.sharedPostingNumber !== undefined ? 0 : 1;
      return (
        rank(left) - rank(right) ||
        Number(right.sameTitle) - Number(left.sameTitle) ||
        left.applicationId - right.applicationId
      );
    });
}

/** Earlier answers with the role's place beside them, without the person's own contact details. */
function choicesWithoutIdentity(
  profile: ApplyAnswerSources["profile"],
  match: HistoryMatch,
) {
  const identity = buildCanonicalProfileIdentity(profile);
  const formChoices = (
    choices: HistoryRecord["reviewChoices"],
    roleLocation: string,
  ) =>
    choices
      ?.filter(
        ({ answer }) => !isCanonicalProfileIdentityValue(answer, identity),
      )
      .map((choice) => ({ ...choice, roleLocation }));
  return (record: HistoryRecord) => {
    const matchingUrls = match.sharedAddresses.get(record.id);
    return {
      ...record,
      ...(matchingUrls ? { matchingUrls } : {}),
      reviewChoices: formChoices(record.reviewChoices, record.location),
      sendForms: record.sendForms?.map((form) => ({
        ...form,
        choices: formChoices(form.choices, record.location),
      })),
    };
  };
}

function omittedSummary(
  omitted: readonly ReturnType<typeof compactUnrelatedApplication>[],
  omittedTrackerCount: number,
) {
  if (!omitted.length && !omittedTrackerCount) return undefined;
  const wasSubmitted = (entry: (typeof omitted)[number]) =>
    entry.submissionOutcome
      ? entry.submissionOutcome.outcome === "submitted"
      : entry.state === "submitted";
  return {
    ...(omitted.length
      ? {
          omittedApplications: omitted.length,
          omittedSubmittedApplications: omitted.filter(wasSubmitted).length,
          earliestOmittedUpdatedAt: omitted[0]?.updatedAt,
          latestOmittedUpdatedAt: omitted.at(-1)?.updatedAt,
        }
      : {}),
    ...(omittedTrackerCount > 0
      ? { omittedTrackerEntries: omittedTrackerCount }
      : {}),
    note: "Full history for this application, posting, and employer/origin is already included in sameEmployerHistory. Older unrelated-employer records are summarized here to keep Turn-1 context compact; read_context_history / read_context_part can inspect archived earlier turns if ever needed.",
  };
}
