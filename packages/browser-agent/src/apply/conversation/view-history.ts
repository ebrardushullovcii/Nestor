import type { ApplyObservationView } from "../../page/page-view";
import type { ApplyFormObservation } from "../../page/page-types";

/**
 * Deterministic checkpoint batch size (in wire UTF-16 chars, ~14.5K tokens)
 * for folding superseded Apply DOM snapshots and screenshots on prompt-cached
 * (`appendOnlyHistory: true`) routes.
 *
 * Folding only every ~56K chars (typically every 2-3 screens or 5-8 turns)
 * keeps the conversation strictly append-only on 80-90%+ of turns so provider
 * prompt caching stays high (85-95%+), while preventing superseded DOM
 * snapshots from accumulating linearly to 94K-118K+ tokens/turn. The opening
 * prefix (`system`, profile, history, saved answers, job/resume facts), every
 * action/fill/upload/challenge/send ledger line, all validation errors, and
 * the full current page epoch stay 100% intact.
 */
export const APPLY_SUPERSEDED_CONTENT_BATCH_CHARS = 56_000;

/**
 * When incremental delta updates on a single Apply screen (`pageKey` unchanged)
 * accumulate this many chars without a full refresh, emit a fresh full view to
 * start a new self-contained epoch so the entire earlier epoch can fold safely
 * at the next checkpoint without dangling delta references.
 */
const APPLY_DELTA_CHAIN_REFRESH_CHARS = 36_000;

interface RecordedApplyView {
  id: string;
  text: string;
  url: string | null;
  title: string | null;
  stepSummary: string | null;
  fieldCount: number;
  emptyFields: number;
  validationErrors: readonly string[];
  blockerSummary: string | null;
}

interface ApplyViewEpoch {
  id: number;
  base: RecordedApplyView;
  deltas: RecordedApplyView[];
  deltaChars: number;
}

function summarizeStep(page: ApplyFormObservation | null): string | null {
  if (!page?.step) return null;
  if (page.step.index !== null && page.step.total !== null) {
    return `Step ${page.step.index} of ${page.step.total}`;
  }
  return page.step.label ? `Step: ${page.step.label}` : null;
}

function collectValidationErrors(page: ApplyFormObservation | null): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const add = (entry: string) => {
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    errors.push(trimmed);
  };
  for (const entry of page?.validationErrors ?? []) add(entry);
  for (const control of page?.controls ?? []) {
    const message = control.validationMessage.trim();
    if (!control.invalid && !message) continue;
    const label = control.label.trim() || control.ref;
    add(message ? `${label}: ${message}` : `${label}: invalid`);
  }
  return errors;
}

function makeRecordedView(
  id: string,
  text: string,
  page: ApplyFormObservation | null,
  view: ApplyObservationView,
): RecordedApplyView {
  return {
    id,
    text,
    url: page?.url ?? null,
    title: page?.title ?? null,
    stepSummary: summarizeStep(page),
    fieldCount: view.fieldRefs.length,
    emptyFields: view.emptyFields,
    validationErrors: collectValidationErrors(page),
    blockerSummary: page?.blocker
      ? `${page.blocker.code}: ${page.blocker.summary}`
      : null,
  };
}

/**
 * Compact lossless-fact receipt for one superseded Apply DOM snapshot.
 * Preserves URL, title, step position, field/empty counts, validation errors,
 * and blocker summary; surrounding tool text (fill results, upload receipts,
 * challenge attempts, send ledger, action lineage) is never touched.
 */
export function formatSupersededApplyViewReceipt(
  view: Pick<
    RecordedApplyView,
    | "id"
    | "url"
    | "title"
    | "stepSummary"
    | "fieldCount"
    | "emptyFields"
    | "validationErrors"
    | "blockerSummary"
  >,
  replacedById: string,
): string {
  const details: string[] = [];
  if (view.title) details.push(`"${view.title}"`);
  if (view.stepSummary) details.push(view.stepSummary);
  details.push(
    `${view.fieldCount} ${view.fieldCount === 1 ? "field" : "fields"}, ${view.emptyFields} empty`,
  );
  if (view.validationErrors.length > 0) {
    details.push(`validationErrors=${JSON.stringify(view.validationErrors)}`);
  }
  if (view.blockerSummary) {
    details.push(`blocker=${JSON.stringify(view.blockerSummary)}`);
  }
  return `[Page view ${view.id}: ${view.url ?? "no address"} (${details.join(", ")}), since replaced by ${replacedById}.]`;
}

interface ApplyViewCompactionOptions {
  /** Override delta-chain full-refresh threshold (defaults to APPLY_DELTA_CHAIN_REFRESH_CHARS). */
  deltaChainRefreshChars?: number;
}

/** Which page views the model was sent, so older ones can be folded away. */
export class ApplyViewHistory {
  readonly deltaChainRefreshChars: number;
  readonly pendingEpochs: ApplyViewEpoch[] = [];
  currentEpoch: ApplyViewEpoch | null = null;
  epochSequence = 0;
  viewSequence = 0;

  constructor(readonly options: ApplyViewCompactionOptions = {}) {
    this.deltaChainRefreshChars =
      this.options.deltaChainRefreshChars ?? APPLY_DELTA_CHAIN_REFRESH_CHARS;
  }
}

/** Records a full self-contained view, starting a new live epoch. */
export function recordFullView(
  views: ApplyViewHistory,
  text: string,
  page: ApplyFormObservation | null,
  view: ApplyObservationView,
): string {
  const recorded = makeRecordedView(
    `apply_view_${++views.viewSequence}`,
    text,
    page,
    view,
  );
  const epoch: ApplyViewEpoch = {
    id: ++views.epochSequence,
    base: recorded,
    deltas: [],
    deltaChars: 0,
  };
  views.pendingEpochs.push(epoch);
  views.currentEpoch = epoch;
  return text;
}

/** Records an incremental delta belonging to the current live epoch. */
export function recordDeltaView(
  views: ApplyViewHistory,
  text: string,
  page: ApplyFormObservation | null,
  view: ApplyObservationView,
): string {
  if (!views.currentEpoch) {
    return recordFullView(views, text, page, view);
  }
  const recorded = makeRecordedView(
    `apply_view_${++views.viewSequence}`,
    text,
    page,
    view,
  );
  views.currentEpoch.deltas.push(recorded);
  views.currentEpoch.deltaChars += text.length;
  return text;
}

/**
 * True when the current screen's incremental delta chain has grown large
 * enough that emitting a fresh full view lets the prior epoch fold cleanly.
 */
export function shouldRefreshDeltaChain(views: ApplyViewHistory): boolean {
  return (
    views.currentEpoch !== null &&
    views.currentEpoch.deltaChars >= views.deltaChainRefreshChars
  );
}

/**
 * Tracks Apply page-view epochs (each starting at a self-contained full view
 * followed by zero or more incremental deltas on that screen) so superseded
 * earlier epochs and screenshots can be folded cleanly at deterministic
 * checkpoints without breaking delta references or provider prompt caching.
 */
export function createApplyViewCompactionTracker(
  options: ApplyViewCompactionOptions = {},
): ApplyViewHistory {
  return new ApplyViewHistory(options);
}
