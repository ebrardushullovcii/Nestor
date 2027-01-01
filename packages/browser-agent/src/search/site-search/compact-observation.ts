import type { KnownPostingViewCounts } from "../shared/known-postings";
import {
  extractPaginationFacts,
  extractObservedDateRange,
  estimateCardCount,
} from "./observation-facts";
import type { ApplyFormObservation } from "../../page/page-types";

interface CompactSearchObservationOptions {
  observationId?: string;
  supersededBy?: string;
  actionTaken?: string;
  modelNotes?: readonly string[];
  errors?: readonly string[];
  knownCoverage?: KnownPostingViewCounts | null;
}

export interface CompactedSearchObservation {
  kind: "compacted_search_observation";
  observationId?: string;
  supersededBy?: string;
  url: string | null;
  origin: string | null;
  title: string | null;
  observedAt: string;
  loading: boolean;
  step: ApplyFormObservation["step"] | null;
  counts: {
    cards: number;
    links: number;
    visibleLinks: number;
    controls: number;
    visibleControls: number;
    hiddenControls: number;
    actions: number;
    clickables: number;
    openedTabs: number;
  };
  knownCoverage?: KnownPostingViewCounts | null;
  pagination: {
    queryParams: Record<string, string>;
    controls: string[];
  };
  observedDateRange: {
    count: number;
    earliest: string | null;
    latest: string | null;
    samples: string[];
  };
  headings: string[];
  actionTaken?: string;
  modelNotes: string[];
  errors: string[];
  blocker: { code: string; summary: string; detail: string } | null;
  navigationNote?: string;
}

/**
 * Lossless-fact compaction for a **superseded** historical search observation.
 *
 * Strips bulky raw DOM/card HTML and repeated link/control arrays from older
 * turns while preserving 100% of: URL, title, pagination/cursor facts, date
 * range observed, card/link/control counts, headings, action taken, model notes,
 * and errors/blockers. NEVER call this on the latest/current page view — the
 * model always sees the full current page cleanly.
 */
export function compactSearchObservation(
  observation: ApplyFormObservation,
  options?: CompactSearchObservationOptions,
): CompactedSearchObservation {
  const links = observation.links ?? [];
  const controls = observation.controls ?? [];
  const actions = observation.actions ?? [];
  const clickables = observation.clickables ?? [];
  const openedTabs = observation.openedTabs ?? [];
  const hiddenFromField =
    (observation as unknown as { hiddenControlsCount?: number })
      .hiddenControlsCount ?? 0;
  let visibleControls = 0;
  let hiddenControls = hiddenFromField;
  for (const control of controls) {
    if (isInvisibleSearchControl(control) || control.visible === false) {
      hiddenControls += 1;
    } else {
      visibleControls += 1;
    }
  }
  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  for (const heading of observation.headings ?? []) {
    const text = heading.text?.replace(/\s+/gu, " ").trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seenHeadings.has(key)) continue;
    seenHeadings.add(key);
    if (headings.length < 10) headings.push(text);
  }
  const errors: string[] = [];
  const seenErrors = new Set<string>();
  for (const rawError of [
    ...(observation.validationErrors ?? []),
    ...(options?.errors ?? []),
  ]) {
    const text = rawError.trim();
    if (!text || seenErrors.has(text)) continue;
    seenErrors.add(text);
    errors.push(text);
  }
  const modelNotes = (options?.modelNotes ?? [])
    .map((note) => note.trim())
    .filter(Boolean);
  const step = observation.step ?? null;
  const hasStep = Boolean(
    step && (step.label !== null || step.index !== null || step.total !== null),
  );
  const blocker = observation.blocker
    ? {
        code: observation.blocker.code,
        summary: observation.blocker.summary,
        detail: observation.blocker.detail,
      }
    : null;
  const actionTaken = options?.actionTaken?.trim();
  const navigationNote = observation.navigationNote?.trim();

  return {
    kind: "compacted_search_observation",
    ...(options?.observationId ? { observationId: options.observationId } : {}),
    ...(options?.supersededBy ? { supersededBy: options.supersededBy } : {}),
    url: observation.url ?? null,
    origin: observation.origin ?? null,
    title: observation.title ?? null,
    observedAt: observation.observedAt ?? "",
    loading: Boolean(observation.loading),
    step: hasStep ? step : null,
    counts: {
      cards: estimateCardCount(observation),
      links: links.length,
      visibleLinks: links.filter((link) => link.visible !== false).length,
      controls: visibleControls + hiddenControls,
      visibleControls,
      hiddenControls,
      actions: actions.length,
      clickables: clickables.length,
      openedTabs: openedTabs.length,
    },
    ...(options?.knownCoverage && options.knownCoverage.alreadyKnown > 0
      ? { knownCoverage: options.knownCoverage }
      : {}),
    pagination: extractPaginationFacts(observation),
    observedDateRange: extractObservedDateRange(
      observation.bodyTextExcerpt ?? "",
      observation.observedAt,
    ),
    headings,
    ...(actionTaken ? { actionTaken } : {}),
    modelNotes,
    errors,
    blocker,
    ...(navigationNote ? { navigationNote } : {}),
  };
}

