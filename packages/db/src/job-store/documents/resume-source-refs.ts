import type { ResumeDraft } from "@nestor/contracts";

import type { Statements } from "../shared/statements";
import {
  isPlainRecord,
  hydrateStoredResumeDraftObject,
  compactDraftObjectForStorage,
} from "./draft-source-refs";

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

function tryParseJson(
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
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
