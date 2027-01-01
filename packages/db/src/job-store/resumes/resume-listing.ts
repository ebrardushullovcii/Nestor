import { type JobStage } from "@nestor/contracts";
import { syncListingCardRecordFingerprint } from "../jobs/found/listing-card-evidence";
import { FIT_LOCKED_JOB } from "../fit/fit-rules";
import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
export function resumeListing(
  context: Pick<ResumeContext, "store" | "sql">,
): Pick<ResumeStore, "saveListing"> {
  const { store, sql } = context;
  return {
    saveListing(jobId, description, facts) {
      // Pre-writer live posting reads refresh description/facts for resume
      // writing on already-shortlisted jobs:
      // - Keep existing fit_stale untouched when fit-relevant listing text did
      //   not change, or when the row is already applied, closed, unscored, or
      //   already queued in a ready/explicit lane (fit_stale IN (1, 2, 5)).
      // - When the live posting read brings materially different description or
      //   card text on a scored fit_stale=0 row, mark it view-deferred
      //   (fit_stale=4) so bulk resume writes never trigger unsolicited
      //   mid-wave fit_batch calls while viewport requests (prioritizeFit /
      //   requestDeferredFits) and explicit rescores still pick up the change.
      const readFitListingFacts = (
        factsJson: string | null,
      ): {
        listingCardText: string | null;
        fullListingRead: boolean | null;
        atsAvailabilityKey: string | null;
        applyLinkRedirectKey: string | null;
        activeFeedAbsentSourceId: string | null;
      } => {
        const empty = {
          listingCardText: null,
          fullListingRead: null,
          atsAvailabilityKey: null,
          applyLinkRedirectKey: null,
          activeFeedAbsentSourceId: null,
        };
        if (!factsJson) return empty;
        try {
          const parsed: unknown = JSON.parse(factsJson);
          if (parsed && typeof parsed === "object") {
            const record = parsed as {
              listingCardText?: unknown;
              fullListingRead?: unknown;
              atsAvailabilityEvidence?: unknown;
              applyLinkRedirectEvidence?: unknown;
              activeFeedEvidence?: unknown;
            };
            const ats =
              record.atsAvailabilityEvidence &&
              typeof record.atsAvailabilityEvidence === "object"
                ? (record.atsAvailabilityEvidence as Record<string, unknown>)
                : null;
            const redirect =
              record.applyLinkRedirectEvidence &&
              typeof record.applyLinkRedirectEvidence === "object"
                ? (record.applyLinkRedirectEvidence as Record<string, unknown>)
                : null;
            const feed =
              record.activeFeedEvidence &&
              typeof record.activeFeedEvidence === "object"
                ? (record.activeFeedEvidence as Record<string, unknown>)
                : null;
            return {
              listingCardText:
                typeof record.listingCardText === "string"
                  ? record.listingCardText
                  : null,
              fullListingRead:
                typeof record.fullListingRead === "boolean"
                  ? record.fullListingRead
                  : null,
              atsAvailabilityKey: ats
                ? JSON.stringify({
                    provider: ats.provider ?? null,
                    requestedUrl: ats.requestedUrl ?? null,
                    observedUrl: ats.observedUrl ?? null,
                    reason: ats.reason ?? null,
                    status: ats.status ?? null,
                  })
                : null,
              applyLinkRedirectKey: redirect
                ? JSON.stringify({
                    requestedUrl: redirect.requestedUrl ?? null,
                    landedUrl: redirect.landedUrl ?? null,
                    differentHost: Boolean(redirect.differentHost),
                    genericOrNonPosting: Boolean(redirect.genericOrNonPosting),
                  })
                : null,
              activeFeedAbsentSourceId:
                feed?.absentFromLatestCompleteRead === true &&
                typeof feed.sourceId === "string"
                  ? feed.sourceId
                  : null,
            };
          }
        } catch {
          return empty;
        }
        return empty;
      };
      store.transaction(() => {
        const prior = sql(
          `SELECT j.stage, j.hide_owner, j.fit_score, j.fit_stale,
                  CASE WHEN ${FIT_LOCKED_JOB} THEN 1 ELSE 0 END AS fit_locked,
                  d.description, d.facts_json
           FROM jobs j
           LEFT JOIN job_details d ON d.job_id = j.id
           WHERE j.id = ?`,
        ).get(jobId) as
          | {
              stage: JobStage;
              hide_owner: string | null;
              fit_score: number;
              fit_stale: number;
              fit_locked: number;
              description: string | null;
              facts_json: string | null;
            }
          | undefined;
        sql(
          `UPDATE job_details SET description = ?, facts_json = json_patch(
             ?, json_object(
               'employerPageLocation', json_extract(facts_json, '$.employerPageLocation'),
               'employerPosting', json_extract(facts_json, '$.employerPosting'),
               'listingLocation', json_extract(facts_json, '$.listingLocation')
             )
           ) WHERE job_id = ?`,
        ).run(description, JSON.stringify(facts), jobId);
        // Keep listing_card_evidence.record_fingerprint synced so pre-writer
        // live refreshes never make unchanged ATS/board cards look mutated on
        // the next discovery cycle.
        syncListingCardRecordFingerprint(sql, jobId);
        if (prior === undefined) return;
        if (prior.fit_locked === 1) {
          sql(
            "UPDATE jobs SET fit_stale = 0 WHERE id = ? AND fit_stale <> 0",
          ).run(jobId);
          return;
        }
        const updated = sql(
          "SELECT description, facts_json FROM job_details WHERE job_id = ?",
        ).get(jobId) as
          | { description: string | null; facts_json: string | null }
          | undefined;
        const priorFacts = readFitListingFacts(prior.facts_json);
        const updatedFacts = readFitListingFacts(updated?.facts_json ?? null);
        const listingContentChanged =
          (updated?.description ?? null) !== prior.description ||
          updatedFacts.listingCardText !== priorFacts.listingCardText ||
          updatedFacts.fullListingRead !== priorFacts.fullListingRead ||
          updatedFacts.atsAvailabilityKey !== priorFacts.atsAvailabilityKey ||
          updatedFacts.applyLinkRedirectKey !==
            priorFacts.applyLinkRedirectKey ||
          updatedFacts.activeFeedAbsentSourceId !==
            priorFacts.activeFeedAbsentSourceId;
        const nextFitStale =
          prior.hide_owner === "closed_listing" ||
          prior.fit_score < 0 ||
          prior.fit_stale !== 0
            ? prior.fit_stale
            : listingContentChanged
              ? 4
              : 0;
        sql("UPDATE jobs SET fit_stale = ? WHERE id = ?").run(
          nextFitStale,
          jobId,
        );
      });
    },
  };
}
