import {
  AiBehaviorPreferenceSchema,
  applicationPageUrl,
  normalizeEmployerKey,
  type SiteQuotaCooldown,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";

export function formatEmployerPacingPauseReason(
  company: string,
  limit: number,
): string {
  return `Paused by your per-employer pacing limit (${limit} ${limit === 1 ? "application" : "applications"} to ${company} in 7 days). Change this in Settings > Applying.`;
}

export function formatSiteQuotaPauseReason(
  cooldown: SiteQuotaCooldown,
): string {
  const host = URL.parse(cooldown.origin)?.host ?? cooldown.origin;
  const reset = cooldown.resetHint ? ` (${cooldown.resetHint})` : "";
  return `Paused by site application quota on ${host}: "${cooldown.quote}"${reset}.`;
}

export async function resolvePacingAndCooldownExclusions(input: {
  applications: ApplicationStore;
  jobs: JobStore;
  activeIds: Iterable<number>;
  readEmployerLimit: () => Promise<number | null>;
}): Promise<Set<number>> {
  const { applications, jobs, activeIds, readEmployerLimit } = input;
  const deferred = new Set<number>();
  const queued = applications.listWorkInState("queued");
  const needsYou = applications.listWorkInState("needs_you");
  if (queued.length === 0 && needsYou.length === 0) return deferred;

  const activeCooldowns = applications.listActiveSiteQuotaCooldowns();
  const cooldownByOrigin = new Map(
    activeCooldowns.map((entry) => [entry.origin, entry]),
  );

  let employerLimit: number | null = null;
  try {
    employerLimit = await readEmployerLimit();
  } catch {
    employerLimit = null;
  }

  const inFlightAutonomousByEmployer = new Map<string, number>();
  if (employerLimit !== null) {
    for (const activeId of activeIds) {
      const running = applications.getApplication(activeId);
      if (!running || running.mode !== "autonomous_submit") continue;
      const key = normalizeEmployerKey(running.company);
      if (!key) continue;
      inFlightAutonomousByEmployer.set(
        key,
        (inFlightAutonomousByEmployer.get(key) ?? 0) + 1,
      );
    }
  }

  const pacingCache = new Map<
    string,
    ReturnType<typeof applications.countEmployerApplicationsInWindow>
  >();
  const readPacing = (company: string, key: string) => {
    let cached = pacingCache.get(key);
    if (!cached) {
      cached = applications.countEmployerApplicationsInWindow(company);
      pacingCache.set(key, cached);
    }
    return cached;
  };

  for (const row of queued) {
    if (applications.isPersonSend(row.id)) continue;
    const bulkQueued = applications.isQueuedInBulk(row.id);

    if (cooldownByOrigin.size > 0) {
      const job = jobs.getJob(row.jobId);
      const targetOrigin = job
        ? (URL.parse(applicationPageUrl(job))?.origin ?? null)
        : null;
      const cooldown = targetOrigin
        ? cooldownByOrigin.get(targetOrigin)
        : undefined;
      if (
        cooldown &&
        (bulkQueued ||
          Date.parse(row.queuedAt) <= Date.parse(cooldown.recordedAt))
      ) {
        applications.pauseQueuedForSiteQuota(
          cooldown.origin,
          formatSiteQuotaPauseReason(cooldown),
        );
        deferred.add(row.id);
        continue;
      }
    }

    if (employerLimit !== null) {
      const employerKey = normalizeEmployerKey(row.company);
      if (!employerKey) continue;
      const pacing = readPacing(row.company, employerKey);
      if (
        pacing.submittedCount >= employerLimit ||
        (bulkQueued && pacing.totalCount >= employerLimit)
      ) {
        applications.pauseQueuedForEmployerPacing(
          row.company,
          formatEmployerPacingPauseReason(row.company, employerLimit),
          { bulkOnly: pacing.submittedCount < employerLimit },
        );
        deferred.add(row.id);
        continue;
      }
      if (
        bulkQueued &&
        row.mode === "autonomous_submit" &&
        pacing.totalCount +
          (inFlightAutonomousByEmployer.get(employerKey) ?? 0) >=
          employerLimit
      ) {
        deferred.add(row.id);
      }
    }
  }

  for (const row of needsYou) {
    if (applications.isPersonSend(row.id)) continue;
    const bulkQueued = applications.isQueuedInBulk(row.id);

    if (cooldownByOrigin.size > 0) {
      const job = jobs.getJob(row.jobId);
      const targetOrigin = job
        ? (URL.parse(applicationPageUrl(job))?.origin ?? null)
        : null;
      const cooldown = targetOrigin
        ? cooldownByOrigin.get(targetOrigin)
        : undefined;
      if (
        cooldown &&
        (bulkQueued ||
          Date.parse(row.queuedAt) <= Date.parse(cooldown.recordedAt))
      ) {
        deferred.add(row.id);
        continue;
      }
    }

    if (employerLimit !== null) {
      const employerKey = normalizeEmployerKey(row.company);
      if (!employerKey) continue;
      const pacing = readPacing(row.company, employerKey);
      if (
        pacing.submittedCount >= employerLimit ||
        (bulkQueued && pacing.totalCount >= employerLimit) ||
        (bulkQueued &&
          row.mode === "autonomous_submit" &&
          pacing.totalCount +
            (inFlightAutonomousByEmployer.get(employerKey) ?? 0) >=
            employerLimit)
      ) {
        deferred.add(row.id);
      }
    }
  }

  return deferred;
}

export function readEmployerPacingLimitFromSettings(
  settings: { aiBehavior?: unknown } | null | undefined,
): number | null {
  return AiBehaviorPreferenceSchema.parse(settings?.aiBehavior ?? {}).applying
    .maxApplicationsPerEmployerPerWeek;
}
