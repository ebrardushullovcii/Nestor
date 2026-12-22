import { HintTip } from "@renderer/components/ui/tooltip";
import {
  HOME_RECENT_DAYS,
  TRACKER_QUIET_DAYS,
  type AiAccountNeed,
  type AssistantTrackerView,
  type HomeSummary,
  type HomeUpcoming,
  type JobSearchStatus,
  type ProfileSetupStatus,
  type ResumePostingExclusionKind,
  type ShortlistStatus,
} from "@nestor/contracts";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import {
  ArrowRight,
  Check,
  CalendarClock,
  ChartColumn,
  ClipboardList,
  Loader2,
  MailCheck,
  MessagesSquare,
} from "lucide-react";
import { Fragment, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { AiConnectionStatus } from "@renderer/features/job-finder/components/ai-connection-status";
import { PageHeader } from "@renderer/features/job-finder/components/page-header";
import {
  JOB_FINDER_ROUTE_PATHS,
  JOB_FINDER_SETTINGS_AI_HREF,
} from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { takeLaunchList } from "@renderer/features/job-lists/use-list-continuity";
import { plural } from "@renderer/features/job-lists";
import { cn } from "@renderer/lib/cn";

import {
  describeDue,
  describeDueDateOnly,
  describeDueTime,
  isDuePassed,
} from "@renderer/features/applications/tracker-format";
import { ReplyCheckNotice } from "@renderer/features/applications/reply-check-notice";
import { useReplyCheck } from "@renderer/features/applications/use-reply-check";

import { RecentUpdates } from "./recent-updates";
import { ActivityChart, StandingBar } from "./home-charts";
import { formatHomePercent } from "./home-percent";
import { answeredInLastThirtyDays, sentInLastThirtyDays } from "./home-sent";
import { markFirstScreenShown } from "@renderer/features/job-finder/lib/after-first-screen";
import { useLaunchReads } from "@renderer/features/job-finder/lib/launch-reads";

import { useHomeSummary } from "./use-home-summary";
import {
  pausedSearch,
  stoppedSearch,
} from "@renderer/features/find-jobs/paused-search";
import { useSearchStatus } from "@renderer/features/find-jobs/use-search-status";
import { useAiAccountNeeds } from "@renderer/features/needs-you/use-ai-account-needs";
import {
  useNeedsYouCount,
  useNeedsYouCounts,
} from "@renderer/features/needs-you/use-needs-you-count";

const HOME_SHOWN_MARK = "job-finder:home:numbers-shown";

const PANEL =
  "surface-panel-shell min-w-0 rounded-(--radius-panel) border border-(--surface-panel-border) p-4";

interface NextStep {
  id: string;
  text: string;
  detail?: string;
  action: string;
  to: string;
  links?: { label: string; to: string }[];
  /** The number the step's text names, exposed as `data-count` for checks. */
  count?: number;
}

const NEEDS_YOU_PATH = "/job-finder/actions";

/**
 * Shortlisted opened directly on a targeted tab and/or status filter, so a
 * Home action lands on the exact rows it counts instead of an unfiltered list.
 */
export function shortlistedViewHref(
  options: {
    tab?: "shortlisted" | "approved";
    shortlistStatus?: ShortlistStatus;
  } = {},
): string {
  const params = new URLSearchParams();
  if (options.tab) params.set("tab", options.tab);
  if (options.shortlistStatus) params.set("status", options.shortlistStatus);
  const query = params.toString();
  return query
    ? `${JOB_FINDER_ROUTE_PATHS.reviewQueue}?${query}`
    : JOB_FINDER_ROUTE_PATHS.reviewQueue;
}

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

function appendShortlistedSteps(steps: NextStep[], summary: HomeSummary): void {
  const structured = summary.shortlisted;
  if (!structured) {
    if (summary.resumes.toReview > 0) {
      // Fallback for older summaries without structured statusCounts.
      const { toReview, writing, failed } = summary.resumes;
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
                writing > 0
                  ? `${writing.toLocaleString()} being written`
                  : null,
                failed > 0
                  ? `${failed.toLocaleString()} failed to write`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")
                .concat("."),
            }),
        action: "Review",
        to: JOB_FINDER_ROUTE_PATHS.reviewQueue,
      });
    }
    return;
  }

  const { statusCounts, approvedStatusCounts, exclusionKinds } = structured;
  const approvedUncertain = approvedStatusCounts?.uncertain ?? 0;
  const approvedFailed = approvedStatusCounts?.apply_failed ?? 0;
  const uncertain = statusCounts.uncertain ?? 0;
  const needsApproval = statusCounts.needs_approval ?? 0;
  const resumeReady = statusCounts.resume_ready ?? 0;
  const aiAccess = statusCounts.ai_access ?? 0;
  const writeFailed = statusCounts.write_failed ?? 0;
  const unverified = statusCounts.unverified ?? 0;
  const applyFailed = statusCounts.apply_failed ?? 0;
  const onDemand = statusCounts.on_demand ?? 0;
  const paused = statusCounts.paused ?? 0;
  const inProgress = (statusCounts.writing ?? 0) + (statusCounts.waiting ?? 0);

  if (uncertain > 0 && !summary.unconfirmed)
    steps.push({
      id: "shortlisted-uncertain",
      text: `Check ${plural(uncertain, "uncertain application")} on the site`,
      detail:
        "It’s unclear whether the employer received it. Check the site before retrying.",
      action: "Check",
      to: shortlistedViewHref({ shortlistStatus: "uncertain" }),
    });

  if (approvedUncertain > 0 && !summary.unconfirmed)
    steps.push({
      id: "approved-uncertain",
      text: `Check the send result for ${plural(approvedUncertain, "approved job")}`,
      detail:
        "The send result is unconfirmed. Check the employer site before retrying.",
      action: "Check",
      to: shortlistedViewHref({
        tab: "approved",
        shortlistStatus: "uncertain",
      }),
    });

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
    steps.push({
      id: "shortlisted-on-demand",
      text:
        (statusCounts.can_apply ?? 0) > 0
          ? `Apply to ${plural(onDemand, "shortlisted job")} on demand`
          : `Write ${plural(onDemand, "shortlisted resume")}`,
      detail:
        (statusCounts.can_apply ?? 0) > 0
          ? onDemand === 1
            ? "Write-on-shortlist is off. Apply can prepare this resume on demand, or open Shortlisted to write it first."
            : "Write-on-shortlist is off. Apply can prepare these resumes on demand, or open Shortlisted to write them first."
          : onDemand === 1
            ? "Write-on-shortlist is off. Open Shortlisted to write and approve this draft before applying."
            : "Write-on-shortlist is off. Open Shortlisted to write and approve these drafts before applying.",
      action: "Open",
      to: shortlistedViewHref({ shortlistStatus: "on_demand" }),
    });

  if (paused > 0 && resumeReady === 0)
    steps.push({
      id: "shortlisted-paused",
      text: `Check ${plural(paused, "paused resume")}`,
      detail:
        "Resume writing paused on an earlier error. Open Shortlisted to inspect.",
      action: "Open",
      to: shortlistedViewHref({ shortlistStatus: "paused" }),
    });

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

