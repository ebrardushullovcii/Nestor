import {
  type HomeSummary,
  type ResumePostingExclusionKind,
} from "@nestor/contracts";
import { plural } from "../../lists";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import { shortlistedViewHref } from "./home-destinations";
import type { NextStep } from "./home-next-step";

const POSTING_VERDICT_STATUSES = [
  "closed",
  "place",
  "person_exclusion",
  "not_a_listing",
  "mismatch",
] as const;
type PostingVerdictStatus = (typeof POSTING_VERDICT_STATUSES)[number];

const POSTING_VERDICT_CHIP_LABEL: Record<PostingVerdictStatus, string> = {
  closed: "Posting closed",
  place: "Location restriction",
  person_exclusion: "Eligibility restriction",
  not_a_listing: "Intake closed",
  mismatch: "Different role",
};

const POSTING_VERDICT_SHORT_LABEL: Record<PostingVerdictStatus, string> = {
  closed: "closed",
  place: "location restriction",
  person_exclusion: "eligibility restriction",
  not_a_listing: "intake closed",
  mismatch: "different role",
};

function formatExclusionKinds(
  total: number,
  exclusionKinds?: Partial<Record<ResumePostingExclusionKind, number>>,
): string | null {
  if (!exclusionKinds) return null;
  const parts: string[] = [];
  let known = 0;
  for (const [kind, label] of [
    ["duplicate", "already applied"],
    ["cooldown", "employer cooldown"],
    ["language", "language requirement"],
  ] as const) {
    const count = exclusionKinds[kind] ?? 0;
    if (count > 0) {
      known += count;
      parts.push(`${count.toLocaleString()} ${label}`);
    }
  }
  if (known === 0) return null;
  const other = Math.max(0, total - known);
  if (other > 0) parts.push(`${other.toLocaleString()} other`);
  return parts.join(", ");
}

export function appendShortlistedSteps(
  steps: NextStep[],
  summary: HomeSummary,
): void {
  if (!summary.shortlisted) {
    appendLegacyReviewStep(steps, summary.resumes);
    return;
  }
  const { statusCounts, approvedStatusCounts, exclusionKinds } =
    summary.shortlisted;
  appendResumeSteps(steps, statusCounts, approvedStatusCounts);
  appendOtherShortlistSteps(steps, statusCounts, approvedStatusCounts);
  appendPostingVerdictSteps(steps, statusCounts, exclusionKinds);
}

type Shortlisted = NonNullable<HomeSummary["shortlisted"]>;
type ShortlistCounts = Shortlisted["statusCounts"];

