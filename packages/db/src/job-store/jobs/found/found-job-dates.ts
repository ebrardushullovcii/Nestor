import type { FoundJob, SourcePostingDate } from "@nestor/contracts";
import {
  classifyPostingDateSource,
  extractSourcePostingDatesFromJob,
  mergeSourcePostingDates,
  selectAuthoritativePostedAtMs,
} from "../../postings/source-posting-dates";
import { normalizeUrl } from "../../postings/urls";
import { isEmployerOrAtsListingUrl } from "../../postings/apply-targets";
import type { SavedListingRecord } from "./own-listing-fields";

export const REPOST_MIN_ADVANCE_MS = 7 * 24 * 60 * 60 * 1000;

export const REPOST_MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

function toMs(iso: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function mergeListingDates(input: {
  existingFacts: Record<string, unknown>;
  existingRecord: SavedListingRecord | undefined;
  incomingSourceDates: SourcePostingDate[];
  now: number;
  postedAt: number;
}) {
  const { existingFacts, existingRecord, incomingSourceDates, now, postedAt } =
    input;
  const existingStoredSourceDates: SourcePostingDate[] = Array.isArray(
    existingFacts.sourcePostingDates,
  )
    ? (existingFacts.sourcePostingDates as SourcePostingDate[])
    : [];
  const existingBaselineDates: SourcePostingDate[] =
    existingStoredSourceDates.length > 0
      ? existingStoredSourceDates
      : existingRecord
        ? extractSourcePostingDatesFromJob({
            url: existingRecord.url,
            company: existingRecord.company,
            sourceId: existingRecord.source_label,
            sourceLabel: existingRecord.source_label,
            postedAt:
              existingRecord.posted_at > 0
                ? new Date(existingRecord.posted_at).toISOString()
                : null,
            facts: {
              atsProvider:
                typeof existingFacts.atsProvider === "string"
                  ? existingFacts.atsProvider
                  : null,
              employerPosting:
                existingFacts.employerPosting &&
                typeof existingFacts.employerPosting === "object"
                  ? (existingFacts.employerPosting as {
                      pageUrl: string;
                      postedAt?: string;
                    })
                  : undefined,
            },
            isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
          })
        : [];
  const mergedSourceDates =
    incomingSourceDates.length > 0 || existingBaselineDates.length > 0
      ? mergeSourcePostingDates({
          existing: existingBaselineDates,
          incoming: incomingSourceDates,
          normalizeUrl,
          now,
          repostMinAdvanceMs: REPOST_MIN_ADVANCE_MS,
          repostMaxFutureSkewMs: REPOST_MAX_FUTURE_SKEW_MS,
        })
      : [];
  const authoritativePostedAt = mergedSourceDates.length
    ? selectAuthoritativePostedAtMs(mergedSourceDates)
    : postedAt;
  // Employer ATS dates strictly beat board dates regardless of ingest order,
  // while same-source refreshes still respect the multi-week repost guard.
  const sourceDateUpgradesPostedAt =
    existingRecord !== undefined &&
    authoritativePostedAt > 0 &&
    authoritativePostedAt !== existingRecord.posted_at &&
    (existingRecord.posted_at === 0 ||
      mergedSourceDates.some(
        (entry) =>
          entry.sourceKind === "employer_ats" &&
          Date.parse(entry.postedAt) === authoritativePostedAt,
      ) ||
      (classifyPostingDateSource({
        url: existingRecord.url,
        company: existingRecord.company,
        atsProvider:
          typeof existingFacts.atsProvider === "string"
            ? existingFacts.atsProvider
            : null,
        isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
      }) === "board" &&
        mergedSourceDates.some(
          (entry) =>
            entry.sourceKind === "employer_direct" &&
            Date.parse(entry.postedAt) === authoritativePostedAt,
        )));
  // Advance posted_at on genuine multi-week same-board reposts while ignoring
  // ±1–2 day relative-age clock jitter ("9 days ago" shifting by minutes/hours).

  return {
    mergedSourceDates,
    authoritativePostedAt,
    sourceDateUpgradesPostedAt,
  };
}

export function readIncomingDates(job: FoundJob, now: number) {
  const incomingSourceDates = extractSourcePostingDatesFromJob({
    url: job.url,
    company: job.company,
    sourceId: job.sourceId,
    sourceLabel: job.sourceLabel,
    postedAt: job.postedAt,
    facts: job.facts,
    isEmployerOrAtsUrl: isEmployerOrAtsListingUrl,
  });
  const initialSourceDates = incomingSourceDates.length
    ? mergeSourcePostingDates({
        existing: [],
        incoming: incomingSourceDates,
        normalizeUrl,
        now,
        repostMinAdvanceMs: REPOST_MIN_ADVANCE_MS,
        repostMaxFutureSkewMs: REPOST_MAX_FUTURE_SKEW_MS,
      })
    : [];
  const postedAt = initialSourceDates.length
    ? selectAuthoritativePostedAtMs(initialSourceDates)
    : toMs(job.postedAt);

  return { incomingSourceDates, initialSourceDates, postedAt };
}
