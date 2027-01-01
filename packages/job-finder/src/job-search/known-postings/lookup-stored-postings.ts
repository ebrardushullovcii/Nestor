import { type JobStore } from "@nestor/db/job-store";
import {
  type KnownPostingMatch,
  type KnownPostingQuery,
} from "./known-posting-types";
import { normalizeKnownUrl, findJobIdByKnownUrl } from "./known-posting-url";
import {
  UNSTATED,
  normalizeText,
  employerName,
  sameEmployer,
  rolePrefix,
  roleRangeEnd,
} from "./known-posting-names";
import {
  type StoredJobState,
  loadJobState,
  strongerMatch,
  postingNumberState,
} from "./stored-posting-state";

interface SourceJobIndex {
  byTitle: Map<string, Array<{ id: number; employer: string }>>;
}

function loadSourceJobIndex(
  store: JobStore,
  sourceId: string,
  cache: Map<string, SourceJobIndex>,
): SourceJobIndex {
  const existing = cache.get(sourceId);
  if (existing) return existing;
  const rows = store
    .sql(
      `SELECT DISTINCT j.id, j.company, j.title
       FROM job_sightings s
       JOIN jobs j ON j.id = s.job_id
       WHERE s.source_id = ?`,
    )
    .all(sourceId) as { id: number; company: string; title: string }[];
  const byTitle = new Map<string, Array<{ id: number; employer: string }>>();
  for (const row of rows) {
    const titleNorm = normalizeText(row.title);
    const rawCompany = normalizeText(row.company);
    const employer = employerName(row.company);
    if (
      titleNorm.length < 4 ||
      UNSTATED.has(titleNorm) ||
      !employer ||
      UNSTATED.has(rawCompany)
    ) {
      continue;
    }
    const list = byTitle.get(titleNorm) ?? [];
    list.push({ id: row.id, employer });
    byTitle.set(titleNorm, list);
  }
  const built: SourceJobIndex = { byTitle };
  cache.set(sourceId, built);
  return built;
}

function cardLineSegments(cardLines: readonly string[]): {
  normalizedLines: Set<string>;
  normalizedEmployers: Set<string>;
} {
  const normalizedLines = new Set<string>();
  const normalizedEmployers = new Set<string>();
  const addSegment = (raw: string) => {
    const norm = normalizeText(raw);
    if (!norm) return;
    normalizedLines.add(norm);
    const emp = employerName(raw);
    if (emp && !UNSTATED.has(norm)) {
      normalizedEmployers.add(emp);
    }
  };
  for (const line of cardLines) {
    addSegment(line);
    for (const part of line.split(/\s*(?:•|·|\||—|–|\s-\s)\s*/u)) {
      if (part.trim()) addSegment(part);
    }
  }
  return { normalizedLines, normalizedEmployers };
}

/**
 * Resolves persisted DB posting status (`applied`, `shortlisted`, `resume`,
 * `hidden`, `saved`) for browser discovery queries by canonical URL,
 * `sourceJobId`, explicit `(company, title)`, or source-scoped visible card
 * lines. Strictly read-only.
 */
export function lookupKnownPostingsInStore(
  store: JobStore,
  queries: readonly KnownPostingQuery[],
): Map<number, KnownPostingMatch> {
  const results = new Map<number, KnownPostingMatch>();
  if (queries.length === 0) return results;

  const findByKey = store.sql("SELECT job_id FROM job_keys WHERE key = ?");
  const findByRoleRange = store.sql(
    "SELECT job_id FROM job_keys WHERE key >= ? AND key < ?",
  );
  const stateCache = new Map<number, StoredJobState | null>();
  const sourceIndexCache = new Map<string, SourceJobIndex>();

  for (let index = 0; index < queries.length; index += 1) {
    const query = queries[index];
    if (!query) continue;

    // 1. Canonical URL (or proven redirect alias) lookup
    if (query.url?.trim()) {
      const normalizedQueryUrl = normalizeKnownUrl(query.url);
      const hit = findJobIdByKnownUrl(findByKey, normalizedQueryUrl);
      if (hit) {
        const state = loadJobState(store, hit.job_id, stateCache);
        if (state) {
          results.set(index, toMatch(state, "url"));
          continue;
        }
      }
    }

    // 2. Source-scoped job ID lookup
    const sourceId = query.sourceId?.trim();
    const sourceJobId = query.sourceJobId?.trim();
    const sourceMatch = matchSourceJobId(query, sourceId, sourceJobId, {
      findByKey,
      store,
      stateCache,
    });
    if (sourceMatch) {
      results.set(index, sourceMatch);
      continue;
    }

    // 2b. The board's posting number in a retitled address of a saved job
    if (sourceId && query.url?.trim()) {
      const state = postingNumberState(
        store,
        {
          url: query.url,
          sourceId,
          sourceJobId,
          company: query.company,
        },
        stateCache,
      );
      if (state) {
        results.set(index, toMatch(state, "source_job_id"));
        continue;
      }
    }

    // 3. Explicit normalized (company, title) lookup
    const explicit = matchExplicitRole(
      query,
      findByRoleRange,
      store,
      stateCache,
    );
    if (explicit) {
      results.set(index, explicit);
      continue;
    }

    // 4. Card-line normalized (company, title) lookup scoped to this source
    const cardMatch = matchCardLines(query, sourceId, {
      store,
      sourceIndexCache,
      stateCache,
    });
    if (cardMatch) results.set(index, cardMatch);
  }

  return results;
}