function appendLegacyReviewStep(
  steps: NextStep[],
  { toReview, writing, failed }: HomeSummary["resumes"],
) {
  if (toReview > 0) {
    // Fallback for older summaries without structured statusCounts.
    const shortlisted = toReview + writing + failed;
    steps.push({
      id: "review",
      ...(shortlisted === toReview
        ? {
            text: `Read ${plural(toReview, "resume")} and approve ${toReview === 1 ? "it" : "them"}`,
          }
        : {
            text: `Review ${plural(shortlisted, "shortlisted job")}`,
            detail: [
              `${toReview.toLocaleString()} ${toReview === 1 ? "resume" : "resumes"} ready to read`,
              writing > 0 ? `${writing.toLocaleString()} being written` : null,
              failed > 0 ? `${failed.toLocaleString()} failed to write` : null,
            ]
              .filter(Boolean)
              .join(" · ")
              .concat("."),
          }),
      action: "Review",
      to: JOB_FINDER_ROUTE_PATHS.reviewQueue,
    });
  }
}
function appendResumeSteps(
  steps: NextStep[],
  statusCounts: ShortlistCounts,
  approvedStatusCounts: Shortlisted["approvedStatusCounts"],
) {
  const needsApproval = statusCounts.needs_approval ?? 0;
  const resumeReady = statusCounts.resume_ready ?? 0;
  const aiAccess = statusCounts.ai_access ?? 0;
  const writeFailed = statusCounts.write_failed ?? 0;
  const inProgress = (statusCounts.writing ?? 0) + (statusCounts.waiting ?? 0);

  const paused = statusCounts.paused ?? 0;
  for (const [tab, count] of [
    ["shortlisted", statusCounts.apply_paused ?? 0],
    ["approved", approvedStatusCounts?.apply_paused ?? 0],
  ] as const) {
    if (count > 0)
      steps.push({
        id: `${tab}-apply-paused`,
        text: `${plural(count, "application")} waiting for AI access`,
        detail:
          "Apply will retry automatically when AI access returns. Open the job to check the account or model settings.",
        action: "Open",
        to: shortlistedViewHref({ tab, shortlistStatus: "apply_paused" }),
      });
  }

  if (needsApproval > 0)
    steps.push({
      id: "shortlisted-needs-approval",
      count: needsApproval,
      text: `Review and approve ${plural(needsApproval, "Aggressive resume")}`,
      detail:
        "Aggressive drafts require your individual review and approval before Apply can send them.",
      action: "Review",
      to: shortlistedViewHref({ shortlistStatus: "needs_approval" }),
    });

  if (resumeReady > 0) {
    const detailParts = [
      "Ready to review or apply directly",
      inProgress > 0
        ? `${inProgress.toLocaleString()} still being written`
        : null,
      paused > 0 ? `${paused.toLocaleString()} paused` : null,
    ].filter(Boolean);
    steps.push({
      id: "review",
      text: `Review ${plural(resumeReady, "resume")} or apply now`,
      detail: `${detailParts.join(" · ")}.`,
      action: "Review",
      to: shortlistedViewHref({ shortlistStatus: "resume_ready" }),
    });
  }

  if (aiAccess > 0)
    steps.push({
      id: "shortlisted-ai-access",
      text: `Retry ${plural(aiAccess, "resume")} paused by AI access`,
      detail:
        aiAccess === 1
          ? "Writing or verification stopped on an AI account or model error. Retry it in Shortlisted once AI access is working."
          : "Writing or verification stopped on an AI account or model error. Retry them in Shortlisted once AI access is working.",
      action: "Open",
      to: shortlistedViewHref({ shortlistStatus: "ai_access" }),
    });

  if (writeFailed > 0)
    steps.push({
      id: "shortlisted-write-failed",
      text: `Retry ${plural(writeFailed, "failed resume")}`,
      detail:
        "Writing stopped before a draft finished. Open Shortlisted to inspect or retry.",
      action: "Review",
      to: shortlistedViewHref({ shortlistStatus: "write_failed" }),
    });
}
function appendOtherShortlistSteps(
  steps: NextStep[],
  statusCounts: ShortlistCounts,
  approvedStatusCounts: Shortlisted["approvedStatusCounts"],
) {
  const approvedFailed = approvedStatusCounts?.apply_failed ?? 0;
  const resumeReady = statusCounts.resume_ready ?? 0;
  const unverified = statusCounts.unverified ?? 0;
  const applyFailed = statusCounts.apply_failed ?? 0;
  const onDemand = statusCounts.on_demand ?? 0;
  const paused = statusCounts.paused ?? 0;

  if (unverified > 0)
    steps.push({
      id: "shortlisted-unverified",
      text: `Recheck ${plural(unverified, "unverified posting")}`,
      detail:
        unverified === 1
          ? "The live posting could not be read or verified. Recheck it in Shortlisted, or let Apply try on the site."
          : "The live postings could not be read or verified. Recheck them in Shortlisted, or let Apply try on the site.",
      action: "Recheck",
      to: shortlistedViewHref({ shortlistStatus: "unverified" }),
    });

  if (applyFailed > 0)
    steps.push({
      id: "shortlisted-apply-failed",
      text: `Review ${plural(applyFailed, "shortlisted job")} that Apply couldn’t finish`,
      detail:
        "An earlier application attempt stopped before sending. Open Shortlisted to inspect or retry.",
      action: "Review",
      to: shortlistedViewHref({ shortlistStatus: "apply_failed" }),
    });

  if (approvedFailed > 0)
    steps.push({
      id: "approved-apply-failed",
      text: `Review ${plural(approvedFailed, "approved job")} that Apply couldn’t finish`,
      detail: "Check what went wrong before trying again.",
      action: "Review",
      to: shortlistedViewHref({
        tab: "approved",
        shortlistStatus: "apply_failed",
      }),
    });

  if (onDemand > 0)
    appendOnDemandStep(steps, onDemand, (statusCounts.can_apply ?? 0) > 0);

  if (paused > 0 && resumeReady === 0)
    steps.push({
      id: "shortlisted-paused",
      text: `Check ${plural(paused, "paused resume")}`,
      detail:
        "Resume writing paused on an earlier error. Open Shortlisted to inspect.",
      action: "Open",
      to: shortlistedViewHref({ shortlistStatus: "paused" }),
    });
}
function appendPostingVerdictSteps(
  steps: NextStep[],
  statusCounts: ShortlistCounts,
  exclusionKinds: Shortlisted["exclusionKinds"],
) {
  const verdicts = POSTING_VERDICT_STATUSES.map((status) => ({
    status,
    count: statusCounts[status] ?? 0,
  })).filter((entry) => entry.count > 0);

  if (verdicts.length === 1) {
    const { status, count } = verdicts[0]!;
    const exclusionDetail =
      status === "person_exclusion"
        ? formatExclusionKinds(count, exclusionKinds)
        : null;
    const singleCopy: Record<
      PostingVerdictStatus,
      { text: string; detail: string }
    > = {
      closed: {
        text: `Review ${plural(count, "closed posting")} in Shortlisted`,
        detail:
          count === 1
            ? "The live posting check found this role closed. Hide it or recheck if the listing reopened."
            : "The live posting check found these roles closed. Hide them or recheck if a listing reopened.",
      },
      place: {
        text: `Review ${plural(count, "shortlisted job")} with a location restriction`,
        detail:
          "The live posting check found location or region limits. Open Shortlisted to inspect, hide, or recheck.",
      },
      person_exclusion: {
        text: `Review ${plural(count, "shortlisted job")} with an eligibility restriction`,
        detail: exclusionDetail
          ? `${exclusionDetail}. Open Shortlisted to inspect, hide, or recheck.`
          : "The live posting check found eligibility restrictions. Open Shortlisted to inspect, hide, or recheck.",
      },
      not_a_listing: {
        text: `Review ${plural(count, "shortlisted job")} with intake closed`,
        detail:
          "The live posting is not accepting active applications. Open Shortlisted to inspect, hide, or recheck.",
      },
      mismatch: {
        text: `Review ${plural(count, "shortlisted job")} that opened a different role`,
        detail:
          "The listing link opened a different role than saved. Check the job link in Shortlisted.",
      },
    };
    steps.push({
      id: `shortlisted-posting-${status}`,
      ...singleCopy[status],
      action: "Review",
      to: shortlistedViewHref({ shortlistStatus: status }),
    });
  } else if (verdicts.length > 1) {
    const total = verdicts.reduce((sum, entry) => sum + entry.count, 0);
    const primary = verdicts.reduce((best, entry) =>
      entry.count > best.count ? entry : best,
    );
    const detailParts = verdicts.map(({ status, count }) => {
      if (status === "person_exclusion") {
        const exclusionDetail = formatExclusionKinds(count, exclusionKinds);
        if (exclusionDetail)
          return `${count.toLocaleString()} eligibility restriction (${exclusionDetail})`;
      }
      return `${count.toLocaleString()} ${POSTING_VERDICT_SHORT_LABEL[status]}`;
    });
    steps.push({
      id: "shortlisted-posting-verdicts",
      text: `Review ${plural(total, "ruled-out shortlisted posting")}`,
      detail: `${detailParts.join(" · ")}. Open a category in Shortlisted to inspect, hide, or recheck.`,
      action: `Open ${POSTING_VERDICT_SHORT_LABEL[primary.status]}`,
      to: shortlistedViewHref({ shortlistStatus: primary.status }),
      links: verdicts.map(({ status, count }) => ({
        label: `${POSTING_VERDICT_CHIP_LABEL[status]} (${count.toLocaleString()})`,
        to: shortlistedViewHref({ shortlistStatus: status }),
      })),
    });
  }
}

function appendOnDemandStep(
  steps: NextStep[],
  onDemand: number,
  canApply: boolean,
) {
  steps.push({
    id: "shortlisted-on-demand",
    text: canApply
      ? `Apply to ${plural(onDemand, "shortlisted job")} on demand`
      : `Write ${plural(onDemand, "shortlisted resume")}`,
    detail: canApply
      ? onDemand === 1
        ? "Write-on-shortlist is off. Apply can prepare this resume on demand, or open Shortlisted to write it first."
        : "Write-on-shortlist is off. Apply can prepare these resumes on demand, or open Shortlisted to write them first."
      : onDemand === 1
        ? "Write-on-shortlist is off. Open Shortlisted to write and approve this draft before applying."
        : "Write-on-shortlist is off. Open Shortlisted to write and approve these drafts before applying.",
    action: "Open",
    to: shortlistedViewHref({ shortlistStatus: "on_demand" }),
  });
}
