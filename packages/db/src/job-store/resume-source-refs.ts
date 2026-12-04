import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ResumeDraftSchema, type ResumeDraft } from "@nestor/contracts";

import { createStatements, type Statements } from "./statements";

export const RESUME_SOURCE_REFS_SCHEMA = `
CREATE TABLE IF NOT EXISTS resume_source_refs (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resume_source_refs_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  migrated INTEGER NOT NULL DEFAULT 0,
  reclaim_pending INTEGER NOT NULL DEFAULT 0
);
`;

const POOL_FIELD = "_sourceRefPool";
const SETS_FIELD = "_sourceRefSets";
const VALID_SOURCE_REF_KEYS = new Set([
  "id",
  "sourceKind",
  "sourceId",
  "snippet",
]);
const VACUUM_MIN_BYTES_SAVED = 1024 * 1024;
const VACUUM_MIN_FREELIST_BYTES = 4 * 1024 * 1024;

type CompactableSourceRef = {
  id: string;
  sourceKind: string;
  sourceId?: string | null | undefined;
  snippet?: string | null | undefined;
};

type SourceRefPayload = {
  sourceKind: string;
  sourceId?: string | null | undefined;
  snippet?: string | null | undefined;
};

type PoolTuple = [refId: string, contentId: number];

export interface ResumeSourceRefsMigrationReport {
  migratedResumes: number;
  migratedPrevious: number;
  migratedChanges: number;
  bytesSaved: number;
  reclaimPending: boolean;
}

export interface MigrateResumeSourceRefsOptions {
  /** Skip table scans when `resume_source_refs_meta.migrated = 1`. */
  skipIfMigrated?: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCompactableSourceRef(value: unknown): value is CompactableSourceRef {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== "string" || typeof value.sourceKind !== "string") {
    return false;
  }
  if (
    value.sourceId !== undefined &&
    value.sourceId !== null &&
    typeof value.sourceId !== "string"
  ) {
    return false;
  }
  if (
    value.snippet !== undefined &&
    value.snippet !== null &&
    typeof value.snippet !== "string"
  ) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!VALID_SOURCE_REF_KEYS.has(key)) return false;
  }
  return true;
}

function isValidPoolTuple(value: unknown): value is PoolTuple {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "number" &&
    Number.isInteger(value[1]) &&
    value[1] > 0
  );
}

function isValidIndexArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "number" && Number.isInteger(entry) && entry >= 0,
    )
  );
}

/**
 * Serializes the non-ID fields of a `sourceRef` preserving exact key presence
 * (distinguishing omitted fields from explicit `null`) and escaping lone UTF-16
 * surrogates via well-formed `JSON.stringify` so SQLite UTF-8 storage is 100%
 * lossless.
 */
function serializeRefPayload(ref: CompactableSourceRef): string {
  const payload: SourceRefPayload = { sourceKind: ref.sourceKind };
  if (Object.hasOwn(ref, "sourceId")) payload.sourceId = ref.sourceId;
  if (Object.hasOwn(ref, "snippet")) payload.snippet = ref.snippet;
  return JSON.stringify(payload);
}

function hashPayloadJson(payloadJson: string): string {
  return createHash("sha256").update(payloadJson).digest("hex");
}

function resolveContentId(
  sql: Statements,
  ref: CompactableSourceRef,
  cache?: Map<string, number>,
): number {
  const payloadJson = serializeRefPayload(ref);
  const hash = hashPayloadJson(payloadJson);
  const cached = cache?.get(hash);
  if (cached !== undefined) return cached;

  const existing = sql("SELECT id FROM resume_source_refs WHERE hash = ?").get(
    hash,
  ) as { id: number } | undefined;
  if (existing) {
    cache?.set(hash, existing.id);
    return existing.id;
  }

  sql(
    `INSERT OR IGNORE INTO resume_source_refs (hash, payload_json)
     VALUES (?, ?)`,
  ).run(hash, payloadJson);
  const inserted = sql("SELECT id FROM resume_source_refs WHERE hash = ?").get(
    hash,
  ) as { id: number } | undefined;
  if (!inserted) {
    throw new Error(`Failed to persist resume_source_refs entry for ${hash}.`);
  }
  cache?.set(hash, inserted.id);
  return inserted.id;
}

