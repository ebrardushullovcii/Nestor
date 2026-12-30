import type { HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { takeLaunchList } from "../lists/use-list-continuity";
import { ReplyCheckNotice } from "../replies/reply-check-notice";
import { useReplyCheck } from "../replies/use-reply-check";
import { markFirstScreenShown } from "../shared/after-first-screen";
import {
  answeredInLastThirtyDays,
  sentInLastThirtyDays,
} from "../shared/home-sent";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/job-finder-route-hrefs";
import { useLaunchReads } from "../shared/launch-reads";
import { PageHeader } from "../shared/page-header";
import { useAiAccountNeeds } from "../shared/use-ai-account-needs";
import {
  useNeedsYouCount,
  useNeedsYouCounts,
} from "../shared/use-needs-you-count";
import { useSearchStatus } from "../shared/use-search-status";
import { useHomeSummary } from "./use-home-summary";

import { HomeDashboard } from "./home-dashboard";
import { FirstRunHome } from "./home-first-run";
import { HomeHeader, homeHeaderStatus } from "./home-header";
import { nextSteps } from "./home-next-steps";
import { PANEL } from "./home-panel";
import { HomeSkeleton } from "./home-skeleton";

const HOME_SHOWN_MARK = "job-finder:home:numbers-shown";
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
  // On Frame 0 before `needs_you_counts` resolves, the summary carries the
  // badge's own number, so Home never briefly omits or miscounts Needs you.
  const needsYouBadge =
    needsYouCounts !== null || !summary
      ? liveNeedsYouBadge
      : summary.needsYou.total + aiAccount.length;
  const navigate = useNavigate();
  const hasSentApplications = hasSentHistory(summary);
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
      <HomeReadError error={error} retry={retry} />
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

  const header = homeHeaderStatus(summary, hasApplications, needsYouBadge);
  return (
    <section aria-label="Home" className="grid min-w-0 gap-4">
      <HomeHeader
        setupDone={setupDone}
        hasSentApplications={hasSentApplications}
        replyCheck={replyCheck}
        status={header}
        navigate={(to) => void navigate(to)}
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

function HomeReadError({ error, retry }: { error: string; retry: () => void }) {
  return (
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
  );
}

function hasSentHistory(summary: HomeSummary | null) {
  return Boolean(
    summary &&
    (summary.applications.sentInAll > 0 ||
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
}
