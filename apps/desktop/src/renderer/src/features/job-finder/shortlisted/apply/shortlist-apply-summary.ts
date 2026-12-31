import type { ShortlistStatus, ShortlistedRow } from "@nestor/contracts";
import type { useShortlistTab, Tab } from "../list/use-shortlist-tab";
import { plural } from "../../lists";

interface ShortlistApplySummaryInput {
  shortlistStatus: ShortlistStatus | undefined;
  list: ReturnType<typeof useShortlistTab>["list"];
  jobsText: (count: number, capped?: boolean) => string;
  selectedCount: number;
  bulkReadyTotal: number;
  bulkReadyRows: ShortlistedRow[];
  blockedBulkCount: number;
  unblockedBulkTotal: number;
  sendsAutomatically: boolean;
  applySelected: number;
  tab: Tab;
  unverifiedPostings: number;
}

export function shortlistApplySummary({
  shortlistStatus,
  list,
  jobsText,
  selectedCount,
  bulkReadyTotal,
  bulkReadyRows,
  blockedBulkCount,
  unblockedBulkTotal,
  sendsAutomatically,
  applySelected,
  tab,
  unverifiedPostings,
}: ShortlistApplySummaryInput) {
  // Status totals cover all matching pages. The picker also includes statuses
  // outside the current selection so a person can switch between them.
  const appliesBy = (
    status:
      | "applying"
      | "checking_receipt"
      | "ready"
      | "needs_you"
      | "uncertain"
      | "stopped"
      | "not_sent",
  ) => {
    if (shortlistStatus && shortlistStatus !== status) return 0;
    return list.statusCounts?.[status] ?? 0;
  };
  const applyingLabel = (() => {
    const parts = [
      appliesBy("applying") > 0
        ? `Applying to ${jobsText(appliesBy("applying"))}`
        : null,
      appliesBy("checking_receipt") > 0
        ? `Checking delivery for ${jobsText(appliesBy("checking_receipt"))}`
        : null,
      appliesBy("needs_you") > 0
        ? `${appliesBy("needs_you").toLocaleString()} waiting on you`
        : null,
      appliesBy("ready") > 0
        ? `${appliesBy("ready").toLocaleString()} ready to send`
        : null,
      appliesBy("uncertain") > 0
        ? `${appliesBy("uncertain").toLocaleString()} to check on the site`
        : null,
    ].filter(Boolean);
    return parts.join(" · ");
  })();
  const allApplying =
    selectedCount === 0 && bulkReadyTotal === 0 && applyingLabel.length > 0;
  // Name the only ready job in the hint and target it on press.
  const singleReadyJob =
    bulkReadyTotal === 1 && bulkReadyRows.length === 1
      ? bulkReadyRows[0]
      : undefined;
  const hasUnblockedSubset = blockedBulkCount > 0 && unblockedBulkTotal > 0;
  const bulkActionCount = hasUnblockedSubset
    ? unblockedBulkTotal
    : bulkReadyTotal;
  const selectedAction = sendsAutomatically ? "Apply" : "Fill";
  const selectedActionLabel = sendsAutomatically
    ? `Apply to ${applySelected.toLocaleString()} selected`
    : `Fill ${applySelected.toLocaleString()} selected for review`;
  const needsApprovalTotal =
    tab === "shortlisted" &&
    (!shortlistStatus || shortlistStatus === "needs_approval")
      ? (list.statusCounts?.needs_approval ?? 0)
      : 0;
  const applyLabel = (() => {
    if (allApplying) return applyingLabel;
    if (bulkReadyTotal === 0) {
      if (needsApprovalTotal > 0)
        return `${needsApprovalTotal.toLocaleString()} ${needsApprovalTotal === 1 ? "needs" : "need"} approval first`;
      return sendsAutomatically
        ? "No jobs ready to apply"
        : "No forms ready to fill";
    }
    if (!sendsAutomatically)
      return `Fill ${bulkActionCount.toLocaleString()} for review`;
    if (singleReadyJob)
      return `Apply to ${singleReadyJob.company || singleReadyJob.title}`;
    if (bulkReadyTotal === 1) return "Apply to 1 ready job";
    return hasUnblockedSubset ||
      tab === "shortlisted" ||
      bulkReadyTotal < list.total
      ? `Apply to ${bulkActionCount.toLocaleString()} ready`
      : `Apply to all ${jobsText(bulkReadyTotal)}`;
  })();
  // The bulk Apply hover: the tab's total split into parts that add up to
  // it, then what a press does with them.
  const applyHint = shortlistApplyHint({
    tab,
    allApplying,
    list,
    jobsText,
    applyingLabel,
    appliesBy,
    needsApprovalTotal,
    bulkReadyTotal,
    unblockedBulkTotal,
    sendsAutomatically,
    blockedBulkCount,
    unverifiedPostings,
    singleReadyJob,
    hasUnblockedSubset,
  });

  return {
    allApplying,
    singleReadyJob,
    hasUnblockedSubset,
    selectedAction,
    selectedActionLabel,
    needsApprovalTotal,
    applyLabel,
    applyHint,
  };
}