function hasInlineSourceRefsInNode(node: unknown): boolean {
  if (!isPlainRecord(node)) return false;
  if (Array.isArray(node.sourceRefs)) {
    for (const ref of node.sourceRefs) {
      if (isCompactableSourceRef(ref)) return true;
    }
  }
  return false;
}

function draftHasInlineSourceRefs(draft: unknown): boolean {
  if (!isPlainRecord(draft) || !Array.isArray(draft.sections)) return false;
  for (const section of draft.sections) {
    if (hasInlineSourceRefsInNode(section)) return true;
    if (!isPlainRecord(section)) continue;
    if (Array.isArray(section.bullets)) {
      for (const bullet of section.bullets) {
        if (hasInlineSourceRefsInNode(bullet)) return true;
      }
    }
    if (Array.isArray(section.entries)) {
      for (const entry of section.entries) {
        if (hasInlineSourceRefsInNode(entry)) return true;
        if (!isPlainRecord(entry) || !Array.isArray(entry.bullets)) continue;
        for (const bullet of entry.bullets) {
          if (hasInlineSourceRefsInNode(bullet)) return true;
        }
      }
    }
  }
  return false;
}

function draftHasCompactPool(draft: unknown): boolean {
  return (
    isPlainRecord(draft) &&
    Array.isArray(draft[POOL_FIELD]) &&
    draft[POOL_FIELD].every(isValidPoolTuple)
  );
}

/**
 * Rehydrates a compacted stored draft object (with `_sourceRefPool` and
 * `_sourceRefSets`) back into standard inline `sourceRefs` arrays.
 * Legacy uncompacted objects pass through untouched with zero SQL queries.
 */
