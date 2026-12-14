import { useSyncExternalStore } from "react";
import { needsYouWorkload, type NeedsYouCounts } from "@nestor/contracts";
import { onApplicationChanges } from "./application-changes";
import { useAiAccountNeeds } from "./use-ai-account-needs";

export function countOpenNeedsYouTasks(counts: NeedsYouCounts): number {
  return (
    counts.question +
    counts.sign_in +
    counts.captcha +
    counts.mfa +
    counts.other
  );
}

/**
 * What the badge and the Workbench count: one per card (a question one
 * answer covers counts once), plus ready forms and uncertain sends, which
 * have application rows, not question rows.
 */
export function countNeedsYouActions(counts: NeedsYouCounts): number {
  return needsYouWorkload(counts).total;
}

// The sidebar and All items share a single read and subscription per window.
const listeners = new Set<() => void>();
let counts: NeedsYouCounts | null = null;
let latestRead = 0;
let dirty = false;
let stop: (() => void) | undefined;

// A task page includes store-wide counts, even when filtered. Publish those
// alongside its rows unless a newer change or refresh superseded the request.
export function beginNeedsYouPage() {
  const read = latestRead;
  return (next: NeedsYouCounts) => {
    if (read !== latestRead || !listeners.size) return;
    latestRead++;
    dirty = false;
    counts = next;
    for (const listener of listeners) listener();
  };
}

export async function refreshNeedsYouCounts() {
  if (!listeners.size) return;
  latestRead++;
  const publish = beginNeedsYouPage();
  try {
    publish(await window.nestor.needsYou.run("needs_you_counts", {}));
  } catch {
    /* Keep the last known counts. A later change or Try again retries. */
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    stop = onApplicationChanges(
      () => {
        if (dirty) void refreshNeedsYouCounts();
      },
      () => {
        latestRead++;
        dirty = true;
      },
      // A finished site setup can add or clear a Job sites step.
      ["tracker", "sites"],
    );
    void refreshNeedsYouCounts();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    stop?.();
    stop = undefined;
    latestRead++;
    counts = null;
    dirty = false;
  };
}

export function useNeedsYouCounts() {
  return useSyncExternalStore(subscribe, () => counts);
}

const NO_SITE_STEPS: NonNullable<NeedsYouCounts["siteProfileSteps"]> = [];

/**
 * Steps finished job site setups left for the person, apart from
 * application and search items: each counts once and holds up no application.
 */
export function useSiteProfileSteps(): NonNullable<
  NeedsYouCounts["siteProfileSteps"]
> {
  return useSyncExternalStore(
    subscribe,
    () => counts?.siteProfileSteps ?? NO_SITE_STEPS,
  );
}

/** Applications the open cards hold up, or null until read. */
export function useNeedsYouBlocked(): number | null {
  return useSyncExternalStore(subscribe, () => counts?.blocked ?? null);
}

export function useNeedsYouCount(): number {
  const accountSteps = useAiAccountNeeds().length;
  // A refresh with the same total should not re-render the whole shell.
  const actions = useSyncExternalStore(subscribe, () =>
    counts ? countNeedsYouActions(counts) : 0,
  );
  const siteSteps = useSyncExternalStore(
    subscribe,
    () => counts?.siteProfileSteps?.length ?? 0,
  );
  return actions + accountSteps + siteSteps;
}