interface ApplyHintInput extends Pick<
  ShortlistApplySummaryInput,
  | "tab"
  | "list"
  | "jobsText"
  | "bulkReadyTotal"
  | "unblockedBulkTotal"
  | "sendsAutomatically"
  | "blockedBulkCount"
  | "unverifiedPostings"
> {
  allApplying: boolean;
  applyingLabel: string;
  appliesBy: (
    status:
      | "applying"
      | "checking_receipt"
      | "ready"
      | "needs_you"
      | "uncertain"
      | "stopped"
      | "not_sent",
  ) => number;
  needsApprovalTotal: number;
  singleReadyJob: ShortlistedRow | undefined;
  hasUnblockedSubset: boolean;
}

function shortlistApplyHint({
  tab,
  allApplying,
  list,
  jobsText,
  applyingLabel,
  appliesBy,
  needsApprovalTotal,
  bulkReadyTotal,
  unblockedBulkTotal,
  sendsAutomatically,
  blockedBulkCount,
  unverifiedPostings,
  singleReadyJob,
  hasUnblockedSubset,
}: ApplyHintInput) {
  const where = applyTabName(tab);
  if (allApplying)
    return applyingHint({ list, jobsText, applyingLabel, appliesBy }, where);
  const approval = Math.min(
    needsApprovalTotal,
    Math.max(0, list.total - bulkReadyTotal),
  );
  const rest = Math.max(0, list.total - bulkReadyTotal - approval);
  const parts = [
    `${unblockedBulkTotal.toLocaleString()} ready to ${sendsAutomatically ? "apply" : "fill"}`,
    blockedBulkCount > 0
      ? `${blockedBulkCount.toLocaleString()} blocked by Needs you`
      : null,
    approval > 0 ? `${approval.toLocaleString()} awaiting approval` : null,
    rest > 0
      ? `${rest.toLocaleString()} writing, failed, or not ready yet`
      : null,
  ].filter(Boolean);
  const unverifiedNote =
    unverifiedPostings > 0
      ? ` ${plural(unverifiedPostings, "posting")} here ${unverifiedPostings === 1 ? "is" : "are"} still unverified.`
      : "";
  const breakdown = `${list.total.toLocaleString()}${list.totalCapped ? "+" : ""} in ${where}: ${parts.join(" · ")}.${unverifiedNote}`;
  if (bulkReadyTotal === 0)
    return approval > 0
      ? `${breakdown} Approve each Aggressive draft first.`
      : breakdown;
  if (singleReadyJob) {
    const role = `${singleReadyJob.title}${singleReadyJob.company ? ` at ${singleReadyJob.company}` : ""}`;
    return sendsAutomatically
      ? `${breakdown} Apply to ${role}${tab === "shortlisted" ? " (ready to apply without separate approval)" : ""}`
      : `${breakdown} Fill the form for ${role}. You review it and press Send.`;
  }
  if (hasUnblockedSubset)
    return sendsAutomatically
      ? `${breakdown} Apply sends the ${unblockedBulkTotal.toLocaleString()} ready now and skips employers with open Needs you items.`
      : `${breakdown} Fill the ${unblockedBulkTotal.toLocaleString()} ready now for your review and skip employers with open Needs you items. You press Send.`;
  if (blockedBulkCount > 0)
    return sendsAutomatically
      ? `${breakdown} Apply sends all ${bulkReadyTotal.toLocaleString()} ready, including the ${blockedBulkCount.toLocaleString()} at employers with open Needs you items.`
      : `${breakdown} Fill all ${bulkReadyTotal.toLocaleString()} for your review, including the ${blockedBulkCount.toLocaleString()} at employers with open Needs you items. You press Send.`;
  return sendsAutomatically
    ? breakdown
    : `${breakdown} You review each form and press Send.`;
}

function applyingHint(
  {
    list,
    jobsText,
    applyingLabel,
    appliesBy,
  }: Pick<ApplyHintInput, "list" | "jobsText" | "applyingLabel" | "appliesBy">,
  where: string,
) {
  const stopped = appliesBy("stopped");
  const notSent = appliesBy("not_sent");
  const other =
    list.total -
    stopped -
    notSent -
    appliesBy("applying") -
    appliesBy("checking_receipt") -
    appliesBy("ready") -
    appliesBy("needs_you") -
    appliesBy("uncertain");
  const states = [
    applyingLabel,
    stopped && `${stopped.toLocaleString()} stopped or skipped`,
    notSent && `${notSent.toLocaleString()} marked as not sent`,
    other > 0 && `${jobsText(other)} not ready`,
  ].filter(Boolean);
  return `${jobsText(list.total, list.totalCapped)} in ${where}: ${states.join(" · ")}. Follow these jobs in Applications.`;
}

function applyTabName(tab: ShortlistApplySummaryInput["tab"]) {
  return tab === "shortlisted" ? "To review" : "Approved";
}