export function hydrateStoredResumeDraftObject(
  sql: Statements,
  parsed: unknown,
): unknown {
  if (!isPlainRecord(parsed)) return parsed;
  if (!draftHasCompactPool(parsed)) return parsed;

  const rawPool = parsed[POOL_FIELD] as PoolTuple[];
  const rawSets = Array.isArray(parsed[SETS_FIELD])
    ? (parsed[SETS_FIELD] as unknown[])
    : [];

  const contentIds = [...new Set(rawPool.map(([, contentId]) => contentId))];
  const contentById = new Map<number, SourceRefPayload>();
  if (contentIds.length > 0) {
    const rows = sql(
      `SELECT id, payload_json
       FROM resume_source_refs
       WHERE id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(contentIds)) as {
      id: number;
      payload_json: string;
    }[];
    for (const row of rows) {
      contentById.set(row.id, JSON.parse(row.payload_json) as SourceRefPayload);
    }
  }

  const resolvedPool: Array<CompactableSourceRef | null> = rawPool.map(
    ([refId, contentId]) => {
      const content = contentById.get(contentId);
      if (!content) return null;
      const hydrated: CompactableSourceRef = {
        id: refId,
        sourceKind: content.sourceKind,
      };
      if (Object.hasOwn(content, "sourceId")) {
        hydrated.sourceId = content.sourceId;
      }
      if (Object.hasOwn(content, "snippet")) {
        hydrated.snippet = content.snippet;
      }
      return hydrated;
    },
  );

  const hydrateIndices = (
    indices: readonly number[],
  ): CompactableSourceRef[] => {
    const refs: CompactableSourceRef[] = [];
    for (const poolIdx of indices) {
      const entry = resolvedPool[poolIdx];
      if (!entry) {
        throw new Error(
          `Missing resume_source_refs entry for pool index ${poolIdx}.`,
        );
      }
      refs.push({ ...entry });
    }
    return refs;
  };

  const hydrateSourceRefs = (value: unknown): unknown => {
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
      const set = rawSets[value];
      if (!isValidIndexArray(set)) {
        throw new Error(`Missing _sourceRefSets entry for index ${value}.`);
      }
      return hydrateIndices(set);
    }
    if (Array.isArray(value)) {
      if (value.length === 0) return [];
      if (isValidIndexArray(value)) return hydrateIndices(value);
      return value;
    }
    return value;
  };

  const hydrateBullet = (bullet: unknown): unknown => {
    if (!isPlainRecord(bullet) || !("sourceRefs" in bullet)) return bullet;
    return {
      ...bullet,
      sourceRefs: hydrateSourceRefs(bullet.sourceRefs),
    };
  };

  const hydrateEntry = (entry: unknown): unknown => {
    if (!isPlainRecord(entry)) return entry;
    const next: Record<string, unknown> = { ...entry };
    if ("sourceRefs" in entry) {
      next.sourceRefs = hydrateSourceRefs(entry.sourceRefs);
    }
    if (Array.isArray(entry.bullets)) {
      next.bullets = entry.bullets.map(hydrateBullet);
    }
    return next;
  };

  const hydrateSection = (section: unknown): unknown => {
    if (!isPlainRecord(section)) return section;
    const next: Record<string, unknown> = { ...section };
    if ("sourceRefs" in section) {
      next.sourceRefs = hydrateSourceRefs(section.sourceRefs);
    }
    if (Array.isArray(section.bullets)) {
      next.bullets = section.bullets.map(hydrateBullet);
    }
    if (Array.isArray(section.entries)) {
      next.entries = section.entries.map(hydrateEntry);
    }
    return next;
  };

  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === POOL_FIELD || key === SETS_FIELD) continue;
    next[key] =
      key === "sections" && Array.isArray(value)
        ? value.map(hydrateSection)
        : value;
  }
  return next;
}

/** Parses and transparently rehydrates a stored `resumes.draft_json` string. */
export function parseStoredResumeDraft(
  sql: Statements,
  rawJson: string,
): ResumeDraft {
  const parsed: unknown = JSON.parse(rawJson);
  return ResumeDraftSchema.parse(hydrateStoredResumeDraftObject(sql, parsed));
}

/**
 * Losslessly compacts a resume draft object by deduplicating `sourceRefs`
 * content into `resume_source_refs` and storing per-draft `_sourceRefPool`
 * and `_sourceRefSets`. Leaves drafts with no `sourceRefs` untouched and is
 * idempotent on already-compacted drafts.
 */
export function compactDraftObjectForStorage(
  sql: Statements,
  rawDraft: unknown,
  contentCache?: Map<string, number>,
): { value: unknown; changed: boolean } {
  if (!isPlainRecord(rawDraft) || !Array.isArray(rawDraft.sections)) {
    return { value: rawDraft, changed: false };
  }
  const hasInline = draftHasInlineSourceRefs(rawDraft);
  if (!hasInline) {
    return { value: rawDraft, changed: false };
  }
  // If a hybrid draft has both a compact pool and inline refs, hydrate first so
  // everything is consolidated into a single clean pool + set table.
  const sourceDraft = draftHasCompactPool(rawDraft)
    ? (hydrateStoredResumeDraftObject(sql, rawDraft) as Record<string, unknown>)
    : rawDraft;

  const pool: PoolTuple[] = [];
  const poolIndex = new Map<string, number>();
  const sets: number[][] = [];
  const setIndex = new Map<string, number>();

  const compactSourceRefs = (value: unknown): unknown => {
    if (!Array.isArray(value) || value.length === 0) return value;
    if (!value.every(isCompactableSourceRef)) return value;

    const indices: number[] = [];
    for (const ref of value) {
      const contentId = resolveContentId(sql, ref, contentCache);
      const poolKey = JSON.stringify([ref.id, contentId]);
      let pidx = poolIndex.get(poolKey);
      if (pidx === undefined) {
        pidx = pool.length;
        poolIndex.set(poolKey, pidx);
        pool.push([ref.id, contentId]);
      }
      indices.push(pidx);
    }

    const setKey = indices.join(",");
    let sidx = setIndex.get(setKey);
    if (sidx === undefined) {
      sidx = sets.length;
      setIndex.set(setKey, sidx);
      sets.push(indices);
    }
    return sidx;
  };

  const compactBullet = (bullet: unknown): unknown => {
    if (!isPlainRecord(bullet) || !("sourceRefs" in bullet)) return bullet;
    return {
      ...bullet,
      sourceRefs: compactSourceRefs(bullet.sourceRefs),
    };
  };

  const compactEntry = (entry: unknown): unknown => {
    if (!isPlainRecord(entry)) return entry;
    const next: Record<string, unknown> = { ...entry };
    if ("sourceRefs" in entry) {
      next.sourceRefs = compactSourceRefs(entry.sourceRefs);
    }
    if (Array.isArray(entry.bullets)) {
      next.bullets = entry.bullets.map(compactBullet);
    }
    return next;
  };

  const compactSection = (section: unknown): unknown => {
    if (!isPlainRecord(section)) return section;
    const next: Record<string, unknown> = { ...section };
    if ("sourceRefs" in section) {
      next.sourceRefs = compactSourceRefs(section.sourceRefs);
    }
    if (Array.isArray(section.bullets)) {
      next.bullets = section.bullets.map(compactBullet);
    }
    if (Array.isArray(section.entries)) {
      next.entries = section.entries.map(compactEntry);
    }
    return next;
  };

  const sections = (sourceDraft.sections as unknown[]).map(compactSection);
  if (pool.length === 0) {
    return { value: rawDraft, changed: false };
  }

  return {
    value: {
      ...sourceDraft,
      sections,
      [POOL_FIELD]: pool,
      [SETS_FIELD]: sets,
    },
    changed: true,
  };
}

function tryParseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

/** Serializes a `ResumeDraft` (or raw draft JSON string) with deduplicated `sourceRefs`. */
export function compactStoredResumeDraftJson(
  sql: Statements,
  draft: ResumeDraft | string,
  contentCache?: Map<string, number>,
): string {
  if (typeof draft === "string") {
    const parsed = tryParseJson(draft);
    if (!parsed.ok) return draft;
    const { value, changed } = compactDraftObjectForStorage(
      sql,
      parsed.value,
      contentCache,
    );
    return changed ? JSON.stringify(value) : draft;
  }
  const { value } = compactDraftObjectForStorage(sql, draft, contentCache);
  return JSON.stringify(value);
}

/** Compacts embedded `draft` inside a serialized `resumes.previous_json` payload. */
export function compactStoredPreviousJson(
  sql: Statements,
  previousJson: string | null,
  contentCache?: Map<string, number>,
): string | null {
  if (!previousJson) return previousJson;
  const parsed = tryParseJson(previousJson);
  if (!parsed.ok) return previousJson;
  if (
    !isPlainRecord(parsed.value) ||
    !("draft" in parsed.value) ||
    !parsed.value.draft
  ) {
    return previousJson;
  }
  const { value, changed } = compactDraftObjectForStorage(
    sql,
    parsed.value.draft,
    contentCache,
  );
  if (!changed) return previousJson;
  return JSON.stringify({ ...parsed.value, draft: value });
}

/** Compacts embedded `draft_json` and `previous_json` inside `resume_changes.before_json`. */
export function compactStoredResumeChangeBeforeJson(
  sql: Statements,
  beforeJson: string,
  contentCache?: Map<string, number>,
): string {
  const parsed = tryParseJson(beforeJson);
  if (!parsed.ok || !isPlainRecord(parsed.value)) return beforeJson;
  let changed = false;
  const next: Record<string, unknown> = { ...parsed.value };
  if (typeof parsed.value.draft_json === "string" && parsed.value.draft_json) {
    const compactedDraft = compactStoredResumeDraftJson(
      sql,
      parsed.value.draft_json,
      contentCache,
    );
    if (compactedDraft !== parsed.value.draft_json) {
      next.draft_json = compactedDraft;
      changed = true;
    }
  }
  if (
    typeof parsed.value.previous_json === "string" &&
    parsed.value.previous_json
  ) {
    const compactedPrev = compactStoredPreviousJson(
      sql,
      parsed.value.previous_json,
      contentCache,
    );
    if (compactedPrev !== parsed.value.previous_json) {
      next.previous_json = compactedPrev;
      changed = true;
    }
  }
  return changed ? JSON.stringify(next) : beforeJson;
}

/** Rehydrates embedded `draft` inside a stored `resumes.previous_json` string. */
export function hydrateStoredPreviousJson(
  sql: Statements,
  previousJson: string,
): Record<string, unknown> {
  const parsed = JSON.parse(previousJson) as Record<string, unknown>;
  if ("draft" in parsed && parsed.draft) {
    return {
      ...parsed,
      draft: hydrateStoredResumeDraftObject(sql, parsed.draft),
    };
  }
  return parsed;
}

/** Rehydrates embedded `draft_json` and `previous_json` inside `resume_changes.before_json`. */
export function hydrateStoredResumeChangeBeforeJson(
  sql: Statements,
  beforeJson: string,
): Record<string, unknown> {
  const parsed = JSON.parse(beforeJson) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...parsed };
  if (typeof parsed.draft_json === "string" && parsed.draft_json) {
    next.draft_json = JSON.stringify(
      hydrateStoredResumeDraftObject(sql, JSON.parse(parsed.draft_json)),
    );
  }
  if (typeof parsed.previous_json === "string" && parsed.previous_json) {
    next.previous_json = JSON.stringify(
      hydrateStoredPreviousJson(sql, parsed.previous_json),
    );
  }
  return next;
}

function readFreelistBytes(db: DatabaseSync): number {
  const { freelist_count: freelistCount } = db
    .prepare("PRAGMA freelist_count")
    .get() as { freelist_count: number };
  const { page_size: pageSize } = db.prepare("PRAGMA page_size").get() as {
    page_size: number;
  };
  return freelistCount * pageSize;
}

/**
 * Idempotent migration that deduplicates legacy inline `sourceRefs` across
 * `resumes.draft_json`, `resumes.previous_json`, and `resume_changes.before_json`.
 * Records migration and pending-reclaim state in `resume_source_refs_meta` so
 * steady-state opens (`skipIfMigrated: true`) perform zero table scans while
 * still retrying interrupted or busy space reclaim.
 */
export function migrateResumeSourceRefs(
  db: DatabaseSync,
  options: MigrateResumeSourceRefsOptions = {},
): ResumeSourceRefsMigrationReport {
  const meta = db
    .prepare(
      "SELECT migrated, reclaim_pending FROM resume_source_refs_meta WHERE id = 1",
    )
    .get() as { migrated: number; reclaim_pending: number } | undefined;

  if (options.skipIfMigrated && meta?.migrated === 1) {
    return {
      migratedResumes: 0,
      migratedPrevious: 0,
      migratedChanges: 0,
      bytesSaved: 0,
      reclaimPending: meta.reclaim_pending === 1,
    };
  }

  const report: ResumeSourceRefsMigrationReport = {
    migratedResumes: 0,
    migratedPrevious: 0,
    migratedChanges: 0,
    bytesSaved: 0,
    reclaimPending: meta?.reclaim_pending === 1,
  };

  const draftRows = db
    .prepare(
      `SELECT job_id, draft_json
       FROM resumes
       WHERE draft_json IS NOT NULL
         AND instr(draft_json, '"sourceKind"') > 0`,
    )
    .all() as { job_id: number; draft_json: string }[];

  const previousRows = db
    .prepare(
      `SELECT job_id, previous_json
       FROM resumes
       WHERE previous_json IS NOT NULL
         AND instr(previous_json, '"sourceKind"') > 0`,
    )
    .all() as { job_id: number; previous_json: string }[];

  const changeRows = db
    .prepare(
      `SELECT id, before_json
       FROM resume_changes
       WHERE before_json IS NOT NULL
         AND instr(before_json, 'sourceKind') > 0`,
    )
    .all() as { id: string; before_json: string }[];

  if (
    draftRows.length > 0 ||
    previousRows.length > 0 ||
    changeRows.length > 0
  ) {
    const sql = createStatements(db);
    const contentCache = new Map<string, number>();
    const existingRefs = sql(
      "SELECT id, hash FROM resume_source_refs",
    ).all() as { id: number; hash: string }[];
    for (const row of existingRefs) contentCache.set(row.hash, row.id);

    const updateDraft = sql(
      "UPDATE resumes SET draft_json = ? WHERE job_id = ?",
    );
    for (const row of draftRows) {
      const compacted = compactStoredResumeDraftJson(
        sql,
        row.draft_json,
        contentCache,
      );
      if (compacted !== row.draft_json) {
        updateDraft.run(compacted, row.job_id);
        report.migratedResumes++;
        report.bytesSaved += Math.max(
          0,
          Buffer.byteLength(row.draft_json, "utf8") -
            Buffer.byteLength(compacted, "utf8"),
        );
      }
    }

    const updatePrevious = sql(
      "UPDATE resumes SET previous_json = ? WHERE job_id = ?",
    );
    for (const row of previousRows) {
      const compacted = compactStoredPreviousJson(
        sql,
        row.previous_json,
        contentCache,
      );
      if (compacted && compacted !== row.previous_json) {
        updatePrevious.run(compacted, row.job_id);
        report.migratedPrevious++;
        report.bytesSaved += Math.max(
          0,
          Buffer.byteLength(row.previous_json, "utf8") -
            Buffer.byteLength(compacted, "utf8"),
        );
      }
    }

    const updateChange = sql(
      "UPDATE resume_changes SET before_json = ? WHERE id = ?",
    );
    for (const row of changeRows) {
      const compacted = compactStoredResumeChangeBeforeJson(
        sql,
        row.before_json,
        contentCache,
      );
      if (compacted !== row.before_json) {
        updateChange.run(compacted, row.id);
        report.migratedChanges++;
        report.bytesSaved += Math.max(
          0,
          Buffer.byteLength(row.before_json, "utf8") -
            Buffer.byteLength(compacted, "utf8"),
        );
      }
    }
  }

  const migratedAny =
    report.migratedResumes + report.migratedPrevious + report.migratedChanges >
    0;
  if (
    migratedAny &&
    (report.bytesSaved >= VACUUM_MIN_BYTES_SAVED ||
      readFreelistBytes(db) >= VACUUM_MIN_FREELIST_BYTES)
  ) {
    report.reclaimPending = true;
  }

  db.prepare(
    `INSERT INTO resume_source_refs_meta (id, migrated, reclaim_pending)
     VALUES (1, 1, ?)
     ON CONFLICT (id) DO UPDATE SET
       migrated = 1,
       reclaim_pending = excluded.reclaim_pending`,
  ).run(report.reclaimPending ? 1 : 0);

  return report;
}

/**
 * Reclaims freed SQLite pages after a substantial `sourceRefs` migration.
 * Checks `PRAGMA wal_checkpoint(TRUNCATE)` for busy readers and keeps
 * `reclaim_pending = 1` until both `VACUUM` and WAL truncation succeed so
 * interrupted or contended reclaims retry on the next store open.
 */
export function reclaimMigratedResumeSpace(
  db: DatabaseSync,
  report: ResumeSourceRefsMigrationReport,
): boolean {
  if (!report.reclaimPending || db.isTransaction) return false;

  try {
    db.exec("VACUUM");
    const checkpoint = db
      .prepare("PRAGMA wal_checkpoint(TRUNCATE)")
      .get() as
      | { busy?: number; log?: number; checkpointed?: number }
      | undefined;
    if (checkpoint && checkpoint.busy !== 0) {
      return false;
    }
    db.prepare(
      "UPDATE resume_source_refs_meta SET reclaim_pending = 0 WHERE id = 1",
    ).run();
    return true;
  } catch {
    // Migrated rows are already durably committed; keep reclaim_pending = 1 to retry on next open.
    return false;
  }
}
