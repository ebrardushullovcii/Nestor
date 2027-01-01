import type { JobDiscoveryTarget } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { copyHeavySource, type heavyCardCacheFor } from "./heavy-cards";
import {
  completedHistory,
  type StoredNavigation,
  type createSourceNavigation,
} from "./source-navigation";

type Navigation = ReturnType<typeof createSourceNavigation>;

interface CarryProgressDeps {
  heavyCache: ReturnType<typeof heavyCardCacheFor>;
  navigationRows: Navigation["navigationRows"];
  saveNavigation: Navigation["saveNavigation"];
  pageLog: Navigation["pageLog"];
  copyProgress: (from: string, to: string, sourceId: string) => void;
}

/** A regular search refreshes the entry page. Only unfinished detail
 * reads become queue rows. Earlier coverage is evidence for navigation,
 * never a reason to skip a page or count a card in the new search. */
export function carryProgress(
  store: JobStore,
  {
    heavyCache,
    navigationRows,
    saveNavigation,
    pageLog,
    copyProgress,
  }: CarryProgressDeps,
  {
    to,
    target,
    continuing,
  }: { to: string; target: JobDiscoveryTarget; continuing: boolean },
): void {
  const { sql } = store;
  const previous = sql(
    `SELECT q.search_id, s.state, s.lane, s.message, s.cards, r.started_at
     FROM search_source_queue q JOIN searches r ON r.id=q.search_id
     LEFT JOIN search_sources s ON s.search_id=q.search_id AND s.source_id=q.source_id
     WHERE q.source_id=? AND q.search_id<>?
       AND json_extract(q.target_json, '$.startingUrl')=?
     ORDER BY q.rowid DESC LIMIT 1`,
  ).get(target.id, to, target.startingUrl) as
    | {
        search_id: string;
        state: string | null;
        lane: string | null;
        message: string | null;
        cards: number | null;
        started_at: number;
      }
    | undefined;
  if (!previous) return;
  const from = previous.search_id;
  if (previous.state === "done") {
    sql(
      `INSERT INTO search_source_navigation(search_id, source_id, start_url, progress_json)
       SELECT ?, source_id, start_url, progress_json FROM search_source_navigation
       WHERE search_id=? AND source_id=? AND json_extract(progress_json,'$.historyOnly')=1`,
    ).run(to, from, target.id);
    return;
  }
  if (continuing) {
    copyProgress(from, to, target.id);
    return;
  }
  const pending = sql(
    `INSERT INTO search_listing_queue(search_id,source_id,url,card_json,browser_read)
     SELECT ?,source_id,url,card_json,browser_read FROM search_listing_queue
     WHERE search_id=? AND source_id=? AND completed_as IS NULL ORDER BY id`,
  ).run(to, from, target.id).changes;
  if (Number(pending) > 0 && heavyCache.bySearch.get(from)?.has(target.id)) {
    const copiedUrls = new Set(
      (
        sql(
          `SELECT url FROM search_listing_queue
           WHERE search_id=? AND source_id=? AND completed_as IS NULL`,
        ).all(to, target.id) as { url: string }[]
      ).map((row) => row.url),
    );
    copyHeavySource(heavyCache, from, to, target.id, copiedUrls);
  }
  const pages = pageLog(from, target.id);
  const indexPages = [...pages.urls()].map((url) => ({
    url,
    links: [...pages.links(url)!],
  }));
  const rows = navigationRows(from, target.id);
  const checkpoints = new Map(
    rows.map((row) => [
      row.start_url,
      JSON.parse(row.progress_json) as StoredNavigation,
    ]),
  );
  if (pending && rows.some((row) => row.start_url !== target.startingUrl)) {
    // Older queues did not distinguish root and directory cards. Preserve
    // unknown origins even when a completed directory isn't carried over.
    sql(
      `UPDATE search_listing_queue SET card_json=json_set(card_json,'$.nested',1)
       WHERE search_id=? AND source_id=? AND json_type(card_json,'$.nested') IS NULL`,
    ).run(to, target.id);
  }
  // Older browser walks may only have a report. HTTP page logs also
  // contain deliberate Quick boundaries and cannot establish a browser lane.
  if (
    previous.lane === "browser" &&
    !checkpoints.size &&
    !pending &&
    ((previous.state === "partial" && previous.message) ||
      indexPages.some((page) => page.links.some((link) => !pages.links(link))))
  ) {
    checkpoints.set(target.startingUrl, {
      currentUrl: target.startingUrl,
      visitedUrls: [],
      stepCount: 0,
      savedAt: new Date(previous.started_at).toISOString(),
      collected: previous.cards ?? 0,
    });
  }
  for (const [startUrl, progress] of checkpoints) {
    if (progress.historyOnly || progress.outcome?.complete) {
      const history = completedHistory(startUrl, progress);
      if (history) saveNavigation(to, target.id, startUrl, history);
      continue;
    }
    const prior = progress.priorCoverage;
    // A failed attempt may have an outcome but no new observations.
    const unchanged =
      prior &&
      !progress.collected &&
      (progress.outcome
        ? progress.outcome.pagesRead === 0
        : !progress.visitedUrls.length && !progress.stepCount);
    const savedAt = unchanged ? prior.savedAt : progress.savedAt;
    saveNavigation(to, target.id, startUrl, {
      currentUrl: startUrl,
      visitedUrls: [],
      stepCount: 0,
      collected: 0,
      savedAt,
      remainingWork: progress.remainingWork ?? [],
      deferredWork: progress.deferredWork ?? [],
      priorCoverage: unchanged
        ? prior
        : {
            savedAt,
            currentUrl: progress.currentUrl,
            visitedUrls: [
              ...new Set([
                ...(prior?.visitedUrls ?? []),
                ...progress.visitedUrls,
              ]),
            ],
            collected: progress.collected,
            ...(progress.outcome
              ? { pagesRead: progress.outcome.pagesRead }
              : {}),
            notes: progress.outcome?.notes.length
              ? progress.outcome.notes
              : previous.message
                ? [previous.message]
                : (prior?.notes ?? []),
            indexPages: indexPages.length
              ? indexPages
              : (prior?.indexPages ?? []),
            unreadPages: progress.unreadPages ?? prior?.unreadPages ?? [],
          },
    });
  }
}
