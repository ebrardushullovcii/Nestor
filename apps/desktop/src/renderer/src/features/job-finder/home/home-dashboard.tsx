import { HOME_RECENT_DAYS, type HomeSummary } from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { ActivityChart } from "./home-charts";
import { formatHomePercent } from "./home-percent";
import { StandingBar } from "./home-standing-chart";
import { RecentUpdates } from "./recent-updates";

import { HomeDashboardQueue } from "./home-dashboard-queue";
import type { NextStep } from "./home-next-step";
import { PANEL } from "./home-panel";
import { HomeUpcomingPanel } from "./home-upcoming";

export function HomeDashboard(props: {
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

  return (
    <>
      <HomeApplicationActivity
        summary={summary}
        recent={{ week, lastWeek, sentRecently, heardBack }}
      />
      {/* Two columns only when each has real room: with the Assistant open
      at 1280px <main> narrows to ~800px, and the cards stack full width
      instead of a narrow strip beside empty space. */}
      <div className="@container/queues">
        <div className="grid min-w-0 items-start gap-4 @4xl/queues:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <HomeDashboardQueue
            summary={summary}
            steps={steps}
            needsYouBadge={props.needsYouBadge}
            navigate={navigate}
          />
          <div className="grid min-w-0 gap-4">
            <RecentUpdates
              changes={summary.recentChanges ?? []}
              navigate={navigate}
            />

            <HomeUpcomingPanel summary={summary} navigate={navigate} />
          </div>
        </div>
      </div>
    </>
  );
}

function HomeApplicationActivity({
  summary,
  recent,
}: {
  summary: HomeSummary;
  recent: {
    week: number;
    lastWeek: number;
    sentRecently: number;
    heardBack: number;
  };
}) {
  const { week, lastWeek, sentRecently, heardBack } = recent;
  return (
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
            {summary.applications.sentInAll ? (
              <span>
                {summary.applications.sentInAll.toLocaleString()} sent in all
              </span>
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
                  {sentRecently === 1 ? "application" : "applications"} sent in
                  the last {HOME_RECENT_DAYS} days got a reply, interview or
                  rejection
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
  );
}
