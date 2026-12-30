import { applyWorkCounts, type HomeSummary } from "@nestor/contracts";
import { plural } from "../lists";

/**
 * What Apply is doing, by real state: "Apply is working on 1 application ·
 * 1 waiting on you · 2 ready to send". Every number is a lane's own count,
 * the same one Applications lists and Activity shows; Home works none out.
 * "Working on" counts only what is running or what Apply's worker can take:
 * an application waiting for its resume, AI access or a restart says so.
 */
export function describeApply(summary: HomeSummary, badgeCount = 0): string {
  const { lanes } = summary.applications;
  const { underWay, waitingForResume, waitingForAi, waitingForRestart } =
    applyWorkCounts(summary.applications);
  const {
    needs_you: needsYou,
    ready,
    unconfirmed,
    awaiting_approval: resumeApproval,
    parked,
  } = lanes;
  // A count that leads the line names what it counts ("3 applications
  // waiting on you"): alone under the header's Needs you badge, a bare "3
  // waiting on you" read as a different number from the same thing.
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
    badgeCount > 0
      ? `${plural(badgeCount, "item")} waiting in Needs you`
      : null,
    needsYou > 0
      ? `${plural(needsYou, "paused application")}${badgeCount ? "" : " in Needs you"}`
      : null,
    ready > 0
      ? `${count(ready, lanes.working === 0 && needsYou === 0)} ready to send`
      : null,
    unconfirmed > 0
      ? `${unconfirmed.toLocaleString()} ${unconfirmed === 1 ? "send" : "sends"} to check`
      : null,
    resumeApproval > 0
      ? `${count(resumeApproval, lanes.working + needsYou + ready + unconfirmed === 0)} awaiting resume approval`
      : null,
    parked > 0
      ? `${count(parked, lanes.working + needsYou + ready + unconfirmed + resumeApproval === 0)} parked`
      : null,
  ].filter(Boolean);
  return parts.length > 0
    ? `${parts.join(" · ")}.`
    : "Your next step, and how your search is going.";
}