/**
 * Applications opened on exactly the rows a Home number counts, through the
 * same view link the Assistant uses, so the list never shows more or fewer.
 */
export function applicationsViewHref(view: AssistantTrackerView): string {
  const full: AssistantTrackerView = {
    statuses: [],
    tag: null,
    text: "",
    due: false,
    quietForDays: null,
    archived: false,
    // Home names every row it counts: a kept-alive employer filter from an
    // earlier visit must not hide another employer's applications.
    company: null,
    ...view,
  };
  return `${JOB_FINDER_ROUTE_PATHS.applications}?applications=${encodeURIComponent(JSON.stringify(full))}`;
}
const SETUP_PATH = "/job-finder/profile/setup";

const AI_ACCOUNT_STEP: Record<AiAccountNeed["reason"], string> = {
  funding: "Top up your AI account",
  authentication: "Fix the API key for your AI account",
  permission: "Give your API key access to the model",
};

/**
 * What is waiting on the person, most urgent first. The AI account Needs
 * you holds comes first: every search, resume and application waits on it.
 * Until guided setup is finished, finishing it comes next: searching and
 * applying both use the profile it builds. An unknown setup state (the
 * launch read failed) adds nothing rather than nagging a set-up workspace.
 * A search paused on an AI refusal or stopped with unfinished sites is said
 * here, so Home never reads "Nothing is waiting on you" over an unfinished
 * search.
 */
export function nextSteps(
  summary: HomeSummary,
  setupStatus: ProfileSetupStatus | null = null,
  live: {
    aiAccount?: readonly AiAccountNeed[];
    search?: Pick<
      JobSearchStatus,
      "search" | "parked" | "fitRunning" | "fitChecking" | "fitWaitingOnApply"
    > | null;
  } = {},
): NextStep[] {
  const steps: NextStep[] = [];
  const account = live.aiAccount?.[0];
  if (account)
    steps.push({
      id: "ai-account",
      text: AI_ACCOUNT_STEP[account.reason],
      detail:
        "The AI service is refusing Nestor's requests. Searches, resumes and applications wait, then carry on by themselves once it answers.",
      action: "Open Needs you",
      to: NEEDS_YOU_PATH,
    });
  const paused = pausedSearch(live.search);
  if (paused && !(paused.accountStep && account))
    steps.push({
      id: "search-paused",
      text: `Your search is paused: ${paused.reason}`,
      detail: paused.next,
      action: "Open Find jobs",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    });
  if (setupStatus === "not_started")
    steps.push({
      id: "setup",
      text: "Set up your profile",
      detail: "Start from your resume; five short steps, saved as you go.",
      action: "Set up",
      to: SETUP_PATH,
    });
  else if (setupStatus === "in_progress")
    steps.push({
      id: "setup",
      text: "Finish setting up your profile",
      detail: "Job Finder searches and applies with it.",
      action: "Continue setup",
      to: SETUP_PATH,
    });
  const stopped = paused ? null : stoppedSearch(live.search);
  const pendingFit =
    !paused &&
    live.search?.search?.state !== "running" &&
    live.search?.fitRunning === false &&
    !live.search?.fitWaitingOnApply
      ? (live.search.fitChecking ?? 0)
      : 0;
  if (stopped) {
    const allCheckedFailed =
      stopped.sourcesDone > 0 && stopped.sourcesFailed >= stopped.sourcesDone;
    const progressSummary = allCheckedFailed
      ? `${stopped.sourcesFailed.toLocaleString()} of ${plural(stopped.sourcesTotal, "site")} failed to read; ${plural(stopped.unfinished, "site")} left to check.`
      : stopped.sourcesFailed > 0
        ? `${stopped.sourcesDone.toLocaleString()} of ${plural(stopped.sourcesTotal, "site")} checked (${stopped.sourcesFailed.toLocaleString()} failed); ${plural(stopped.unfinished, "site")} left to check.`
        : `${stopped.sourcesDone.toLocaleString()} of ${plural(stopped.sourcesTotal, "site")} checked; ${plural(stopped.unfinished, "site")} left to check.`;
    const savedNote = allCheckedFailed
      ? "Earlier saved jobs are kept."
      : "Jobs found so far are kept.";
    const nextAction = allCheckedFailed
      ? "Open Find jobs to retry failed and unfinished sites."
      : `Open Find jobs to continue ${stopped.unfinished === 1 ? "the unfinished site" : "unfinished sites"}.`;
    steps.push({
      id: "search-stopped",
      text: "Your search stopped early",
      detail: `${progressSummary} ${savedNote}${pendingFit > 0 ? ` ${plural(pendingFit, "saved job")} also ${pendingFit === 1 ? "needs" : "need"} a fit score.` : ""} ${nextAction}`,
      action: "Open Find jobs",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    });
  } else if (pendingFit > 0)
    steps.push({
      id: "fit-pending",
      text: `${plural(pendingFit, "found job")} still ${pendingFit === 1 ? "needs" : "need"} a fit score`,
      detail:
        "Saved listings are kept. Open Find jobs to judge fit without reading sites again.",
      action: "Open Find jobs",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    });
  const { questions, signIns, checks, applicationHandoffs } = summary.needsYou;
  // Sites as Needs you counts them (one per host); the sign-ins on them
  // are named beside it when the two numbers differ.
  const signInSites = Math.max(
    signIns > 0 ? 1 : 0,
    Math.min(signIns, summary.needsYou.signInSites),
  );
  if (questions > 0)
    steps.push({
      id: "needs-you-questions",
      count: questions,
      text: `Answer ${plural(questions, "question")} for your applications`,
      detail: "Save your answers and see which applications can continue.",
      action: "Answer",
      // The Workbench shows these as cards; All items lists every raw item.
      to: NEEDS_YOU_PATH,
    });
  if (signIns > 0)
    steps.push({
      id: "needs-you-sign-ins",
      count: signIns,
      text:
        signInSites === signIns
          ? `Sign in to ${plural(signInSites, "job site")}`
          : `Sign in to ${plural(signInSites, "job site")} (${plural(signIns, "item")})`,
      detail:
        signInSites === signIns
          ? "Searching or applying there waits until you do."
          : `${signIns.toLocaleString()} sign-ins on ${signInSites === 1 ? "this site" : "these sites"}; searching or applying there waits until you sign in.`,
      action: "Sign in",
      to: `${NEEDS_YOU_PATH}?kind=sign_in`,
    });
  const signedOutBoards = summary.signedOutBoards ?? [];
  if (signedOutBoards.length > 0) {
    const listed =
      signedOutBoards.length <= 3
        ? signedOutBoards.join(", ")
        : `${signedOutBoards.slice(0, 3).join(", ")} and ${signedOutBoards.length - 3} more`;
    steps.push({
      id: "signed-out-boards",
      text: `Sign back in to ${plural(signedOutBoards.length, "job board")}`,
      detail: `Reply checks found ${listed} signed out. Sign in under Job sites so Nestor can keep tracking your application history there.`,
      action: "Open Job sites",
      to: `${JOB_FINDER_ROUTE_PATHS.profileSources}&show=needs_attention`,
    });
  }
  if (summary.needsYou.siteProfiles)
    steps.push({
      id: "needs-you-site-profiles",
      count: summary.needsYou.siteProfiles,
      text: `Finish setting up ${plural(summary.needsYou.siteProfiles, "job site profile")}`,
      detail: "See which details or sign-ins are still needed.",
      action: "Open Needs you",
      to: NEEDS_YOU_PATH,
    });
  if (checks > 0)
    steps.push({
      id: "needs-you-checks",
      count: checks,
      text: `Pass ${plural(checks, "site check")}`,
      detail: "A CAPTCHA or verification code only you can enter.",
      action: "Open",
      to: NEEDS_YOU_PATH,
    });
  if (applicationHandoffs > 0)
    steps.push({
      id: "needs-you-application-handoffs",
      count: applicationHandoffs,
      text: `Finish ${plural(applicationHandoffs, "application")} in your browser`,
      detail: "Open your saved answers and résumé in Needs you.",
      action: "Open",
      to: NEEDS_YOU_PATH,
    });
  // Filled-in forms waiting for Send count on the Needs you badge too: say
  // so here, so this list never reads "Nothing is waiting on you" under it.
  const readyToSend = summary.applyWaiting.ready;
  if (readyToSend > 0)
    steps.push({
      id: "needs-you-ready",
      count: readyToSend,
      text: `Send ${plural(readyToSend, "filled-in application")}`,
      detail: "Review what went on each form, then send it.",
      action: "Review",
      to: `${NEEDS_YOU_PATH}?group=ready`,
    });
  if (summary.followUpsDue > 0)
    steps.push({
      id: "follow-ups",
      count: summary.followUpsDue,
      text: `Follow up on ${plural(summary.followUpsDue, "application")}`,
      detail: "Review due interviews, assessments and reminders in Schedule.",
      action: "Follow up",
      to: JOB_FINDER_ROUTE_PATHS.schedule,
    });
  const quiet = summary.quietApplied ?? 0;
  if (quiet > 0)
    steps.push({
      id: "quiet",
      count: quiet,
      text: `Check ${plural(quiet, "application")} with no news for ${TRACKER_QUIET_DAYS}+ days`,
      detail:
        "Still at Applied with nothing scheduled. A logged note doesn’t count as news. Follow up with the employer, or close them as No reply.",
      action: "Review",
      to: applicationsViewHref({
        quietForDays: TRACKER_QUIET_DAYS,
        sort: "applied",
      }),
    });
  appendShortlistedSteps(steps, summary);
  if (summary.unconfirmed) {
    // The tracker includes pending automatic checks as well as jobs on
    // either shortlist tab. Link to one complete queue, once.
    steps.push({
      id: "unconfirmed",
      count: summary.unconfirmed,
      text: `Check ${plural(summary.unconfirmed, "unconfirmed send")}`,
      detail: "Review the receipt before retrying.",
      action: "Check",
      to: applicationsViewHref({
        activity: "unconfirmed",
        layout: "list",
        sort: "recent",
      }),
    });
  }
  if (summary.readyToApply > 0)
    steps.push({
      id: "apply",
      count: summary.readyToApply,
      text: `Apply to ${plural(summary.readyToApply, "approved job")}`,
      action: "Apply",
      // The whole Approved tab: readyToApply also counts jobs approved again
      // after an Apply skip, which the approved_ready filter leaves out.
      to: shortlistedViewHref({ tab: "approved" }),
    });
  if (summary.jobs.found > 0)
    steps.push({
      id: "triage",
      count: summary.jobs.found,
      text: `Sort ${plural(summary.jobs.found, "found job")}`,
      ...(summary.foundToday > 0
        ? { detail: `${summary.foundToday.toLocaleString()} new today.` }
        : {}),
      action: "Sort",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    });
  return steps;
}

