import type { ResumeDraftSourceRef } from "@nestor/contracts";

/**
 * Namespaced `sourceRefs` stored inside `resumes.draft_json` so per-edit change
 * reasons, base-profile snapshots, and user rewrite notes persist cleanly across
 * restarts and IPC without altering DB schemas or contracts. Every ref uses
 * `sourceKind: "job"` so it is never mistaken for candidate evidence.
 */
export const TAILOR_REASON_PREFIX = "tailor_reason:";
export const TAILOR_BASE_PREFIX = "tailor_base:";
export const TAILOR_REWRITE_NOTE_SOURCE_ID = "tailor_rewrite_note";
export const TAILOR_APPLIED_NOTE_SOURCE_ID = "tailor_applied_note";

export function makeTailorRef(
  sourceId: string,
  snippet: string,
): ResumeDraftSourceRef {
  return {
    id: `meta:${sourceId}`,
    sourceKind: "job",
    sourceId,
    snippet: snippet.trim(),
  };
}

function isTailorMetadataRef(ref: ResumeDraftSourceRef): boolean {
  const id = ref.sourceId ?? "";
  return (
    id.startsWith(TAILOR_REASON_PREFIX) ||
    id.startsWith(TAILOR_BASE_PREFIX) ||
    id === TAILOR_REWRITE_NOTE_SOURCE_ID ||
    id === TAILOR_APPLIED_NOTE_SOURCE_ID
  );
}

export function stripTailorMetadataRefs(
  refs: readonly ResumeDraftSourceRef[],
): ResumeDraftSourceRef[] {
  return refs.filter((ref) => !isTailorMetadataRef(ref));
}

export function uniqueCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}
