import type { HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { takeLaunchList } from "../lists/windowing/use-list-continuity";
import { ReplyCheckNotice } from "../replies/reply-check-notice";
import { useReplyCheck } from "../replies/use-reply-check";
import { markFirstScreenShown } from "../shared/layout/after-first-screen";
import {
  answeredInLastThirtyDays,
  sentInLastThirtyDays,
} from "../shared/home-sent";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";
import { useLaunchReads } from "../shared/launch-reads";
import { PageHeader } from "../shared/layout/page-header";
import { useAiAccountNeeds } from "../shared/notices/use-ai-account-needs";
import { useSearchStatus } from "../shared/notices/use-search-status";
import { useHomeSummary } from "./use-home-summary";

import { FirstRunHome } from "./home-first-run";
import { HomeHeader } from "./home-header";
import { nextSteps } from "./queue/home-next-steps";
import { PANEL } from "./home-panel";
import { HomeSkeleton } from "./home-skeleton";
import { HomeDashboardQueue } from "./queue/home-dashboard-queue";
import type { NextStep } from "./queue/home-next-step";
import { HomeProgress } from "./progress/home-progress";
import { HomeUpcomingPanel } from "./queue/home-upcoming";
import { RecentUpdates } from "./progress/recent-updates";

const HOME_SHOWN_MARK = "job-finder:home:numbers-shown";
/**
 * Home: what to do next, what is coming up, and how the search is going.
 * Every number comes from one store read and follows the store's changes.
 */
export function HomeScreen() {
  const { summary, error, retry } = useHomeSummary();
  const setupStatus =
    useLaunchReads().context?.profileSetupState?.status ?? null;
  const searchStatus = useSearchStatus();
  const aiAccount = useAiAccountNeeds();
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

  return (
    <section aria-label="Home" className="grid min-w-0 gap-4">
      <HomeHeader
        setupDone={setupDone}
        hasSentApplications={hasSentApplications}
        replyCheck={replyCheck}
        summary={summary}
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
          lastWeek={lastWeek}
          navigate={(to, state) => void navigate(to, { state })}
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
        descriptionHidden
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
        <Button onClick={retry} size="compact" variant="soft">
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

/** What to do next beside what is coming up, then how the search is going. */
function HomeDashboard(props: {
  steps: NextStep[];
  summary: HomeSummary;
  navigate: (to: string, state?: unknown) => void;
  week: number;
  lastWeek: number;
  sentRecently: number;
  heardBack: number;
}) {
  const { steps, summary, navigate, week, lastWeek, sentRecently, heardBack } =
    props;

  return (
    <>
      {/* Two columns only when each has real room: with the Assistant open
      at 1280px <main> narrows to ~800px, and the cards stack full width
      instead of a narrow strip beside empty space. */}
      <div className="@container/queues">
        <div className="grid min-w-0 gap-4 @4xl/queues:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <HomeDashboardQueue
            navigate={navigate}
            steps={steps}
            summary={summary}
          />
          <div className="flex min-w-0 flex-col gap-4">
            <HomeUpcomingPanel navigate={navigate} summary={summary} />
            <RecentUpdates changes={summary.recentChanges ?? []} />
          </div>
        </div>
      </div>
      <HomeProgress
        recent={{ week, lastWeek, sentRecently, heardBack }}
        summary={summary}
      />
    </>
  );
}
