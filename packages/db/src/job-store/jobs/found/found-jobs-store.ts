import type { SamePostingMergeReport, JobStore } from "../../shared/store";

import { postingNumberLinks } from "../../postings/posting-numbers";
import { normalizeUrl } from "../../postings/urls";
import { writeFoundJobs } from "./found-jobs";
import { CHANGE_ID_LIMIT } from "../list/job-moves";
import {
  prepareListingCards,
  rememberClosedCards,
  rememberListingCardReads,
} from "./listing-card-evidence";
import { samePostingMergeSteps } from "../duplicates/same-postings";
import { lookupSeenCards, rememberSeenCards } from "./seen-cards";

type FoundJobsStore = Pick<
  JobStore,
  | "lookupSeenCards"
  | "rememberSeenCards"
  | "findKnownUrls"
  | "samePostingNumberJobs"
  | "prepareListingCards"
  | "knownListingsByUrl"
  | "saveFoundJobs"
  | "mergeSamePostings"
  | "mergeSamePostingsInSlices"
  | "closeFoundUrls"
>;

/** What a search reads before it opens a listing, and what it saves after. */
export function foundJobsStore({
  db,
  sql,
  transaction,
  notify,
}: Pick<JobStore, "db" | "sql" | "transaction" | "notify">): FoundJobsStore {
  const notifyJoinedPostings = (report: SamePostingMergeReport): void => {
    if (!report.merged.length && !report.untangled.length) return;
    notify({
      cause: "found",
      stages: ["found", "hidden", "shortlisted", "resume", "applied"],
      ids: null,
      searchId: null,
    });
  };

  return {
    lookupSeenCards: (cards, roleGoalsKey) =>
      lookupSeenCards(sql, cards, roleGoalsKey),
    rememberSeenCards: (cards) => {
      if (cards.length) transaction(() => rememberSeenCards(sql, cards));
    },

    findKnownUrls(urls) {
      const find = sql("SELECT 1 FROM job_keys WHERE key = ?");
      return [...new Set(urls)].filter((url) => {
        const normalized = normalizeUrl(url);
        return Boolean(
          find.get(`url:${normalized}`) ?? find.get(`alias:${normalized}`),
        );
      });
    },
    samePostingNumberJobs: (listing) =>
      postingNumberLinks(sql, {
        url: listing.url,
        company: listing.company ?? "",
        sourceId: listing.sourceId,
        sourceJobId: listing.sourceJobId ?? null,
      }).map((link) => link.jobId),
    prepareListingCards: (cards) =>
      transaction(() => prepareListingCards(sql, cards)),
    knownListingsByUrl(urls) {
      const keys = [...new Set(urls)].map((url) => {
        const normalized = normalizeUrl(url);
        return [url, `url:${normalized}`, `alias:${normalized}`];
      });
      const rows =
        sql(`SELECT item.value ->> 0 AS url, j.id, j.found_by AS foundBy, j.posted_at AS postedAtMs
        FROM json_each(?) item
        JOIN job_keys k ON k.key IN (item.value ->> 1, item.value ->> 2)
        JOIN jobs j ON j.id = k.job_id`).all(JSON.stringify(keys)) as {
          url: string;
          id: number;
          foundBy: string | null;
          postedAtMs: number;
        }[];
      return new Map(rows.map((row) => [row.url, row]));
    },

    saveFoundJobs({ searchId, jobs }) {
      if (jobs.length === 0)
        return { added: [], hidden: [], merged: [], ids: [] };
      return transaction(() => {
        const {
          added,
          hidden,
          merged,
          alreadySaved,
          ids: byInput,
          mergedStages,
        } = writeFoundJobs(sql, searchId, jobs, Date.now());
        rememberListingCardReads(sql, jobs, byInput);
        const stages = new Set(mergedStages);
        if (added.length > 0) stages.add("found");
        if (hidden.length > 0) stages.add("hidden");
        const ids = [...added, ...hidden, ...merged];
        notify({
          cause: "found",
          stages: [...stages],
          ids: ids.length > CHANGE_ID_LIMIT ? null : ids,
          searchId,
        });
        return {
          added,
          hidden,
          merged,
          alreadySaved: alreadySaved ?? [],
          ids: byInput,
        };
      });
    },

    mergeSamePostings() {
      return transaction(() => {
        const report = runAtOnce(samePostingMergeSteps(sql));
        notifyJoinedPostings(report);
        return report;
      });
    },

    async mergeSamePostingsInSlices() {
      const report = await runInSlices(samePostingMergeSteps(sql), {
        transaction,
        isActive: () => db.isOpen,
      });
      if (report) notifyJoinedPostings(report);
      return report;
    },

    closeFoundUrls(urls, cards = []) {
      if (!urls.length) return 0;
      return transaction(() => {
        // A removed mirror is evidence about that listing alone. Only a
        // closure at the saved listing or application address retires the job.
        const rows =
          sql(`SELECT DISTINCT j.id FROM jobs j JOIN job_sightings s ON s.job_id = j.id
          WHERE (j.stage = 'found' OR (j.stage='hidden' AND j.hide_owner IN ('age_retention','ineligible_listing'))) AND s.url IN (SELECT value FROM json_each(?))
            AND (s.url = j.url OR s.url = j.apply_url)`).all(
            JSON.stringify(urls),
          ) as { id: number }[];
        const ids = rows.map((row) => row.id);
        if (ids.length) {
          sql(`UPDATE jobs SET closed_from_stage = 'found', stage = 'hidden', hide_owner='closed_listing', stage_at = ?, stage_note = 'Closed: this vacancy is no longer accepting applications.'
            WHERE id IN (SELECT value FROM json_each(?)) AND (stage = 'found' OR hide_owner IN ('age_retention','ineligible_listing'))`).run(
            Date.now(),
            JSON.stringify(ids),
          );
        }
        if (cards.length) rememberClosedCards(sql, urls, cards);
        if (!ids.length) return 0;
        notify({
          cause: "stage",
          stages: ["found", "hidden"],
          ids,
          searchId: null,
        });
        return ids.length;
      });
    },
  };
}

/**
 * Long maintenance work written as a generator that pauses after each small
 * piece. The same steps run in one go (`runAtOnce`), or a few milliseconds at
 * a time with the app's other work let in between (`runInSlices`).
 */
type WorkSteps<Result> = Generator<undefined, Result>;

/** Short enough that a click or a frame waiting behind a slice isn't felt. */
const SLICE_MS = 8;

export function runAtOnce<Result>(steps: WorkSteps<Result>): Result {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * Each slice is saved in its own transaction, so nothing is held open while
 * other work runs. Returns null when `isActive` says to stop part-way.
 */
export async function runInSlices<Result>(
  steps: WorkSteps<Result>,
  options: {
    transaction: <T>(write: () => T) => T;
    isActive: () => boolean;
  },
): Promise<Result | null> {
  for (;;) {
    if (!options.isActive()) return null;
    const step = options.transaction(() => {
      const until = performance.now() + SLICE_MS;
      let next = steps.next();
      while (!next.done && performance.now() < until) next = steps.next();
      return next;
    });
    if (step.done) return step.value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
