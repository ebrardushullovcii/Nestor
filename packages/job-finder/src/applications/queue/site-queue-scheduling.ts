import {
  applicationSiteKey,
  type ApplicationFormObservation,
} from "@nestor/browser-runtime";
import {
  applicationPageUrl,
  type ApplicationRow,
  type JobDetail,
} from "@nestor/contracts";
import type {
  ApplicationStore,
  ClaimableApplication,
} from "@nestor/db/applications";
import { applicationPostingKeys } from "../application-identity";
import { abortable } from "../../job-search/discovery/search-concurrency";

/** A redirect or auxiliary tab can reveal a shared form only at press time. */
export function createFormSendReservations() {
  const sendingTo = new Map<string, Promise<void>>();
  return async (form: ApplicationFormObservation, signal?: AbortSignal) => {
    const targets = [form.page, form.controls[0]?.action].flatMap((url) =>
      url?.origin && url.safePath ? [url.origin + url.safePath] : [],
    );
    // Claim both addresses together. Never hold one while waiting on the other.
    for (;;) {
      signal?.throwIfAborted();
      const busy = targets.map((url) => sendingTo.get(url)).find(Boolean);
      if (!busy) break;
      await (signal ? abortable(busy, signal) : busy);
    }
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    for (const url of targets) sendingTo.set(url, done);
    return () => {
      for (const url of targets) sendingTo.delete(url);
      finish();
    };
  };
}

interface ExpectedApplicationSiteTarget {
  siteKey: string;
  url: string | null;
}

/**
 * Resolves the scheduler site key and URL that an application will open or
 * resume, matching `applicationPreparationScheduler`'s site key boundary.
 */
export function expectedApplicationSiteTarget(
  row: Pick<ApplicationRow, "id" | "attempt">,
  job: Pick<JobDetail, "url" | "applyUrl"> | null,
  applications: Pick<ApplicationStore, "getWork" | "needsYou">,
): ExpectedApplicationSiteTarget {
  if (!job) return { siteKey: "unknown-site", url: null };
  const target = applicationPageUrl(job);
  const candidates: Array<string | null | undefined> = [];
  if (row.attempt > 0) {
    const previous = applications.getWork(row.id);
    if (
      previous &&
      !["failed", "unsupported", "submitted"].includes(previous.execution.state)
    ) {
      if (previous.accessRecheck) {
        const siteStep = applications.needsYou
          .accessForApplication(row.id)
          .find((task) => !task.blockedUrl);
        if (
          siteStep &&
          (siteStep.kind === "other" || siteStep.kind === "captcha")
        ) {
          candidates.push(
            siteStep.pageUrl,
            previous.execution.replay.lastUrl,
            previous.execution.blocker?.url,
            previous.reviewCard?.pageUrl,
          );
        }
      } else {
        candidates.push(
          previous.reviewCard?.pageUrl,
          previous.execution.replay.lastUrl,
        );
      }
    }
  }
  candidates.push(target);
  for (const candidate of candidates) {
    if (!candidate) continue;
    const siteKey = applicationSiteKey(candidate);
    if (siteKey) return { siteKey, url: candidate };
  }
  return { siteKey: "unknown-site", url: target || null };
}

/**
 * Defers queued or recheck-due applications whose site is already occupied by
 * an active run or paused by a server Retry-After cooldown. Leaving them
 * queued keeps their status truthful ("Waiting to apply") and lets idle worker
 * slots claim applications on other sites without head-of-line blocking.
 */
export function resolveSiteQueueExclusions(input: {
  applications: Pick<ApplicationStore, "getWork" | "needsYou">;
  candidates: Iterable<ClaimableApplication>;
  occupiedSiteKeys: ReadonlySet<string>;
  activePostingKeys: ReadonlySet<string>;
  sitePausedUntil?: ((url: string) => number | null) | undefined;
  now?: number | undefined;
}): {
  deferred: Set<number>;
  nextWakeAt: number | null;
} {
  const {
    applications,
    candidates,
    occupiedSiteKeys,
    activePostingKeys,
    sitePausedUntil,
  } = input;
  const deferred = new Set<number>();
  let nextWakeAt: number | null = null;
  if (!occupiedSiteKeys.size && !activePostingKeys.size && !sitePausedUntil) {
    return { deferred, nextWakeAt };
  }
  const now = input.now ?? Date.now();
  for (const row of candidates) {
    // A redirect releases the old site, but the posting stays active through
    // receipt settlement. Its next run reads that history before deciding.
    if (
      activePostingKeys.size &&
      applicationPostingKeys(row).some((key) => activePostingKeys.has(key))
    ) {
      deferred.add(row.id);
      continue;
    }
    const { siteKey, url } = expectedApplicationSiteTarget(
      row,
      row,
      applications,
    );
    if (occupiedSiteKeys.has(siteKey)) {
      deferred.add(row.id);
      continue;
    }
    if (url && sitePausedUntil) {
      const until = sitePausedUntil(url);
      if (until !== null && until > now) {
        deferred.add(row.id);
        nextWakeAt = nextWakeAt === null ? until : Math.min(nextWakeAt, until);
        continue;
      }
    }
    // claimNext reads the same sequence. Later rows cannot affect this claim.
    break;
  }
  return { deferred, nextWakeAt };
}

export function mergeDeferredApplicationIds(
  first: ReadonlySet<number>,
  second: ReadonlySet<number>,
): Set<number> {
  if (first.size === 0) return new Set(second);
  if (second.size === 0) return new Set(first);
  const merged = new Set<number>(first);
  for (const id of second) merged.add(id);
  return merged;
}
