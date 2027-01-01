import {
  AiBehaviorPreferenceSchema,
  applicationPageUrl,
  doesSiteQuotaCooldownApply,
  formatSiteQuotaCooldownReason,
  normalizeEmployerKey,
  type SiteQuotaCooldown,
} from "@nestor/contracts";
import type {
  ApplicationStore,
  ClaimableApplication,
} from "@nestor/db/applications";

export function formatEmployerPacingPauseReason(
  company: string,
  limit: number,
): string {
  return `Paused by your per-employer pacing limit (${limit} ${limit === 1 ? "application" : "applications"} to ${company} in 7 days). Change this in Settings > Applying.`;
}

export function formatSiteQuotaPauseReason(
  cooldown: SiteQuotaCooldown,
): string {
  return formatSiteQuotaCooldownReason(cooldown);
}

function findMatchingCooldownForRow(
  activeCooldowns: readonly SiteQuotaCooldown[],
  origins: readonly string[],
  company: string,
): SiteQuotaCooldown | null {
  if (activeCooldowns.length === 0 || origins.length === 0) return null;
  for (const cooldown of activeCooldowns) {
    if (
      origins.some((origin) =>
        doesSiteQuotaCooldownApply(cooldown, { origin, company }),
      )
    ) {
      return cooldown;
    }
  }
  return null;
}

function countInFlightAutonomous({
  applications,
  activeIds,
  employerLimit,
}: Parameters<typeof resolvePacingAndCooldownExclusions>[0]): Map<
  string,
  number
> {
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

  return inFlightAutonomousByEmployer;
}

function pauseForSiteQuota(
  applications: ApplicationStore,
  row: ClaimableApplication,
  activeCooldowns: readonly SiteQuotaCooldown[],
  bulkQueued: boolean,
): boolean {
  if (activeCooldowns.length > 0) {
    const targetOrigin = URL.parse(applicationPageUrl(row))?.origin;
    const cooldown = findMatchingCooldownForRow(
      activeCooldowns,
      [
        ...(targetOrigin ? [targetOrigin] : []),
        ...applications.originsForApplications([row.id]),
      ],
      row.company,
    );
    if (
      cooldown &&
      (bulkQueued || row.queuedAt <= Date.parse(cooldown.recordedAt))
    ) {
      if (row.state === "queued") {
        applications.pauseQueuedForSiteQuota(
          cooldown.origin,
          formatSiteQuotaPauseReason(cooldown),
          { scope: cooldown.scope, employerKey: cooldown.employerKey },
        );
      }
      return true;
    }
  }
  return false;
}

export function resolvePacingAndCooldownExclusions(input: {
  applications: ApplicationStore;
  candidates: Iterable<ClaimableApplication>;
  activeIds: Iterable<number>;
  employerLimit: number | null;
}): Set<number> {
  const { applications, candidates, employerLimit } = input;
  const deferred = new Set<number>();
  const activeCooldowns = applications.listActiveSiteQuotaCooldowns();
  if (activeCooldowns.length === 0 && employerLimit === null) return deferred;

  const inFlightAutonomousByEmployer = countInFlightAutonomous(input);

  const recent =
    employerLimit === null ? null : applications.recentEmployerOutcomes();
  // Finish reading the SQLite cursor before a pause changes any queued rows.
  for (const row of Array.from(candidates)) {
    if (row.personSend) continue;
    const bulkQueued = row.queuedInBulk === 1;

    if (pauseForSiteQuota(applications, row, activeCooldowns, bulkQueued)) {
      deferred.add(row.id);
      continue;
    }

    applyEmployerPacing(input, row, {
      deferred,
      bulkQueued,
      recent,
      inFlightAutonomousByEmployer,
    });
  }
  return deferred;
}

export function readEmployerPacingLimitFromSettings(
  settings: { aiBehavior?: unknown } | null | undefined,
): number | null {
  return AiBehaviorPreferenceSchema.parse(settings?.aiBehavior ?? {}).applying
    .maxApplicationsPerEmployerPerWeek;
}

function applyEmployerPacing(
  {
    applications,
    employerLimit,
  }: Parameters<typeof resolvePacingAndCooldownExclusions>[0],
  row: ClaimableApplication,
  {
    deferred,
    bulkQueued,
    recent,
    inFlightAutonomousByEmployer,
  }: {
    deferred: Set<number>;
    bulkQueued: boolean;
    recent: ReturnType<ApplicationStore["recentEmployerOutcomes"]> | null;
    inFlightAutonomousByEmployer: Map<string, number>;
  },
): void {
  if (employerLimit === null) return;
  const key = normalizeEmployerKey(row.company);
  if (!key) return;
  const { submittedCount = 0, totalCount = 0 } = recent?.get(key) ?? {};
  if (
    submittedCount >= employerLimit ||
    (bulkQueued && totalCount >= employerLimit)
  ) {
    if (row.state === "queued") {
      applications.pauseQueuedForEmployerPacing(
        row.company,
        formatEmployerPacingPauseReason(row.company, employerLimit),
        { bulkOnly: submittedCount < employerLimit },
      );
    }
    deferred.add(row.id);
  } else if (
    bulkQueued &&
    row.mode === "autonomous_submit" &&
    totalCount + (inFlightAutonomousByEmployer.get(key) ?? 0) >= employerLimit
  ) {
    deferred.add(row.id);
  }
}
