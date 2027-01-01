import type { ActivityFeed } from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";

import type { ActivityItem, ActivityStatus } from "./activity-item-type";
import { plainDetail, plural, tone } from "./activity-copy";

export function searchActivityItem(
  search: ActivityFeed["searches"][number],
): ActivityItem {
  const parked =
    search.state === "running" &&
    search.error === NESTOR_REQUEST_REJECTED_MESSAGE;
  const newJobs = plural(search.added, "new job");
  const status: ActivityStatus =
    parked || search.aiAccessPaused ? "waiting" : search.state;
  const failedCount = search.sourcesFailed ?? 0;
  const failedNote =
    failedCount > 0 ? ` · ${failedCount.toLocaleString()} failed` : "";
  return {
    id: `search:${search.id}:${search.state}`,
    kind: "search",
    status,
    title: "Job search",
    // Surface failed-site counts honestly alongside sites checked so
    // Activity never masks unreachable sites behind a plain "Finished" row.
    detail:
      search.state === "running" || search.state === "stopped"
        ? `${search.sourcesDone} of ${plural(search.sourcesTotal, "site")} checked${failedNote} · ${newJobs}`
        : search.state === "failed"
          ? plainDetail(search.error, "The search could not finish")
          : `${plural(search.sourcesTotal, "site")} checked${failedNote} · ${newJobs}`,
    badge: search.aiAccessPaused
      ? "AI access paused"
      : parked
        ? "Paused"
        : status === "running"
          ? "In progress"
          : status === "done"
            ? failedCount > 0 && failedCount >= search.sourcesTotal - 2
              ? "Incomplete"
              : "Finished"
            : status === "stopped"
              ? "Stopped"
              : "Failed",
    // Done reads one way in Activity: a neutral pill ("Finished",
    // "Written"); green stays for what is sent, approved or an offer.
    tone: status === "done" ? "neutral" : tone(status),
    href: JOB_FINDER_ROUTE_PATHS.discovery,
    at: search.finishedAt ?? search.startedAt,
  };
}
