import { EMPLOYER_SUFFIXES } from "@nestor/contracts";
import {
  sanitizeRecordedUrl,
  stripUrlCredentials,
} from "@nestor/core/run-trace";
import {
  applicationJobFacts,
  applicationOwnerFacts,
  applicationSavedAnswers,
  serializeApplicationData,
  storedFacts,
} from "./application-facts";
import {
  compactAfterPressObservations,
  compactResponseText,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
} from "./response-text";
import type { ApplyAgentConfig, ApplyAnswerSources } from "./types";

const MAX_PRIOR_SITE_SEND_EVIDENCE_CHARS = 300;

function compactPriorSiteSendEvidence(value: string): string {
  const safe =
    compactResponseText(value, undefined, {
      maxChars: MAX_REPLAY_RESPONSE_TEXT_CHARS,
    }) ?? value;
  const collapsed = safe.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_PRIOR_SITE_SEND_EVIDENCE_CHARS) return collapsed;
  const cutoff = MAX_PRIOR_SITE_SEND_EVIDENCE_CHARS - 1;
  const trimmed = collapsed
    .slice(0, cutoff)
    .replace(/\s+\S*$/u, "")
    .trimEnd();
  return `${trimmed || collapsed.slice(0, cutoff).trimEnd()}…`;
}

function compactSendObservation<
  T extends {
    afterPress?: Parameters<typeof compactAfterPressObservations>[0];
  },
>(send: T): T {
  if (!send.afterPress) return send;
  return {
    ...send,
    afterPress: compactAfterPressObservations(send.afterPress),
  };
}

