import {
  TRACKER_QUIET_DAYS,
  type AiAccountNeed,
  type HomeSummary,
  type JobSearchStatus,
  type ProfileSetupStatus,
} from "@nestor/contracts";
import { plural } from "../../lists";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import { pausedSearch, stoppedSearch } from "../../shared/notices/paused-search";
import {
  applicationsViewHref,
  NEEDS_YOU_PATH,
  SETUP_PATH,
  shortlistedViewHref,
} from "./home-destinations";
import type { NextStep } from "./home-next-step";
import { appendShortlistedSteps } from "./home-shortlisted-steps";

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
  appendSetupAndSearchSteps(steps, setupStatus, live);
  appendNeedsYouSteps(steps, summary);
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
  const unconfirmed = summary.applications.lanes.unconfirmed;
  if (unconfirmed) {
    // The sends only the person can settle, wherever their jobs sit. The
    // link opens exactly these applications: the same lane, counted once.
    steps.push({
      id: "unconfirmed",
      count: unconfirmed,
      text: `Check ${plural(unconfirmed, "send")} we can’t confirm`,
      detail:
        unconfirmed === 1
          ? "See if it arrived before trying again"
          : "See if they arrived before trying again",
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
      // Exactly the jobs counted: what "Apply to all" takes now, which
      // leaves out a send still to check and an employer Needs you holds.
      to: shortlistedViewHref({
        tab: "approved",
        shortlistStatus: "apply_now",
      }),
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

function appendSetupAndSearchSteps(
  steps: NextStep[],
  setupStatus: ProfileSetupStatus | null,
  live: NonNullable<Parameters<typeof nextSteps>[2]>,
) {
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
  appendInterruptedSearchSteps(steps, live.search, Boolean(paused));
}
function appendNeedsYouSteps(steps: NextStep[], summary: HomeSummary) {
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
      text: `Answer ${plural(questions, "question")}`,
      detail: "So your paused applications can go on",
      action: "Answer",
      // The Workbench shows these as cards; All items lists every raw item.
      to: NEEDS_YOU_PATH,
    });
  if (signIns > 0)
    steps.push({
      id: "needs-you-sign-ins",
      count: signIns,
      text: `Sign in to ${plural(signInSites, "job site")}`,
      detail:
        signInSites === signIns
          ? "Searching or applying there waits until you do"
          : `${plural(signIns, "thing")} ${signIns === 1 ? "is" : "are"} waiting for ${signInSites === 1 ? "it" : "them"}`,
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
      detail: "See which details or sign-ins are still needed",
      action: "Open Needs you",
      to: NEEDS_YOU_PATH,
    });
  if (checks > 0)
    steps.push({
      id: "needs-you-checks",
      count: checks,
      text: `Pass ${plural(checks, "site check")}`,
      detail:
        checks === 1
          ? "The site wants to see a person"
          : "The sites want to see a person",
      action: "Open",
      to: NEEDS_YOU_PATH,
    });
  if (applicationHandoffs > 0)
    steps.push({
      id: "needs-you-application-handoffs",
      count: applicationHandoffs,
      text: `Finish ${plural(applicationHandoffs, "application")} in your browser`,
      detail: "Your saved answers and résumé are in Needs you",
      action: "Open",
      to: NEEDS_YOU_PATH,
    });
  // Filled-in forms waiting for Send count on the Needs you badge too: say
  // so here, so this list never reads "Nothing is waiting on you" under it.
  const readyToSend = summary.applications.lanes.ready;
  if (readyToSend > 0)
    steps.push({
      id: "needs-you-ready",
      count: readyToSend,
      text: `Send ${plural(readyToSend, "filled-in application")}`,
      detail:
        readyToSend === 1
          ? "Read it over, then send"
          : "Read them over, then send",
      action: "Review",
      to: `${NEEDS_YOU_PATH}?group=ready`,
    });
}

function appendInterruptedSearchSteps(
  steps: NextStep[],
  search: NonNullable<Parameters<typeof nextSteps>[2]>["search"],
  paused: boolean,
) {
  const stopped = paused ? null : stoppedSearch(search);
  const pendingFit =
    !paused &&
    search?.search?.state !== "running" &&
    search?.fitRunning === false &&
    !search?.fitWaitingOnApply
      ? (search.fitChecking ?? 0)
      : 0;
  if (stopped) appendStoppedSearchStep(steps, stopped, pendingFit);
  else if (pendingFit > 0)
    steps.push({
      id: "fit-pending",
      text: `${plural(pendingFit, "found job")} still ${pendingFit === 1 ? "needs" : "need"} a fit score`,
      detail:
        "Saved listings are kept. Open Find jobs to judge fit without reading sites again.",
      action: "Open Find jobs",
      to: JOB_FINDER_ROUTE_PATHS.discovery,
    });
}

function appendStoppedSearchStep(
  steps: NextStep[],
  stopped: NonNullable<ReturnType<typeof stoppedSearch>>,
  pendingFit: number,
) {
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
}