/**
 * Home: what to do next, what is coming up, and how the search is going.
 * Every number comes from one store read and follows the store's changes.
 */
export function HomeScreen() {
  const { summary, error, retry } = useHomeSummary();
  const needsYouCounts = useNeedsYouCounts();
  const liveNeedsYouBadge = useNeedsYouCount();
  const setupStatus =
    useLaunchReads().context?.profileSetupState?.status ?? null;
  const searchStatus = useSearchStatus();
  const aiAccount = useAiAccountNeeds();
  // On Frame 0 before `needs_you_counts` resolves, derive the same actionable
  // count from `summary` so Home never briefly omits or undercounts Needs you.
  const needsYouBadge =
    needsYouCounts !== null || !summary
      ? liveNeedsYouBadge
      : summary.needsYou.questions +
        (summary.needsYou.siteProfiles ?? 0) +
        summary.needsYou.signInSites +
        summary.needsYou.checks +
        summary.needsYou.applicationHandoffs +
        summary.applyWaiting.ready +
        (summary.unconfirmed ?? 0) +
        aiAccount.length;
  const navigate = useNavigate();
  const hasSentApplications = Boolean(
    summary &&
    ((summary.sentTotal ?? 0) > 0 ||
      summary.tracker.applied +
        summary.tracker.replied +
        summary.tracker.assessment +
        summary.tracker.interview +
        summary.tracker.offer +
        summary.tracker.rejected +
        summary.tracker.withdrawn +
        summary.tracker.no_reply >
        0),
  );
  const replyCheck = useReplyCheck(hasSentApplications);
  const shown = summary !== null;
  // Launch is measured to this mark: the first frame with Home's numbers.
  // Main holds its background services until then, so they never compete
  // with the first screen.
  useEffect(() => {
    if (shown && performance.getEntriesByName(HOME_SHOWN_MARK).length === 0) {
      performance.mark(HOME_SHOWN_MARK);
      markFirstScreenShown();
      window.nestor.firstScreenShown?.();
      const lastList = takeLaunchList();
      if (
        lastList &&
        (setupStatus === null || setupStatus === "completed") &&
        window.location.hash === "#/job-finder/home"
      )
        void navigate(lastList, { replace: true });
    }
  }, [shown, setupStatus, navigate]);

  if (!summary)
    return error ? (
      <section aria-label="Home" className="grid gap-4">
        <PageHeader
          description="Your next step, and how your search is going."
          title="Home"
        />
        <div
          className={cn(PANEL, "flex flex-wrap items-center gap-3")}
          role="alert"
        >
          <p className="min-w-0 flex-1 text-sm text-(--text-headline)">
            Home could not read your numbers.{" "}
            <span className="text-foreground-soft">{error}</span>
          </p>
          <Button onClick={retry} size="compact" variant="outline">
            Try again
          </Button>
        </div>
      </section>
    ) : (
      <HomeSkeleton />
    );

  const steps = nextSteps(summary, setupStatus, {
    aiAccount,
    search: searchStatus,
  });
  const setupDone = setupStatus === null || setupStatus === "completed";
  const week = summary.days.slice(-7).reduce((sum, day) => sum + day.sent, 0);
  const lastWeek = summary.days
    .slice(-14, -7)
    .reduce((sum, day) => sum + day.sent, 0);
  const sentRecently = sentInLastThirtyDays(summary.recent);
  const heardBack = answeredInLastThirtyDays(summary.recent);
  const matches = replyCheck.state.possibleMatches?.length ?? 0;
  if (matches)
    steps.unshift({
      id: "reply-matches",
      text: `Match ${matches === 1 ? "1 reply" : `${matches} replies`} to the right role`,
      action: "Match",
      to: `${JOB_FINDER_ROUTE_PATHS.applications}?review=replies`,
    });
  // An application in progress needs a next step even before the first
  // recorded send. Only the charts require activity in the displayed period.
  const hasApplications =
    summary.days.some((day) => day.sent > 0 || day.replies > 0) ||
    sentRecently > 0 ||
    Object.values(summary.tracker).some((count) => count > 0);

  const showHighlights =
    hasApplications && !summary.applyWorking && !summary.applyWaiting.parked;
  const highlights: { id: string; text: string; to: string }[] = [];
  if (showHighlights) {
    if (summary.followUpsDue)
      highlights.push({
        id: "follow-ups",
        text: `${plural(summary.followUpsDue, "follow-up")} due`,
        to: JOB_FINDER_ROUTE_PATHS.schedule,
      });
    if (summary.quietApplied)
      highlights.push({
        id: "quiet",
        text: `${plural(summary.quietApplied, "application")} with no news for ${TRACKER_QUIET_DAYS}+ days`,
        to: applicationsViewHref({
          quietForDays: TRACKER_QUIET_DAYS,
          sort: "applied",
        }),
      });
    if (summary.interviewsThisWeek)
      highlights.push({
        id: "interviews",
        text: `${plural(summary.interviewsThisWeek, "interview")} in the next 7 days`,
        to: JOB_FINDER_ROUTE_PATHS.schedule,
      });
  }

  return (
    <section aria-label="Home" className="grid min-w-0 gap-4">
      <PageHeader
        actions={
          setupDone ? (
            <>
              {hasSentApplications ? (
                <HintTip content="Check mailbox for employer replies">
                  <Button
                    aria-busy={replyCheck.isRunning || undefined}
                    data-check-replies
                    disabled={replyCheck.isRunning}
                    onClick={() => void replyCheck.checkReplies()}
                    size="toolbar"
                    variant="outline"
                  >
                    {replyCheck.isRunning ? (
                      <Loader2 aria-hidden className="animate-spin" />
                    ) : (
                      <MailCheck aria-hidden />
                    )}
                    {replyCheck.isRunning
                      ? "Checking replies…"
                      : "Check replies"}
                  </Button>
                </HintTip>
              ) : null}
              <Button
                onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.discovery)}
                size="toolbar"
                variant="outline"
              >
                Find jobs
              </Button>
            </>
          ) : null
        }
        description={
          showHighlights
            ? highlights.map(({ text }) => text).join(" · ") ||
              "No follow-ups due"
            : describeApply(summary, needsYouBadge)
        }
        descriptionNode={
          highlights.length ? (
            <span className="inline-flex flex-wrap items-baseline gap-x-2 tabular-nums">
              {highlights.map(({ id, text, to }, index) => (
                <Fragment key={id}>
                  {index > 0 ? <span aria-hidden="true">·</span> : null}
                  <Link
                    className="inline-flex min-h-6 items-center rounded-(--radius-small) underline decoration-current/35 underline-offset-2 transition-colors hover:text-foreground hover:decoration-current focus-ring"
                    to={to}
                  >
                    {text}
                  </Link>
                </Fragment>
              ))}
            </span>
          ) : undefined
        }
        title="Home"
      />
      {replyCheck.showNotice &&
      (!matches ||
        replyCheck.state.status === "failed" ||
        replyCheck.state.status === "unavailable") ? (
        <ReplyCheckNotice
          ambiguous={replyCheck.ambiguous}
          onDismiss={replyCheck.dismissNotice}
          onRetry={() => void replyCheck.checkReplies()}
          state={replyCheck.state}
        />
      ) : null}

      {hasApplications ? (
        <HomeDashboard
          heardBack={heardBack}
          needsYouBadge={needsYouBadge}
          lastWeek={lastWeek}
          navigate={(to) => void navigate(to)}
          sentRecently={sentRecently}
          steps={steps}
          summary={summary}
          week={week}
        />
      ) : (
        <FirstRunHome
          hasAiAccountNeed={aiAccount.length > 0}
          navigate={(to) => void navigate(to)}
          searchStatus={searchStatus}
          setupStatus={setupStatus}
          steps={steps}
          summary={summary}
        />
      )}
    </section>
  );
}