export function applicationResumeFactsMessage(
  input: Pick<
    ApplyAgentConfig,
    | "replay"
    | "earlierActivity"
    | "earlierAttachments"
    | "initialPickerAttempts"
    | "earlierAttemptProgress"
    | "uncertainSendObservations"
    | "pendingQuestions"
  >,
  opening: string,
  priorSiteSends?: {
    origin: string;
    outcomes: Awaited<
      ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
    >;
  },
): string {
  const compactedAttemptProgress = input.earlierAttemptProgress?.map((entry) =>
    entry.sends
      ? { ...entry, sends: entry.sends.map(compactSendObservation) }
      : entry,
  );
  const compactedUncertainSends = input.uncertainSendObservations?.map(
    compactSendObservation,
  );
  const history = serializeApplicationData({
    replay: input.replay,
    earlierActivity: modelApplicationActivity(input.earlierActivity),
    earlierAttachments: input.earlierAttachments,
    pickerAttempts: input.initialPickerAttempts,
    earlierAttemptProgress: compactedAttemptProgress,
    pendingQuestions: input.pendingQuestions?.length
      ? input.pendingQuestions
      : undefined,
  });
  const compactPriorSiteSends =
    priorSiteSends && priorSiteSends.outcomes.length > 0
      ? {
          origin: priorSiteSends.origin,
          outcomes: priorSiteSends.outcomes.map((entry) => ({
            ...entry,
            ...(entry.postingUrl
              ? {
                  postingUrl:
                    sanitizeRecordedUrl(entry.postingUrl) ?? undefined,
                }
              : {}),
            evidence: [
              ...new Set(
                entry.evidence
                  .map(compactPriorSiteSendEvidence)
                  .filter(Boolean),
              ),
            ],
          })),
        }
      : undefined;
  return [
    "Earlier application state and actions (history only; choose any restoration yourself). Compare the earlier send and upload results with the current form to see what changed or whether the same refusal repeated. An earlierActivity detail with sameAs uses the exact text at that JSON Pointer in this object:",
    history,
    ...(compactedUncertainSends?.length
      ? [
          "Recorded uncertain sends, with observations before each send and after its observed presses (data). Compare the URL, headings and form state with what you see now. A heading already present before the press does not establish an outcome. afterPress lists form-origin requests actually observed, including failures, and whether the send control remained present. Review earlierAttemptProgress.investigations for posting receipt checks. Before a new send, account for each open sendCallId using the employer site or mailbox.",
          serializeApplicationData(compactedUncertainSends),
        ]
      : []),
    ...(compactPriorSiteSends
      ? [
          "Previously recorded send outcomes on this origin and employer, including confirmed submissions and earlier refusals (data). Check confirmed submissions against any employer-wide application quota or duplicate-role rule before filling or sending, and use unsuccessful outcomes to recognize recurring submission verification refusals. If this run’s press was refused and earlier verification refusals on this origin are already recorded, the refusal has already repeated.",
          serializeApplicationData(compactPriorSiteSends),
        ]
      : []),
    ...(input.pendingQuestions?.length
      ? [
          "Revisit pendingQuestions using the current form, profile, saved answers, and enabled declarations. If an earlier card asks only for consent the current settings already give, settle that card, even if you have not reached its field again. Apply the setting when you reach the field. Keep questions that still ask for a missing fact or separate commitment open. In finish, return settledQuestionIds for cards that no longer need the person, including cards replaced by a new handoff. Use forPerson for the unresolved questions you see on the current form.",
        ]
      : []),
    ...(input.replay?.preparedSnapshot
      ? [
          input.replay.preparedSnapshot.liveness === "live_unchanged"
            ? `Prepared application snapshot (durable record from Fill in for me): the retained tab is live — inspect the open page first. If the reviewed form is still intact and ready, send it once with submit_application. If the retained page instead shows an expired session, login gate, reset form, or closed posting — or if submit_application returns a confirmed not_submitted failure due to a stale session or form token — do not trap the person on "session expired": finish cleanly as closed (application_closed) if the posting expired, or open a fresh copy of preparedSnapshot.jobUrl, replay fieldAnswersMap and attach the verified prepared resume (${input.replay.preparedSnapshot.resumeArtifact.fileName}, already on disk and SHA-verified — do not re-tailor or re-ask), mapping shifted labels/layouts cleanly, pause with needsPerson only if the employer added or changed required questions beyond preparedQuestions and profile facts, and submit once with a fresh callId (never replay after outcome_uncertain or submitted).`
            : `Prepared application snapshot (durable record from Fill in for me; live tab probe: ${input.replay.preparedSnapshot.liveness} — ${input.replay.preparedSnapshot.livenessReason}): a fresh page is open from preparedSnapshot.jobUrl. If the posting has expired or closed, finish cleanly as closed (application_closed). Otherwise replay the reviewed answers from fieldAnswersMap and attach the verified prepared resume (${input.replay.preparedSnapshot.resumeArtifact.fileName}, already on disk and SHA-verified — do not re-tailor or re-ask), mapping slightly shifted field labels or positions cleanly. Pause with needsPerson only if the employer added or materially changed required questions not covered by preparedSnapshot or profile facts; once verified, send once with submit_application.`,
        ]
      : []),
    ...(input.earlierAttemptProgress?.length || input.replay?.formUrl
      ? [
          "Earlier attempts may have left an unsent draft on the site, even if the browser now opens the posting. The earlier page, step, filled field values, uploaded files, and receipt investigations are historical observations. Use the current page and any draft the site offers to decide where to resume. Check what already exists before adding rows or uploading files again. An own_browser handoff opens the observed public form URL in the person's browser when available, or the posting's apply link otherwise. The Answer sheet already preserves the filled values and selected resume path for the person's own browser; do not refill wiped fields or re-upload wiped files on a rejected Nestor tab before handing off with onPage: own_browser.",
        ]
      : []),
    "",
    opening,
  ].join("\n");
}

/** Keep each checkpoint and its relationship to the original, exact detail. */
export function modelApplicationActivity<T extends { detail: string }>(
  activity: readonly T[] | undefined,
) {
  const firstByDetail = new Map<string, number>();
  return activity?.map((entry, index) => {
    const first = firstByDetail.get(entry.detail);
    if (first === undefined) {
      firstByDetail.set(entry.detail, index);
      return entry;
    }
    const reference = { sameAs: `/earlierActivity/${first}/detail` };
    return JSON.stringify(reference).length <
      JSON.stringify(entry.detail).length
      ? { ...entry, detail: reference }
      : entry;
  });
}

