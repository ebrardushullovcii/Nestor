import { createHash } from "node:crypto";
import { ResumeDraftSchema, type ResumeDraft } from "@nestor/contracts";
import type { Statements } from "../shared/statements";

const POOL_FIELD = "_sourceRefPool";

const SETS_FIELD = "_sourceRefSets";

const VALID_SOURCE_REF_KEYS = new Set([
  "id",
  "sourceKind",
  "sourceId",
  "snippet",
]);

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

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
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

function hasInlineSourceRefsInBullets(node: Record<string, unknown>): boolean {
  if (!Array.isArray(node.bullets)) return false;
  for (const bullet of node.bullets) {
    if (hasInlineSourceRefsInNode(bullet)) return true;
  }
  return false;
}

function draftHasInlineSourceRefs(draft: unknown): boolean {
  if (!isPlainRecord(draft) || !Array.isArray(draft.sections)) return false;
  for (const section of draft.sections) {
    if (hasInlineSourceRefsInNode(section)) return true;
    if (!isPlainRecord(section)) continue;
    if (hasInlineSourceRefsInBullets(section)) return true;
    if (!Array.isArray(section.entries)) continue;
    for (const entry of section.entries) {
      if (hasInlineSourceRefsInNode(entry)) return true;
      if (isPlainRecord(entry) && hasInlineSourceRefsInBullets(entry))
        return true;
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
