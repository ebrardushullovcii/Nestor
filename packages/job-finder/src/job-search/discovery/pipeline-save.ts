import type { FoundJob } from "@nestor/contracts";
import {
  filterMergedFitReadyJobIds,
  markVerifiedOpen,
} from "@nestor/db/job-store";
import type {
  CardEvidenceState,
  CountPreviouslySaved,
  NoteMissingSource,
  PipelineInput,
  PipelineStore,
} from "./pipeline-context";
import { type SourceWork } from "../run/source-work";

export function createPipelineSave(
  input: Pick<
    PipelineInput,
    "deps" | "searchId" | "signal" | "sources" | "count" | "write" | "fits"
  >,
  durable: PipelineStore,
  evidence: Pick<CardEvidenceState, "savedInRunIds" | "savedInRunAddedIds">,
  sightings: {
    noteMissingSource: NoteMissingSource;
    countPreviouslySaved: CountPreviouslySaved;
  },
) {
  const { deps, signal, sources } = input;
  const { savedInRunIds, savedInRunAddedIds } = evidence;
  const { noteMissingSource, countPreviouslySaved } = sightings;
  type Origins = ReturnType<typeof deps.store.jobOrigins>;
  const recordPairedOrigins = (
    saved: Saved,
    ids: NonNullable<Saved["ids"]>,
    kept: readonly FoundJob[],
  ) => {
    const addedSet = new Set(saved.added);
    const hiddenSet = new Set(saved.hidden);
    const mergedSet = new Set(saved.merged);
    for (const [index, id] of ids.entries()) {
      const item = kept[index]!;
      const source = sources.get(item.sourceId);
      if (addedSet.delete(id)) {
        if (source) source.row.added++;
        else noteMissingSource("save_origin", item.sourceId, 1);
      } else if (hiddenSet.delete(id)) {
        if (source) source.row.hidden++;
        else noteMissingSource("save_origin", item.sourceId, 1);
      } else if (mergedSet.has(id) && !item.hiddenReason) {
        if (source) source.row.merged = (source.row.merged ?? 0) + 1;
        else noteMissingSource("save_merged", item.sourceId, 1);
      }
    }
  };
  const recordOrigins = (
    saved: Saved,
    kept: readonly FoundJob[],
    origins: Origins,
  ) => {
    const touchedSources = new Set<SourceWork>();
    for (const item of kept) {
      const source = sources.get(item.sourceId);
      if (source) {
        source.row.found++;
        touchedSources.add(source);
      } else {
        noteMissingSource("save_found", item.sourceId, 1);
      }
    }
    if (saved.ids && saved.ids.length === kept.length) {
      recordPairedOrigins(saved, saved.ids, kept);
    } else {
      for (const id of saved.added.concat(saved.hidden)) {
        const sourceId = origins.get(id)?.sourceId;
        const source = sourceId ? sources.get(sourceId) : undefined;
        if (source) {
          if (saved.hidden.includes(id)) source.row.hidden++;
          else source.row.added++;
        } else if (sourceId) {
          noteMissingSource("save_origin", sourceId, 1);
        }
      }
      for (const id of saved.merged) {
        const sourceId = origins.get(id)?.sourceId;
        if (!sourceId) continue;
        const source = sources.get(sourceId);
        if (source) source.row.merged = (source.row.merged ?? 0) + 1;
        else noteMissingSource("save_merged", sourceId, 1);
      }
    }

    return touchedSources;
  };
  const save = (jobs: FoundJob[]) => {
    signal.throwIfAborted();
    const kept = jobs.map((job) =>
      job.hiddenReason?.startsWith("Closed:")
        ? { ...job, hideOwner: "closed_listing" as const }
        : job,
    );
    const saved = deps.store.saveFoundJobs({
      searchId: input.searchId,
      jobs: kept,
    });
    deps.store.closeFoundUrls(
      kept
        .filter((job) => job.hiddenReason?.startsWith("Closed:"))
        .map((job) => job.url),
    );

    markOpen(deps.store, saved, kept);
    // Only where each job was seen and its stage note: reading whole
    // listings back here cost a 900-site search half a second of main.
    const savedIds = [...saved.added, ...saved.hidden, ...saved.merged];
    const origins = deps.store.jobOrigins(savedIds);

    const touchedSources = recordOrigins(saved, kept, origins);
    // Every sighting above is merged before a fit request gets its job id.
    if (saved.ids && saved.ids.length === kept.length) {
      const addedSet = new Set(saved.added);
      for (const [index, id] of saved.ids.entries()) {
        const savedJob = kept[index]!;
        const key = `${savedJob.sourceId}\n${savedJob.url}`;
        savedInRunIds.set(key, id);
        if (addedSet.has(id)) savedInRunAddedIds.set(key, id);
      }
    }
    input.count({
      found: jobs.length,
      added: saved.added.length,
      merged: saved.merged.length,
    });
    countPreviouslySaved(saved.alreadySaved ?? []);
    for (const source of touchedSources) {
      input.write(source);
      durable.put(input.searchId, source.row);
    }
    const isNotClosed = (id: number) =>
      !origins.get(id)?.stageNote?.startsWith("Closed:");
    const freshToFit = [...saved.added, ...saved.hidden].filter(isNotClosed);
    if (freshToFit.length) input.fits.enqueue(freshToFit);
    // Only enqueue merged rows that genuinely need a fit judgment right now
    // (unscored or listing content changed -> fit_stale=1). Unchanged cached
    // rows (fit_stale=0), view-deferred rows (fit_stale=4), and explicit bulk
    // re-scores (fit_stale=5, drained in post-search recovery) stay untouched.
    const candidateMerged = saved.merged.filter(isNotClosed);
    const mergedToFit =
      typeof deps.store.sql === "function"
        ? filterMergedFitReadyJobIds(deps.store.sql, candidateMerged)
        : candidateMerged.filter((id) => {
            const job = deps.store.getJobForFit(id);
            return Boolean(job && !job.fitForceRescore);
          });
    if (mergedToFit.length) input.fits.enqueue(mergedToFit, { fresh: false });
  };

  return save;
}

type Store = PipelineInput["deps"]["store"];
type Saved = ReturnType<Store["saveFoundJobs"]>;

function markOpen(store: Store, saved: Saved, kept: readonly FoundJob[]) {
  if (
    saved.ids &&
    saved.ids.length === kept.length &&
    typeof store.sql === "function"
  ) {
    const verifiedOpenIds = new Set<number>();
    for (const [index, id] of saved.ids.entries()) {
      const item = kept[index]!;
      if (
        item.facts?.employerPosting &&
        !item.hiddenReason &&
        !item.facts.atsAvailabilityEvidence &&
        !item.facts.applyLinkRedirectEvidence?.genericOrNonPosting
      ) {
        verifiedOpenIds.add(id);
      }
    }
    if (verifiedOpenIds.size)
      markVerifiedOpen(store.sql, [...verifiedOpenIds], Date.now());
  }
}