/**
 * What Apply is doing, by real state: "Apply is working on 1 application ·
 * 1 waiting on you · 2 ready to send". Applications waiting on the person
 * are never counted as Apply's work.
 */
export function describeApply(summary: HomeSummary, badgeCount = 0): string {
  const {
    needsYou: waiting,
    ready,
    parked = 0,
    resumeApproval = 0,
  } = summary.applyWaiting;
  const unconfirmed = summary.unconfirmed ?? 0;
  const needsYou = waiting - parked;
  const working = Math.max(
    0,
    summary.applyWorking - waiting - ready - resumeApproval,
  );
  // A count that leads the line names what it counts ("3 applications
  // waiting on you"): alone under the header's Needs you badge, a bare "3
  // waiting on you" read as a different number from the same thing.
  const count = (n: number, lead: boolean) =>
    lead ? plural(n, "application") : n.toLocaleString();
  const parts = [
    working > 0
      ? `Apply is working on ${plural(working, "application")}`
      : null,
    badgeCount > 0
      ? `${plural(badgeCount, "item")} waiting in Needs you`
      : null,
    needsYou > 0
      ? `${plural(needsYou, "paused application")}${badgeCount ? "" : " in Needs you"}`
      : null,
    ready > 0
      ? `${count(ready, working === 0 && needsYou === 0)} ready to send`
      : null,
    unconfirmed > 0
      ? `${unconfirmed.toLocaleString()} ${unconfirmed === 1 ? "send" : "sends"} to check`
      : null,
    resumeApproval > 0
      ? `${count(resumeApproval, working + needsYou + ready + unconfirmed === 0)} awaiting resume approval`
      : null,
    parked > 0
      ? `${count(parked, working + needsYou + ready + unconfirmed + resumeApproval === 0)} parked`
      : null,
  ].filter(Boolean);
  return parts.length > 0
    ? `${parts.join(" · ")}.`
    : "Your next step, and how your search is going.";
}

