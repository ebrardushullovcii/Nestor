import type { AssistantRunRef } from "@nestor/contracts";
import type { AssistantHostPorts } from "../turns/tool-contracts";
import { plural, type RunStatus } from "./run-watch-status";

export async function readDiscoveryStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  const status = await ports.readCommand("search_status", {});
  const search = status.search;
  const running =
    Boolean(search) && search!.id === run.id && search!.state === "running";
  if (running && search) {
    const doneSites = search.sourcesDone ?? 0;
    const totalSites = search.sourcesTotal ?? 0;
    const added = search.added ?? 0;
    const liveActivity =
      totalSites > 0
        ? `Searching job sites: ${doneSites}/${totalSites} checked${added > 0 ? ` · ${added} new found` : ""}`
        : "Searching job sites…";
    const milestone = halfwaySearchMilestone({ doneSites, totalSites, added });
    return {
      done: false,
      summary: `Search running (${doneSites}/${totalSites} sites).`,
      details: status,
      liveActivity,
      ...(milestone ? { milestone } : {}),
    };
  }
  const doneSites = search?.sourcesDone ?? 0;
  const totalSites = search?.sourcesTotal ?? 0;
  const added = search?.added ?? 0;
  const summary = search
    ? totalSites > 0
      ? `Search ${search.state}: ${doneSites} of ${totalSites} sites checked, ${plural(added, "new job")} found.`
      : `Search ${search.state}.`
    : "The search ended.";
  return {
    done: true,
    summary,
    details: status,
  };
}
export async function readSourceCheckStatus(
  ports: AssistantHostPorts,
  run: AssistantRunRef,
): Promise<RunStatus> {
  const site = await ports.readCommand("get_site", { id: Number(run.id) });
  return {
    done: true,
    summary: site
      ? `Site check: ${site.health}.`
      : "The site is no longer saved.",
    details: site,
  };
}

function halfwaySearchMilestone({
  doneSites,
  totalSites,
  added,
}: {
  doneSites: number;
  totalSites: number;
  added: number;
}) {
  return totalSites >= 6 &&
    doneSites >= Math.ceil(totalSites / 2) &&
    doneSites < totalSites
    ? {
        key: "search_half",
        text: `Search progress: ${doneSites} of ${totalSites} sites checked (${plural(added, "new job")} found so far).`,
      }
    : undefined;
}