/** Long catalog values already present in the facts need only their exact address. */
function modelOwnerFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
) {
  const facts = applicationOwnerFacts(sources);
  const paths = new Map<string, string | null>();
  const escape = (key: string) =>
    key.replaceAll("~", "~0").replaceAll("/", "~1");
  const index = (value: unknown, path: string): void => {
    if (typeof value === "string")
      paths.set(value, paths.has(value) ? null : path);
    else if (value && typeof value === "object")
      for (const [key, child] of Object.entries(value))
        index(child, `${path}/${escape(key)}`);
  };
  index(facts, "");
  const recordPath = (id: string): string | undefined => {
    for (const root of ["experiences", "education"] as const) {
      const position = facts[root].findIndex((entry) =>
        id.startsWith(`profile.${root}.${entry.id}.`),
      );
      const record = facts[root][position];
      if (record) {
        const prefix = `profile.${root}.${record.id}.`;
        return `/${root}/${position}/${id.slice(prefix.length).split(".").map(escape).join("/")}`;
      }
    }
    return undefined;
  };
  const at = (path: string): unknown => {
    let value: unknown = facts;
    for (const part of path.slice(1).split("/")) {
      const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
      if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
        return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };
  return {
    ...facts,
    storedFactCatalog: storedFacts(
      { ...sources, reusableAnswers: [] },
      options,
    ).map((fact) => {
      const literal = { id: fact.sourceId, value: fact.value };
      const path = recordPath(fact.sourceId) ?? paths.get(fact.value);
      if (!path || at(path) !== fact.value) return literal;
      const reference = { id: fact.sourceId, at: path };
      return JSON.stringify(reference).length + 64 <
        JSON.stringify(literal).length
        ? reference
        : literal;
    }),
  };
}

// A growing partial block would change its cache key on every addition.
const HISTORY_ROWS_PER_BLOCK = 8;
const MAX_COMPLETE_UNRELATED_BLOCKS = 2;
const MAX_UNRELATED_TRACKER_ENTRIES = 16;

function employerTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  const tokens = name
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  while (tokens.length > 1 && EMPLOYER_SUFFIXES.has(tokens.at(-1)!)) {
    tokens.pop();
  }
  return tokens;
}

/** Normalized employer match across common legal/regional suffixes. */
export function isSameEmployer(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = employerTokens(left);
  const b = employerTokens(right);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return (
    shorter.join("").length >= 3 &&
    shorter.every((token, index) => longer[index] === token)
  );
}

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);
const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;
const TRACKING_PARAMETERS = new Set([
  "gh_src",
  "lever-source",
  "ref",
  "referrer",
  "source",
  "sourceid",
  "trackingid",
  "trk",
]);

function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^v\d{1,2}$/iu.test(segment)) return false;
    return true;
  }
  return false;
}