const toMatch = (
  state: StoredJobState,
  matchedBy: KnownPostingMatch["matchedBy"],
): KnownPostingMatch => ({
  status: state.status,
  locked: state.locked,
  matchedBy,
  complete: state.complete,
});

function matchExplicitRole(
  query: KnownPostingQuery,
  findByRoleRange: ReturnType<JobStore["sql"]>,
  store: JobStore,
  stateCache: Map<number, StoredJobState | null>,
): KnownPostingMatch | undefined {
  if (query.company?.trim() && query.title?.trim()) {
    const prefix = rolePrefix(query.company, query.title);
    if (prefix) {
      const hits = findByRoleRange.all(prefix, roleRangeEnd(prefix)) as {
        job_id: number;
      }[];
      let best: KnownPostingMatch | undefined;
      for (const hit of hits) {
        const state = loadJobState(store, hit.job_id, stateCache);
        if (!state) continue;
        best = strongerMatch(best, toMatch(state, "company_title"));
      }
      return best;
    }
  }
  return undefined;
}

function matchCardLines(
  query: KnownPostingQuery,
  sourceId: string | undefined,
  {
    store,
    sourceIndexCache,
    stateCache,
  }: {
    store: JobStore;
    sourceIndexCache: Map<string, SourceJobIndex>;
    stateCache: Map<number, StoredJobState | null>;
  },
): KnownPostingMatch | undefined {
  if (sourceId && query.cardLines && query.cardLines.length > 0) {
    const sourceIndex = loadSourceJobIndex(store, sourceId, sourceIndexCache);
    if (sourceIndex.byTitle.size > 0) {
      const { normalizedLines, normalizedEmployers } = cardLineSegments(
        query.cardLines,
      );
      return matchIndexedCardRole(
        sourceIndex,
        { normalizedLines, normalizedEmployers },
        store,
        stateCache,
      );
    }
  }
  return undefined;
}

function matchIndexedCardRole(
  sourceIndex: SourceJobIndex,
  { normalizedLines, normalizedEmployers }: ReturnType<typeof cardLineSegments>,
  store: JobStore,
  stateCache: Map<number, StoredJobState | null>,
): KnownPostingMatch | undefined {
  let best: KnownPostingMatch | undefined;
  for (const line of normalizedLines) {
    const candidates = sourceIndex.byTitle.get(line);
    if (!candidates) continue;
    for (const candidate of candidates) {
      if (!normalizedEmployers.has(candidate.employer)) continue;
      const state = loadJobState(store, candidate.id, stateCache);
      if (!state) continue;
      best = strongerMatch(best, toMatch(state, "company_title"));
    }
  }
  return best;
}

function matchSourceJobId(
  query: KnownPostingQuery,
  sourceId: string | undefined,
  sourceJobId: string | undefined,
  {
    findByKey,
    store,
    stateCache,
  }: {
    findByKey: ReturnType<JobStore["sql"]>;
    store: JobStore;
    stateCache: Map<number, StoredJobState | null>;
  },
): KnownPostingMatch | undefined {
  if (sourceId && sourceJobId) {
    const hit = findByKey.get(`id:${sourceId}:${sourceJobId.toLowerCase()}`) as
      | { job_id: number }
      | undefined;
    if (hit) {
      const state = loadJobState(store, hit.job_id, stateCache);
      if (
        state &&
        (!query.company?.trim() || sameEmployer(state.company, query.company))
      ) {
        return toMatch(state, "source_job_id");
      }
    }
  }

  return undefined;
}