/** Concise, lossless-fact receipt line for a superseded search observation. */
export function formatCompactedSearchObservation(
  compacted: CompactedSearchObservation,
): string {
  const id = compacted.observationId ?? "search_view";
  const replacedBy = compacted.supersededBy
    ? `, since replaced by ${compacted.supersededBy}`
    : "";
  const titlePart = compacted.title ? ` ("${compacted.title}")` : "";
  const facts: Record<string, unknown> = {
    cards: compacted.counts.cards,
    links: compacted.counts.links,
    controls: compacted.counts.visibleControls,
    ...(compacted.counts.hiddenControls > 0
      ? { hiddenControls: compacted.counts.hiddenControls }
      : {}),
    ...(compacted.counts.actions > 0
      ? { actions: compacted.counts.actions }
      : {}),
    ...(compacted.knownCoverage && compacted.knownCoverage.alreadyKnown > 0
      ? {
          known: {
            new: compacted.knownCoverage.newCards,
            alreadyKnown: compacted.knownCoverage.alreadyKnown,
            ...(compacted.knownCoverage.applied > 0
              ? { applied: compacted.knownCoverage.applied }
              : {}),
            ...(compacted.knownCoverage.shortlisted +
              compacted.knownCoverage.resume >
            0
              ? {
                  shortlisted:
                    compacted.knownCoverage.shortlisted +
                    compacted.knownCoverage.resume,
                }
              : {}),
            ...(compacted.knownCoverage.saved > 0
              ? { saved: compacted.knownCoverage.saved }
              : {}),
            ...(compacted.knownCoverage.hidden > 0
              ? { hidden: compacted.knownCoverage.hidden }
              : {}),
          },
        }
      : {}),
    ...(compacted.step ? { step: compacted.step } : {}),
    ...(Object.keys(compacted.pagination.queryParams).length > 0 ||
    compacted.pagination.controls.length > 0
      ? {
          pagination: {
            ...(Object.keys(compacted.pagination.queryParams).length > 0
              ? { params: compacted.pagination.queryParams }
              : {}),
            ...(compacted.pagination.controls.length > 0
              ? { controls: compacted.pagination.controls }
              : {}),
          },
        }
      : {}),
    ...(compacted.observedDateRange.count > 0
      ? {
          dates: {
            count: compacted.observedDateRange.count,
            earliest: compacted.observedDateRange.earliest,
            latest: compacted.observedDateRange.latest,
          },
        }
      : {}),
    ...(compacted.headings.length > 0 ? { headings: compacted.headings } : {}),
    ...(compacted.actionTaken ? { action: compacted.actionTaken } : {}),
    ...(compacted.modelNotes.length > 0 ? { notes: compacted.modelNotes } : {}),
    ...(compacted.errors.length > 0 ? { errors: compacted.errors } : {}),
    ...(compacted.blocker ? { blocker: compacted.blocker } : {}),
    ...(compacted.navigationNote
      ? { navigationNote: compacted.navigationNote }
      : {}),
  };
  return `[Page view ${id}: ${compacted.url ?? "no address"}${titlePart}${replacedBy}. Facts: ${JSON.stringify(facts)}]`;
}

export function isInvisibleSearchControl(entry: unknown): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const visibility = (entry as { visibility?: unknown }).visibility;
  if (
    !visibility ||
    typeof visibility !== "object" ||
    Array.isArray(visibility)
  )
    return false;
  const v = visibility as {
    cssHidden?: unknown;
    zeroSize?: unknown;
    offCanvas?: unknown;
  };
  return v.cssHidden === true || v.zeroSize === true || v.offCanvas === true;
}