function normalizedUrlKey(url: string | null | undefined): string | null {
  const parsed = URL.parse(url ?? "");
  if (!parsed) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  stripUrlCredentials(parsed);
  for (const name of [...parsed.searchParams.keys()]) {
    const lower = name.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower)) {
      parsed.searchParams.delete(name);
    }
  }
  parsed.searchParams.sort();
  const segments = parsed.pathname
    .replace(/\/+$/u, "")
    .split("/")
    .filter(Boolean);
  if (
    segments.length >= 3 &&
    CANONICAL_POSTING_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase()) &&
    hasPostingIdentifierSegment(segments.at(-2)!)
  ) {
    segments.pop();
  }
  const normalizedSegments = segments.map((segment, index) =>
    index < segments.length - 1 || UUID_SEGMENT.test(segment)
      ? segment.toLowerCase()
      : segment,
  );
  const pathname = normalizedSegments.length
    ? `/${normalizedSegments.join("/")}`
    : "/";
  const routeHash =
    parsed.hash.startsWith("#/") || parsed.hash.startsWith("#!")
      ? parsed.hash
      : "";
  return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}${routeHash}`;
}

function hasMultipleEmployers(companies: readonly string[]): boolean {
  for (let i = 0; i < companies.length; i++) {
    for (let j = i + 1; j < companies.length; j++) {
      if (!isSameEmployer(companies[i], companies[j])) return true;
    }
  }
  return false;
}

function employersKnownAndIncompatible(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  return (
    employerTokens(left).length > 0 &&
    employerTokens(right).length > 0 &&
    !isSameEmployer(left, right)
  );
}

type SanitizedHistoryApplication = Omit<
  NonNullable<ApplyAnswerSources["history"]>["applications"][number],
  "url"
> & { url?: string };

function sanitizeApplicationRecordUrls<
  T extends NonNullable<ApplyAnswerSources["history"]>["applications"][number],
>(record: T): Omit<T, "url"> & { url?: string } {
  const { url: rawUrl, ...rest } = record;
  const url = sanitizeRecordedUrl(rawUrl) ?? undefined;
  const applyUrl = record.applyUrl
    ? sanitizeRecordedUrl(record.applyUrl)
    : null;
  const recordedUrls = record.recordedUrls
    ?.map((entry) => sanitizeRecordedUrl(entry))
    .filter((entry): entry is string => Boolean(entry));
  return {
    ...rest,
    ...(url !== undefined ? { url } : {}),
    applyUrl,
    ...(record.recordedUrls !== undefined
      ? recordedUrls?.length
        ? { recordedUrls }
        : { recordedUrls: undefined }
      : {}),
  };
}

function urlOrigin(url: string | null | undefined): string | null {
  return URL.parse(url ?? "")?.origin ?? null;
}

function firstPathSegment(url: string | null | undefined): string | null {
  const parsed = URL.parse(url ?? "");
  if (!parsed) return null;
  const segment = parsed.pathname.split("/").find(Boolean);
  return segment ? segment.toLowerCase() : null;
}

function recordUrls(application: SanitizedHistoryApplication): string[] {
  return [
    application.applyUrl,
    application.url,
    ...(application.recordedUrls ?? []),
    ...(application.submissionOutcome?.evidence.map(
      (item) => `${item.destination.origin}${item.destination.safePath}`,
    ) ?? []),
  ].filter((value): value is string => Boolean(value));
}

function compactUnrelatedApplication(
  record: SanitizedHistoryApplication & {
    tracker?:
      | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
      | undefined;
  },
) {
  return {
    source: record.source,
    id: record.id,
    jobId: record.jobId,
    company: record.company,
    title: record.title,
    location: record.location,
    state: record.state,
    submittedAt: record.submittedAt,
    updatedAt: record.updatedAt,
    ...(record.url !== undefined ? { url: record.url } : {}),
    applyUrl: record.applyUrl,
    ...(record.submissionOutcome
      ? {
          submissionOutcome: {
            outcome: record.submissionOutcome.outcome,
            attemptedAt: record.submissionOutcome.attemptedAt,
            verifiedAt: record.submissionOutcome.verifiedAt,
          },
        }
      : {}),
    ...(record.tracker
      ? {
          tracker: {
            status: record.tracker.status,
            statusAt: record.tracker.statusAt,
            appliedAt: record.tracker.appliedAt,
            ...(record.tracker.events.length
              ? { events: record.tracker.events }
              : {}),
          },
        }
      : {}),
  };
}

function normalizeJobTitle(title: string | null | undefined): string {
  return (title ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function modelHistory(
  history: ApplyAnswerSources["history"],
  posting: ApplyAnswerSources["posting"],
  applicationRecordId: string | undefined,
  startingUrl: string | undefined,
) {
  const tracker = new Map(
    history?.tracker.map((entry) => [entry.jobId, entry]),
  );
  const applications = [...(history?.applications ?? [])].sort(
    (a, b) => a.id - b.id,
  );
  let currentApplication:
    | (SanitizedHistoryApplication & {
        tracker?:
          | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
          | undefined;
      })
    | undefined;
  const nonCurrent: (SanitizedHistoryApplication & {
    tracker?:
      | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
      | undefined;
  })[] = [];
  for (const application of applications) {
    const sanitized = sanitizeApplicationRecordUrls(application);
    const record = { ...sanitized, tracker: tracker.get(application.jobId) };
    tracker.delete(application.jobId);
    if (`application_${application.id}` === applicationRecordId)
      currentApplication = record;
    else nonCurrent.push(record);
  }

  // Detect origins/tenants shared by multiple distinct employers (order-
  // independently, including the target company) so shared ATS hosts never
  // leak records across employers.
  const targetCompany = currentApplication?.company ?? posting.company;
  const targetUrls = [
    sanitizeRecordedUrl(startingUrl),
    currentApplication?.applyUrl,
    currentApplication?.url,
  ].filter((value): value is string => Boolean(value));
  const companiesByOrigin = new Map<string, string[]>();
  const companiesByTenant = new Map<string, string[]>();
  const registerOriginCompany = (
    company: string | null | undefined,
    urls: readonly string[],
  ) => {
    const trimmed = company?.trim();
    if (!trimmed || !employerTokens(trimmed).length) return;
    for (const url of urls) {
      const origin = urlOrigin(url);
      if (!origin) continue;
      let originCompanies = companiesByOrigin.get(origin);
      if (!originCompanies) {
        originCompanies = [];
        companiesByOrigin.set(origin, originCompanies);
      }
      originCompanies.push(trimmed);
      const segment = firstPathSegment(url);
      if (segment) {
        const tenantKey = `${origin}/${segment}`;
        let tenantCompanies = companiesByTenant.get(tenantKey);
        if (!tenantCompanies) {
          tenantCompanies = [];
          companiesByTenant.set(tenantKey, tenantCompanies);
        }
        tenantCompanies.push(trimmed);
      }
    }
  };
  registerOriginCompany(targetCompany, targetUrls);
  for (const app of [
    ...(currentApplication ? [currentApplication] : []),
    ...nonCurrent,
  ]) {
    registerOriginCompany(app.company, recordUrls(app));
  }

  const targetNormalizedUrls = new Set(
    targetUrls.map(normalizedUrlKey).filter((v): v is string => Boolean(v)),
  );
  const targetSingleEmployerOrigins = new Set<string>();
  const targetTenantKeys = new Set<string>();
  for (const url of targetUrls) {
    const origin = urlOrigin(url);
    if (!origin) continue;
    if (!hasMultipleEmployers(companiesByOrigin.get(origin) ?? [])) {
      targetSingleEmployerOrigins.add(origin);
    } else {
      const segment = firstPathSegment(url);
      if (segment) {
        const tenantKey = `${origin}/${segment}`;
        if (!hasMultipleEmployers(companiesByTenant.get(tenantKey) ?? [])) {
          targetTenantKeys.add(tenantKey);
        }
      }
    }
  }

  const isRelevantApplication = (
    record: (typeof nonCurrent)[number],
  ): boolean => {
    if (
      currentApplication?.jobId !== undefined &&
      record.jobId === currentApplication.jobId
    ) {
      return true;
    }
    if (isSameEmployer(record.company, targetCompany)) return true;
    if (employersKnownAndIncompatible(record.company, targetCompany)) {
      return false;
    }
    for (const url of recordUrls(record)) {
      const normalized = normalizedUrlKey(url);
      if (normalized && targetNormalizedUrls.has(normalized)) return true;
      const origin = urlOrigin(url);
      if (origin && targetSingleEmployerOrigins.has(origin)) return true;
      const segment = firstPathSegment(url);
      if (origin && segment && targetTenantKeys.has(`${origin}/${segment}`))
        return true;
    }
    return false;
  };

  const sameEmployerApplications: (typeof nonCurrent)[number][] = [];
  const compactRecentRecords: ReturnType<typeof compactUnrelatedApplication>[] =
    [];
  for (const record of nonCurrent) {
    if (isRelevantApplication(record)) sameEmployerApplications.push(record);
    compactRecentRecords.push(compactUnrelatedApplication(record));
  }

  // Keep complete/partial history blocks employer-independent so the prompt
  // prefix cache stays stable across employers, while bounding Turn-1 size to
  // the most recent blocks and compacting non-employer fields.
  const allRecentBlocks: string[] = [];
  for (
    let i = 0;
    i < compactRecentRecords.length;
    i += HISTORY_ROWS_PER_BLOCK
  ) {
    allRecentBlocks.push(
      "Recorded application history, oldest first (data):\n" +
        serializeApplicationData(
          compactRecentRecords.slice(i, i + HISTORY_ROWS_PER_BLOCK),
        ),
    );
  }
  const totalCompleteBlocks = Math.floor(
    compactRecentRecords.length / HISTORY_ROWS_PER_BLOCK,
  );
  const firstKeptBlock = Math.max(
    0,
    totalCompleteBlocks - MAX_COMPLETE_UNRELATED_BLOCKS,
  );
  const omittedCount = firstKeptBlock * HISTORY_ROWS_PER_BLOCK;
  const omittedApplications = compactRecentRecords.slice(0, omittedCount);

  const remainingTracker = [...tracker.values()];
  const sameEmployerTracker: typeof remainingTracker = [];
  const unrelatedTracker: typeof remainingTracker = [];
  for (const entry of remainingTracker) {
    if (isSameEmployer(entry.company, targetCompany))
      sameEmployerTracker.push(entry);
    else unrelatedTracker.push(entry);
  }
  const keptUnrelatedTracker = unrelatedTracker
    .slice(-MAX_UNRELATED_TRACKER_ENTRIES)
    .map(
      ({
        source,
        jobId,
        title,
        company,
        status,
        statusAt,
        appliedAt,
        events,
      }) => ({
        source,
        jobId,
        title,
        company,
        status,
        statusAt,
        appliedAt,
        ...(events.length ? { events } : {}),
      }),
    );
  const omittedTrackerCount =
    unrelatedTracker.length - keptUnrelatedTracker.length;

  const targetTitleKey = normalizeJobTitle(
    currentApplication?.title ?? posting.title,
  );
  const alreadySentToEmployer = sameEmployerApplications
    .filter(
      (record) =>
        (record.state === "submitted" ||
          record.submissionOutcome?.outcome === "submitted") &&
        !employersKnownAndIncompatible(record.company, targetCompany),
    )
    .map((record) => {
      const employerCompatible =
        isSameEmployer(record.company, targetCompany) ||
        (employerTokens(record.company).length === 0 &&
          employerTokens(targetCompany).length === 0);
      const samePostingUrl =
        employerCompatible &&
        recordUrls(record).some((url) => {
          const normalized = normalizedUrlKey(url);
          return Boolean(normalized && targetNormalizedUrls.has(normalized));
        });
      return {
        applicationId: record.id,
        title: record.title,
        submittedAt:
          record.submittedAt ??
          record.submissionOutcome?.verifiedAt ??
          record.submissionOutcome?.attemptedAt ??
          null,
        sameTitle:
          targetTitleKey.length > 0 &&
          normalizeJobTitle(record.title) === targetTitleKey,
        ...(samePostingUrl ? { samePostingUrl: true } : {}),
      };
    })
    .sort((left, right) => {
      const leftUrl = left.samePostingUrl === true;
      const rightUrl = right.samePostingUrl === true;
      if (leftUrl !== rightUrl) return leftUrl ? -1 : 1;
      if (left.sameTitle !== right.sameTitle) return left.sameTitle ? -1 : 1;
      return left.applicationId - right.applicationId;
    });

  const sameEmployerHistory = [
    ...sameEmployerApplications,
    ...sameEmployerTracker,
  ];
  const unrelatedHistorySummary =
    omittedCount > 0 || omittedTrackerCount > 0
      ? {
          ...(omittedCount > 0
            ? {
                omittedApplications: omittedCount,
                omittedSubmittedApplications: omittedApplications.filter(
                  (entry) =>
                    entry.state === "submitted" ||
                    entry.submissionOutcome?.outcome === "submitted",
                ).length,
                earliestOmittedUpdatedAt: omittedApplications[0]?.updatedAt,
                latestOmittedUpdatedAt: omittedApplications.at(-1)?.updatedAt,
              }
            : {}),
          ...(omittedTrackerCount > 0
            ? { omittedTrackerEntries: omittedTrackerCount }
            : {}),
          note: "Full history for this application, posting, and employer/origin is already included in sameEmployerHistory. Older unrelated-employer records are summarized here to keep Turn-1 context compact; read_context_history / read_context_part can inspect archived earlier turns if ever needed.",
        }
      : undefined;

  return {
    completeBlocks: allRecentBlocks.slice(firstKeptBlock, totalCompleteBlocks),
    partialBlock: allRecentBlocks[totalCompleteBlocks],
    alreadySentToEmployer,
    currentApplication,
    sameEmployerHistory,
    otherTrackerHistory: keptUnrelatedTracker,
    unrelatedHistorySummary,
  };
}

export function applicationModelFactsMessages(
  sources: ApplyAnswerSources,
  payDisclosed: boolean,
  applicationRecordId?: string,
  openNeedsYouQuestions?: ApplyAgentConfig["openNeedsYouQuestions"],
  startingUrl?: string,
) {
  const reusableAnswers: ApplyAnswerSources["reusableAnswers"][number][] = [];
  const applicationAnswers: typeof reusableAnswers = [];
  for (const answer of sources.reusableAnswers) {
    if (
      answer.id.startsWith("application_") ||
      answer.applicationScope?.applicationRecordId ||
      answer.applicationScope?.resultId
    )
      applicationAnswers.push(answer);
    else reusableAnswers.push(answer);
  }
  const ownerFacts = modelOwnerFacts(sources, { payDisclosed });
  const history = modelHistory(
    sources.history,
    sources.posting,
    applicationRecordId,
    startingUrl,
  );
  const jobFacts = {
    ...applicationJobFacts(sources, { payDisclosed }),
    alreadySentToEmployer: history.alreadySentToEmployer,
    currentApplication: history.currentApplication,
    sameEmployerHistory: history.sameEmployerHistory,
    otherTrackerHistory: history.otherTrackerHistory,
    unrelatedHistorySummary: history.unrelatedHistorySummary,
    savedAnswers: applicationSavedAnswers(applicationAnswers),
  };
  return {
    owner:
      'The person\'s facts (applicant record: saved Profile including applicationFacts and standingFacts, and original imported resume; saved answers are supplied separately). Reuse applicationFacts (noticePeriod, contractB2bPreference, aiScreeningConsent, standingFacts) and workEligibility directly instead of asking again. A storedFactCatalog entry with at references the unchanged scalar at that JSON Pointer in this same object; use that scalar as its value and keep id as storedFactId. Never type the pointer itself. Each proofBank entry carries a provenance block naming the employer, role, or project it belongs to (or attribution: "unattributed" when none is linked). Keep every metric and accomplishment bound to its own employer or project: never transfer a result from one employer to another, never attribute an unattributed proof point to an employer unless experiences or the original imported resume explicitly makes that connection, and whenever an answer combines achievements from different employers or personal projects in the same answer, paragraph, or sentence, name each employer or project explicitly in its own clause instead of letting a prior employer opening carry across a semicolon or conjunction:\n' +
      serializeApplicationData(ownerFacts),
    completeHistory: history.completeBlocks,
    partialHistory: history.partialBlock,
    savedAnswers: reusableAnswers.length
      ? "The person's saved answers (data). Answers with context.scope \"global\" apply across every site and employer (respecting context.country when set); reuse them directly without asking again. Use each record's storedFactId for its answer:\n" +
        serializeApplicationData(applicationSavedAnswers(reusableAnswers))
      : undefined,
    job:
      "Facts for this application. Follow the person's taskGuidance when supplied. alreadySentToEmployer (when present) lists prior confirmed submissions to this employer — check samePostingUrl or sameTitle entries immediately before filling or sending so you do not submit a duplicate posting (finish with duplicateOfApplication when it is the same posting). currentApplication is this run's own history. sameEmployerHistory holds full recorded applications and tracker entries for this employer, posting, or site origin — check confirmed submissions against any employer-wide quota or duplicate-role rule before filling or sending. Any savedAnswers here are scoped to an application; read them alongside the person's saved-answer library. Each record gives its storedFactId:\n" +
      serializeApplicationData(jobFacts) +
      (openNeedsYouQuestions?.length
        ? "\nOpen Needs you questions (openNeedsYouQuestions, data — reuse existingQuestionId when format-compatible, or set sameAsTaskId and matching factKey when asking the same fact in another format; match country for work authorization or sponsorship):\n" +
          JSON.stringify(openNeedsYouQuestions)
        : ""),
  };
}
