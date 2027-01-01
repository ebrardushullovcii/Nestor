import { applyWorkCounts, type HomeSummary } from "@nestor/contracts";
import { plural } from "../../lists";

/**
 * What Apply is doing right now, by real state: "Apply is working on 1
 * application · 2 waiting for their resumes", or null while it does nothing.
 * What waits for the person is in "What to do next", never repeated here.
 * "Working on" counts only what is running or what Apply's worker can take:
 * an application waiting for its resume, AI access or a restart says so.
 */
export function describeApply(summary: HomeSummary): string | null {
  const { lanes } = summary.applications;
  const { underWay, waitingForResume, waitingForAi, waitingForRestart } =
    applyWorkCounts(summary.applications);
  // A count that leads the line names what it counts.
  const count = (n: number, lead: boolean) =>
    lead ? plural(n, "application") : n.toLocaleString();
  const parts = [
    underWay > 0
      ? `Apply is working on ${plural(underWay, "application")}`
      : null,
    waitingForResume > 0
      ? `${count(waitingForResume, underWay === 0)} waiting for ${waitingForResume === 1 ? "its resume" : "their resumes"}`
      : null,
    waitingForAi > 0
      ? `${count(waitingForAi, underWay + waitingForResume === 0)} waiting for AI access`
      : null,
    waitingForRestart > 0
      ? `${count(waitingForRestart, lanes.working === waitingForRestart)} waiting for a restart`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}