/** Home once something was sent: next up, coming up, the week, the charts. */
function HomeDashboard(props: {
  needsYouBadge: number;
  steps: NextStep[];
  summary: HomeSummary;
  navigate: (to: string) => void;
  week: number;
  lastWeek: number;
  sentRecently: number;
  heardBack: number;
}) {
  const { steps, summary, navigate, week, lastWeek, sentRecently, heardBack } =
    props;
  const order = [
    "ai-account",
    "setup",
    "needs-you-questions",
    "needs-you-sign-ins",
    "signed-out-boards",
    "needs-you-site-profiles",
    "needs-you-checks",
    "needs-you-application-handoffs",
    "needs-you-ready",
    "shortlisted-needs-approval",
    "reply-matches",
    "follow-ups",
    "unconfirmed",
    "quiet",
  ];
  const priority = (step: NextStep) => {
    const index = order.indexOf(step.id);
    return index < 0 ? order.length : index;
  };
  const queue = [...steps].sort((a, b) => priority(a) - priority(b));
  const { needsYouBadge } = props;
  return (
    <>
      <div className={cn(PANEL, "@container/home")}>
        <div className="grid min-w-0 gap-5 @2xl/home:grid-cols-2">
          <div className="grid min-w-0 content-start gap-3">
            <div
              role="group"
              aria-label="This week"
              className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs text-foreground-soft"
            >
              <div>
                <strong className="mr-1 text-(length:--text-heading-2) font-semibold tabular-nums text-(--text-headline)">
                  {week.toLocaleString()}
                </strong>
                sent in 7 days
              </div>
              <span>
                {week === lastWeek
                  ? "Same as last week"
                  : `${Math.abs(week - lastWeek).toLocaleString()} ${week > lastWeek ? "more" : "fewer"} than last week`}
              </span>
              {summary.sentTotal ? (
                <span>{summary.sentTotal.toLocaleString()} sent in all</span>
              ) : null}
              <span className="w-full text-(length:--text-small) leading-5">
                {sentRecently ? (
                  // Any answer counts here, rejections included; the
                  // pipeline's Heard back row is only the open replies.
                  // Named apart so the two never read as one number.
                  //
                  // The rate counts each application's recorded stage (a
                  // reply, assessment, interview, offer or rejection,
                  // however it was recorded); the chart below counts email
                  // replies by the day they arrived. "83% response rate"
                  // above "0 replies received" read as a contradiction, so
                  // the line says what it counts and, when no answer came
                  // by email in the chart's window, says that too.
                  // One window and one unit per sentence: of the applications
                  // sent in the last 30 days, how many have any answer
                  // recorded (a reply, assessment, interview, offer or
                  // rejection, from mail, a job board or by hand). The chart
                  // counts each logged reply on the day it arrived, and says
                  // so, so the two never read as the same number.
                  <>
                    <HintTip
                      content={`Of applications sent in the last ${HOME_RECENT_DAYS} days, the share with a recorded reply, assessment, interview, offer or rejection. Each application counts once.`}
                    >
                      <span
                        tabIndex={0}
                        className="rounded-(--radius-small) tabular-nums focus-ring"
                      >
                        <strong className="text-foreground">
                          {formatHomePercent(heardBack, sentRecently)}
                        </strong>{" "}
                        answered
                      </span>
                    </HintTip>{" "}
                    · {heardBack.toLocaleString()} of{" "}
                    {sentRecently.toLocaleString()}{" "}
                    {sentRecently === 1 ? "application" : "applications"} sent
                    in the last {HOME_RECENT_DAYS} days got a reply, interview
                    or rejection
                  </>
                ) : (
                  `No applications recorded as sent in the last ${HOME_RECENT_DAYS} days`
                )}
              </span>
            </div>
            {summary.days.some((day) => day.sent || day.replies) ? (
              <ActivityChart
                days={summary.days}
                sentInRecentWindow={sentRecently}
              />
            ) : null}
          </div>
          {sentRecently ? (
            <section
              aria-label="Where they stand"
              className="min-w-0 @2xl/home:border-l @2xl/home:border-(--surface-panel-border) @2xl/home:pl-5"
            >
              <StandingBar recent={summary.recent} />
            </section>
          ) : null}
        </div>
      </div>
      {/* Two columns only when each has real room: with the Assistant open
      at 1280px <main> narrows to ~800px, and the cards stack full width
      instead of a narrow strip beside empty space. */}
      <div className="@container/queues">
        <div className="grid min-w-0 items-start gap-4 @4xl/queues:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <section aria-labelledby="home-next" className={PANEL}>
            {(() => {
              // Keep genuine Needs you workbench items first and separate
              // advisory/other next actions below so the Needs you count
              // matches the header badge and never contradicts the rows listed.
              type QueueStep = (typeof queue)[number];
              const isNeedsYouStep = (step: QueueStep) =>
                step.id.startsWith("needs-you-") ||
                step.id === "unconfirmed" ||
                step.id === "ai-account";
              const needsYouSteps = queue.filter(isNeedsYouStep);
              const otherSteps = queue.filter((step) => !isNeedsYouStep(step));
              const orderedQueue = [...needsYouSteps, ...otherSteps];
              const needsYouApplications =
                Math.max(
                  0,
                  summary.applyWaiting.needsYou -
                    (summary.applyWaiting.parked ?? 0),
                ) +
                summary.applyWaiting.ready +
                (summary.unconfirmed ?? 0);
              const subtitleParts = [
                needsYouBadge > 0
                  ? needsYouApplications > needsYouBadge
                    ? `${plural(needsYouBadge, "item")} in Needs you (across ${plural(needsYouApplications, "application")})`
                    : `${plural(needsYouBadge, "item")} in Needs you`
                  : null,
                otherSteps.length > 0
                  ? needsYouBadge > 0
                    ? `${otherSteps.length.toLocaleString()} other ${otherSteps.length === 1 ? "step" : "steps"}`
                    : plural(otherSteps.length, "action")
                  : null,
              ].filter(Boolean);
              const renderStepRow = (step: QueueStep, index: number) => (
                <li
                  // The text and its action share line one and wrap apart
                  // before they ever touch; category links take their own
                  // full-width line under both, so no button overlaps
                  // another at any width (K2, S1).
                  className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-(--surface-panel-border) py-2.5 first:border-t-0"
                  data-count={step.count}
                  data-home-step-id={step.id}
                  key={step.id}
                >
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="break-words text-sm font-medium text-(--text-headline)">
                      {step.text}
                      {/* Their times have passed, often hours or days ago:
                          "Due", never "Due now". */}
                      {step.id === "follow-ups" ? (
                        <span className="ml-2 inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-foreground">
                          <WarningDot />
                          Due
                        </span>
                      ) : null}
                    </p>
                    {step.detail &&
                    !step.id.startsWith("needs-you-") &&
                    step.id !== "shortlisted-needs-approval" ? (
                      <p className="mt-0.5 break-words text-xs text-foreground-soft">
                        {step.detail}
                      </p>
                    ) : null}
                  </div>
                  {step.links && step.links.length > 0 ? (
                    <div className="order-last flex w-full min-w-0 flex-wrap items-center gap-2">
                      {step.links.map((link) => (
                        <Button
                          className="max-w-full min-w-0"
                          key={link.to}
                          onClick={() => navigate(link.to)}
                          size="compact"
                          title={link.label}
                          variant="outline"
                        >
                          <span className="truncate">{link.label}</span>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  <Button
                    className="ml-auto shrink-0"
                    onClick={() => navigate(step.to)}
                    size="compact"
                    variant={index === 0 ? "primary" : "outline"}
                  >
                    {step.action}
                    <ArrowRight aria-hidden />
                  </Button>
                </li>
              );
              return (
                <>
                  <h2
                    className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm font-semibold text-(--text-headline)"
                    id="home-next"
                  >
                    Next up
                    {subtitleParts.length > 0 ? (
                      <span
                        className="text-xs font-normal tabular-nums text-foreground-soft"
                        title="Needs you count matches the Needs you button; other actions are listed below."
                      >
                        {subtitleParts.join(" · ")}
                      </span>
                    ) : null}
                  </h2>
                  {orderedQueue.length === 0 ? (
                    <p className="py-2 text-sm text-foreground-soft">
                      Nothing is waiting on you.
                      {summary.resumes.writing > 0
                        ? ` ${plural(summary.resumes.writing, "resume")} being written.`
                        : ""}
                    </p>
                  ) : needsYouSteps.length > 0 && otherSteps.length > 0 ? (
                    <div className="grid min-w-0">
                      <ul className="grid min-w-0">
                        {needsYouSteps.map((step, index) =>
                          renderStepRow(step, index),
                        )}
                      </ul>
                      {otherSteps.length > 3 ? (
                        <div className="mt-2 border-t border-(--surface-panel-border) pt-2">
                          <Disclosure
                            summary={`Also worth checking (${otherSteps.length.toLocaleString()})`}
                          >
                            <ul className="grid min-w-0">
                              {otherSteps.map((step, index) =>
                                renderStepRow(
                                  step,
                                  needsYouSteps.length + index,
                                ),
                              )}
                            </ul>
                          </Disclosure>
                        </div>
                      ) : (
                        <>
                          <p className="mt-2 border-t border-(--surface-panel-border) pt-2.5 pb-0.5 text-xs font-medium text-foreground-muted">
                            Also worth checking
                          </p>
                          <ul className="grid min-w-0">
                            {otherSteps.map((step, index) =>
                              renderStepRow(step, needsYouSteps.length + index),
                            )}
                          </ul>
                        </>
                      )}
                    </div>
                  ) : (
                    <ul className="grid min-w-0">
                      {orderedQueue.map((step, index) =>
                        renderStepRow(step, index),
                      )}
                    </ul>
                  )}
                </>
              );
            })()}
          </section>

          <div className="grid min-w-0 gap-4">
            <RecentUpdates
              changes={summary.recentChanges ?? []}
              navigate={navigate}
            />
            <section aria-labelledby="home-upcoming" className={PANEL}>
              <UpcomingHeader
                awaitingOutcome={
                  summary.upcoming.filter(
                    (item) => Date.parse(item.at) < Date.now(),
                  ).length
                }
                interviews={summary.interviewsThisWeek}
              />
              {summary.upcoming.length === 0 ? (
                <div className="grid gap-1 py-2">
                  <p className="text-sm text-foreground-soft">
                    No interviews, assessments or reminders in the next 7 days.
                  </p>
                  {(summary.undatedScheduleCount ?? 0) > 0 ? (
                    <p
                      className="flex min-w-0 items-baseline gap-2 text-sm text-foreground"
                      data-home-undated-schedule
                    >
                      <span className="min-w-0">
                        {`${(summary.undatedScheduleCount ?? 0).toLocaleString()} active ${
                          summary.undatedScheduleCount === 1
                            ? "role needs"
                            : "roles need"
                        } a date`}
                      </span>
                      <Link
                        className="inline-flex min-h-6 shrink-0 items-center rounded-(--radius-small) text-(length:--text-small) font-medium text-primary hover:underline focus-ring"
                        to={JOB_FINDER_ROUTE_PATHS.schedule}
                      >
                        Set dates
                      </Link>
                    </p>
                  ) : null}
                </div>
              ) : (
                <ul className="grid min-w-0">
                  {summary.upcoming.map((item) => (
                    <UpcomingItem
                      item={item}
                      key={`${item.jobId}:${item.at}:${item.what}`}
                      onOpen={() =>
                        navigate(
                          `${JOB_FINDER_ROUTE_PATHS.applications}?jobId=${item.jobId}`,
                        )
                      }
                    />
                  ))}
                </ul>
              )}
              {(summary.upcomingTotal ?? 0) > summary.upcoming.length ? (
                <Button
                  className="mt-1"
                  onClick={() => navigate(JOB_FINDER_ROUTE_PATHS.schedule)}
                  size="compact"
                  variant="ghost"
                >
                  {`${((summary.upcomingTotal ?? 0) - summary.upcoming.length).toLocaleString()} more coming up`}
                  <ArrowRight aria-hidden />
                </Button>
              ) : null}
            </section>
          </div>
        </div>
      </div>
    </>
  );
}

/** The path to a first application, in order, with where the person is on it. */
export function firstRunPath(
  summary: HomeSummary,
  setupStatus: ProfileSetupStatus | null,
  searchStatus:
    | (Pick<JobSearchStatus, "search" | "parked"> &
        Partial<Pick<JobSearchStatus, "progress">>)
    | null = null,
): {
  id: string;
  text: string;
  detail: string;
  done: boolean;
  warning?: boolean;
}[] {
  const paused = pausedSearch(searchStatus);
  const searching = searchStatus?.search?.state === "running";
  const stopped = paused ? null : stoppedSearch(searchStatus);
  const searched =
    summary.jobs.found +
      summary.jobs.hidden +
      summary.jobs.shortlisted +
      summary.jobs.resume +
      summary.jobs.applied >
    0;
  const shortlisted =
    summary.jobs.shortlisted + summary.jobs.resume + summary.jobs.applied > 0;
  return [
    {
      id: "profile",
      text: "Set up your profile",
      detail: "From your resume, in five short steps.",
      done: setupStatus === null || setupStatus === "completed",
    },
    {
      id: "search",
      text: "Search your job sites",
      // The search line says a running, paused, or stopped search.
      detail: paused
        ? `Paused: ${paused.reason}.`
        : searching
          ? "Searching now. Every job found is checked for fit."
          : stopped
            ? stopped.sourcesFailed > 0
              ? `Stopped with ${plural(stopped.sourcesFailed, "failed site")} and ${plural(stopped.unfinished, "site")} left to search. Open Find jobs to retry.`
              : `Stopped with ${plural(stopped.unfinished, "site")} left to search. Open Find jobs to continue.`
            : "Every job found is checked for fit.",
      done: searched && !paused && !searching && !stopped,
      ...(paused || stopped ? { warning: true } : {}),
    },
    {
      id: "shortlist",
      text: "Shortlist and approve a resume",
      detail: "Each shortlisted job gets a resume written for it.",
      done: shortlisted && summary.jobs.resume + summary.jobs.applied > 0,
    },
    {
      id: "apply",
      text: "Apply",
      // Fill in for me is the default; Send for me is a Settings choice.
      detail:
        "Apply fills in the form, and sends it only if you let it in Settings.",
      done: false,
    },
  ];
}

/**
 * Home before anything was sent: no dashboard of zeros. The one next step
 * leads, large, with the path to a first application beneath it and where
 * the person is on it; the numbers and charts arrive with the first
 * application.
 */
function FirstRunHome(props: {
  hasAiAccountNeed: boolean;
  steps: NextStep[];
  summary: HomeSummary;
  searchStatus: Pick<JobSearchStatus, "search" | "parked"> | null;
  setupStatus: ProfileSetupStatus | null;
  navigate: (to: string) => void;
}) {
  const next = props.steps[0] ?? null;
  const later = props.steps.slice(1);
  const path = firstRunPath(
    props.summary,
    props.setupStatus,
    props.searchStatus,
  );
  const current = path.findIndex((step) => !step.done);
  // The next step is the path's current one ("Set up your profile" in Next
  // up and again as step 1): say it once, in the path, with its action.
  const nextInPath =
    next !== null && current >= 0 && path[current]?.text === next.text;
  return (
    // The same frame as the Home it grows into: the path where Next up
    // will be, Coming up beside it, and the week's four numbers under them,
    // waiting ("–") for the first application. The first screen reads as
    // one composed page, not one card in a corner.
    // Container queries, not viewport ones: the Assistant drawer narrows
    // <main> at the same window width.
    <div className="@container/firstrun grid min-w-0 gap-4" data-home-first-run>
      {props.hasAiAccountNeed ? null : (
        <AiConnectionStatus
          onOpenSettings={() => props.navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          surface="home"
        />
      )}
      <div className="grid min-w-0 items-start gap-4 @4xl/firstrun:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <div className="grid min-w-0 gap-4">
          {nextInPath && later.length === 0 ? null : (
            <section aria-labelledby="home-next" className={cn(PANEL, "p-6")}>
              <h2
                className="text-xs font-medium text-foreground-soft"
                id="home-next"
              >
                {nextInPath ? "Also waiting" : "Next up"}
              </h2>
              {nextInPath ? null : next ? (
                <div
                  className="mt-2 flex min-w-0 flex-wrap items-end justify-between gap-4"
                  data-count={next.count}
                  data-home-step-id={next.id}
                >
                  <div className="grid min-w-0 gap-1">
                    <p className="font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
                      {next.text}
                    </p>
                    {next.detail ? (
                      <p className="text-sm text-foreground-soft">
                        {next.detail}
                      </p>
                    ) : null}
                    {next.links && next.links.length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {next.links.map((link) => (
                          <Button
                            key={link.to}
                            onClick={() => props.navigate(link.to)}
                            size="compact"
                            variant="outline"
                          >
                            {link.label}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <Button onClick={() => props.navigate(next.to)}>
                    {next.action}
                    <ArrowRight aria-hidden />
                  </Button>
                </div>
              ) : (
                <p className="mt-2 text-sm text-foreground-soft">
                  Nothing is waiting on you.
                </p>
              )}
              {later.length > 0 ? (
                <ul className="mt-4 grid border-t border-(--surface-panel-border) pt-2">
                  {later.map((step) => (
                    <li
                      className="flex min-w-0 items-center justify-between gap-3 py-2"
                      data-count={step.count}
                      data-home-step-id={step.id}
                      key={step.id}
                    >
                      <div className="min-w-0">
                        <p className="text-sm text-(--text-headline)">
                          {step.text}
                        </p>
                        {step.detail ? (
                          <p className="mt-0.5 text-xs text-foreground-soft">
                            {step.detail}
                          </p>
                        ) : null}
                        {step.links && step.links.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {step.links.map((link) => (
                              <Button
                                key={link.to}
                                onClick={() => props.navigate(link.to)}
                                size="compact"
                                variant="outline"
                              >
                                {link.label}
                              </Button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <Button
                        onClick={() => props.navigate(step.to)}
                        size="compact"
                        variant="outline"
                      >
                        {step.action}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          )}
          <section aria-labelledby="home-path" className={PANEL}>
            <h2
              className="mb-3 text-sm font-semibold text-(--text-headline)"
              id="home-path"
            >
              Your first application
            </h2>
            <ol className="grid gap-3">
              {path.map((step, index) => (
                <li
                  aria-current={index === current ? "step" : undefined}
                  className="flex min-w-0 items-start gap-3"
                  data-home-path-step={
                    step.done ? "done" : index === current ? "current" : "later"
                  }
                  key={step.id}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums",
                      step.done
                        ? "border-transparent bg-primary-fill text-primary-fill-foreground"
                        : index === current
                          ? "border-primary text-primary"
                          : "border-(--surface-panel-border) text-foreground-muted",
                    )}
                  >
                    {step.done ? <Check className="size-3" /> : index + 1}
                  </span>
                  <span className="grid min-w-0">
                    <span
                      className={cn(
                        "text-sm",
                        index === current
                          ? "font-medium text-(--text-headline)"
                          : "text-foreground-soft",
                      )}
                    >
                      {step.text}
                      <span className="sr-only">
                        {step.done
                          ? " (done)"
                          : index === current
                            ? " (next)"
                            : ""}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "text-xs",
                        step.warning
                          ? "flex items-start gap-1.5 text-foreground"
                          : "text-foreground-soft",
                      )}
                    >
                      {step.warning ? <WarningDot /> : null}
                      <span className="min-w-0">{step.detail}</span>
                    </span>
                  </span>
                  {nextInPath && index === current && next ? (
                    <Button
                      className="ml-auto shrink-0 self-center"
                      onClick={() => props.navigate(next.to)}
                    >
                      {next.action}
                      <ArrowRight aria-hidden />
                    </Button>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        </div>
        <section aria-labelledby="home-upcoming" className={PANEL}>
          <UpcomingHeader />
          <p className="py-2 text-sm text-foreground-soft">
            Interviews, assessments and reminders show here once you apply.
          </p>
        </section>
      </div>
      {/* One calm line instead of four empty "–" tiles and a note saying
          they are empty: the numbers arrive with the first application. */}
      <section
        aria-label="Your numbers"
        className={cn(
          PANEL,
          "flex min-w-0 items-start gap-3 text-sm text-foreground-soft",
        )}
      >
        <ChartColumn aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0">
          After your first application, this shows what you sent this week, how
          many employers answered, and your assessments, interviews and offers.
        </p>
      </section>
    </div>
  );
}

/** A skeleton line one text line tall, for the blocks below. */
/** The calm warning mark (C2): a 6px dot beside neutral text, never amber copy. */
function WarningDot() {
  return (
    <span aria-hidden className="flex h-lh shrink-0 items-center">
      <span className="size-1.5 rounded-full bg-(--warning-text)" />
    </span>
  );
}

function Bar(props: { className: string }) {
  return <span className={cn("skeleton block", props.className)} />;
}

/**
 * Home while its numbers load: every block the loaded Home has, the same
 * size and in the same place (next up, coming up, four tiles, two charts),
 * so nothing moves when the numbers land.
 */
function HomeSkeleton() {
  return (
    <section
      aria-busy="true"
      aria-label="Home"
      className="grid min-w-0 gap-4"
      data-home-skeleton
    >
      <PageHeader
        description="Your next step, and how your search is going."
        title="Home"
      />
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        {[3, 2].map((rows, panel) => (
          <div className={PANEL} key={panel}>
            <div className="mb-2 flex h-5 items-center">
              <Bar className="h-3 w-20" />
            </div>
            {Array.from({ length: rows }, (_, row) => (
              <div
                className="flex min-h-14 items-center justify-between gap-3 border-t border-(--surface-panel-border) py-2.5 first:border-t-0"
                key={row}
              >
                <div className="grid flex-1 gap-1.5">
                  <Bar className={row % 2 ? "h-3 w-2/5" : "h-3 w-3/5"} />
                  <Bar className="h-2.5 w-1/4" />
                </div>
                {panel === 0 ? <Bar className="h-8 w-20" /> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div
        className={cn(PANEL, "grid min-w-0 p-0 sm:grid-cols-2 xl:grid-cols-4")}
      >
        {[0, 1, 2, 3].map((tile) => (
          <div
            className="grid content-start gap-1 border-(--surface-panel-border) px-4 py-3 not-first:border-t sm:nth-2:border-t-0 sm:even:border-l xl:not-first:border-t-0 xl:not-first:border-l"
            key={tile}
          >
            <span className="flex h-4 items-center">
              <Bar className="h-2.5 w-24" />
            </span>
            <span className="flex h-7 items-center">
              <Bar className="h-5 w-10" />
            </span>
            <span className="flex h-4 items-center">
              <Bar className="h-2.5 w-32" />
            </span>
          </div>
        ))}
      </div>
      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
        <div className={cn(PANEL, "grid content-start gap-3")}>
          <Bar className="h-3 w-28" />
          <Bar className="h-40 w-full" />
          <Bar className="h-12 w-full" />
        </div>
        <div className={cn(PANEL, "grid content-start gap-3")}>
          <Bar className="h-3 w-28" />
          <Bar className="h-6 w-full" />
          {[0, 1, 2, 3].map((row) => (
            <Bar className="h-3 w-full" key={row} />
          ))}
        </div>
      </div>
    </section>
  );
}

function UpcomingHeader({
  interviews = 0,
  awaitingOutcome = 0,
}: {
  interviews?: number;
  awaitingOutcome?: number;
}) {
  return (
    <div className="mb-2 flex items-start gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <h2
          className="inline-flex min-h-6 items-center text-sm font-semibold text-(--text-headline)"
          id="home-upcoming"
        >
          Coming up
        </h2>
        {interviews > 0 ? (
          <Link
            className="inline-flex min-h-6 items-center rounded-(--radius-small) text-(length:--text-small) tabular-nums text-foreground-soft hover:underline focus-ring"
            to={JOB_FINDER_ROUTE_PATHS.schedule}
          >
            {plural(interviews, "interview")} this week
          </Link>
        ) : null}
        {awaitingOutcome > 0 ? (
          <Link
            className="inline-flex min-h-6 items-center rounded-(--radius-small) bg-(--surface-panel) px-1.5 text-(length:--text-small) tabular-nums text-foreground-soft hover:text-foreground hover:underline focus-ring"
            to={JOB_FINDER_ROUTE_PATHS.schedule}
          >
            {awaitingOutcome.toLocaleString()} awaiting outcome
          </Link>
        ) : null}
      </div>
      <Button asChild className="ml-auto" size="xs" variant="ghost">
        <Link to={JOB_FINDER_ROUTE_PATHS.schedule}>
          View schedule
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    </div>
  );
}

const UPCOMING_ICONS = {
  interview: MessagesSquare,
  assessment: ClipboardList,
  reminder: CalendarClock,
};

function UpcomingItem(props: { item: HomeUpcoming; onOpen: () => void }) {
  const { item } = props;
  const at = new Date(item.at);
  const now = Date.now();
  const due = { kind: item.kind };
  const day =
    item.dueAtPrecision === "day"
      ? describeDueDateOnly(item.at, now, due)
      : null;
  const passed = day?.overdue ?? isDuePassed(item.at, now, due);
  // An interview that already happened awaits its outcome, calmly, as
  // Schedule shows it; only a passed deadline or reminder carries the dot.
  const overdue = passed && item.kind !== "interview";
  const Icon = UPCOMING_ICONS[item.kind];
  return (
    <li className="min-w-0 border-t border-(--surface-panel-border) first:border-t-0">
      <button
        className="flex w-full min-w-0 items-start gap-3 rounded-(--radius-small) px-1 py-2 text-left outline-none hover:bg-secondary/40 focus-ring"
        onClick={props.onOpen}
        type="button"
      >
        <Icon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-foreground-soft"
        />
        <span className="grid min-w-0 flex-1">
          <span
            className="line-clamp-2 wrap-anywhere text-(length:--text-item) font-medium text-(--text-headline)"
            title={item.what}
          >
            {item.what}
          </span>
          <span
            className="truncate text-(length:--text-small) text-foreground-soft"
            title={`${item.company} · ${item.title}`}
          >
            {item.company} · {item.title}
          </span>
        </span>
        <time
          className="grid shrink-0 justify-items-end text-(length:--text-small) tabular-nums"
          data-upcoming-when
          dateTime={day?.date ?? item.at}
          title={day ? formatDate(at) : formatDateTime(at)}
        >
          <span
            className={cn(
              overdue
                ? "inline-flex items-center gap-1.5 font-semibold text-foreground"
                : "font-medium text-(--text-headline)",
            )}
          >
            {overdue ? <WarningDot /> : null}
            {day?.label ?? describeDue(item.at, now, due)}
          </span>
          {!day ? (
            <span className="text-foreground-soft">
              {describeDueTime(item.at, now, due)}
            </span>
          ) : null}
        </time>
      </button>
    </li>
  );
}
