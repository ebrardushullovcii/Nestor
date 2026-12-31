import type {
  createTrackerStore,
  BoardCheckTarget,
  BoardCheckBoardRecord,
} from "@nestor/db/job-store";

function validSavedHistoryUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = URL.parse(raw);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  return parsed.toString();
}

export function refreshBoardApplications(
  tracker: ReturnType<typeof createTrackerStore>,
  target: BoardCheckTarget,
) {
  const { host, url, listings } = target;
  const displayHost = new URL(url).hostname;
  // Refresh the status between boards. Mirrors of a posting can have different URLs.
  const applications = tracker
    .eligibleApplicationsForReplyCheck([...listings.keys()])
    .map((application) => ({
      ...application,
      url: listings.get(application.jobId) ?? application.url,
    }));
  return { host, url, displayHost, applications };
}

export function resolveBoardCheckStart(
  byHost: ReadonlyMap<string, BoardCheckBoardRecord>,
  host: string,
  url: string,
) {
  const prior = byHost.get(host) ?? null;
  const savedHistoryUrl = validSavedHistoryUrl(prior?.historyUrl);
  const startUrl = savedHistoryUrl ?? url;
  const previousCheck =
    prior && prior.status && prior.lastCheckedAt !== null
      ? {
          status: prior.status,
          checkedAt: new Date(prior.lastCheckedAt).toISOString(),
        }
      : null;

  return { prior, savedHistoryUrl, startUrl, previousCheck };
}
