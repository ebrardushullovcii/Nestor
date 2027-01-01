import type { HomeSummary } from "@nestor/contracts";

import { HomeDashboardQueue } from "./queue/home-dashboard-queue";
import type { NextStep } from "./queue/home-next-step";
import { HomeProgress } from "./progress/home-progress";
import { HomeUpcomingPanel } from "./queue/home-upcoming";
import { RecentUpdates } from "./progress/recent-updates";

/** What to do next beside what is coming up, then how the search is going. */
export function HomeDashboard(props: {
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
