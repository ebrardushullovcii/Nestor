export * from "./concurrency-limiter";
export * from "./self-limit";
export * from "./work-eligibility";
export { fnv1a64 } from "./fnv1a64";
export { yieldToEventLoop } from "./event-loop-turn";
export { copyView } from "./copy-view";
export {
  rememberRowChanges,
  readRowChanges,
  transferRowChanges,
  type RowChange,
} from "./row-changes";

export type Result<TValue, TError> =
  | { ok: true; value: TValue }
  | { ok: false; error: TError };

export function ok<TValue>(value: TValue): Result<TValue, never> {
  return { ok: true, value };
}

export function fail<TError>(error: TError): Result<never, TError> {
  return { ok: false, error };
}

export function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export { createConnectionIdleTimeout } from "./connection-idle";

export const DOCUMENT_PROSE_GUIDANCE =
  "Write prose in complete, natural sentences. Give each clause the subject it needs and cut needless repetition. Use separate clauses or sentences for distinct results, giving each its own verb. Keep each number, time span, and qualifier with the fact it describes. For example, 'The team catalogued 300 items and reduced lookup time to 30 seconds.' Turn standalone feature lists into sentences that say what the product does.";

export const RESUME_ROLE_TRANSLATION_GUIDANCE =
  "Translate each past job title into a natural title a recruiter would use for the person in that role. Preserve the role's function, scope and seniority. A chief officer holds an executive appointment. Retain that rank and every area of responsibility in a combined title. If a translation loses the rank, keep the official title alongside it. In Spanish, for example, 'Especialista en calidad' names the person holding the role and 'Control de calidad' names the activity. Use an idiomatic gender-neutral title when the person's gender is unknown.";
