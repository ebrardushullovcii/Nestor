import { HOME_RECENT_DAYS, type HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import { ActivityChart } from "./home-charts";
import { PANEL, PANEL_SUBTITLE, PANEL_TITLE } from "../home-panel";
import { formatHomePercent } from "./home-percent";
import { StandingBar } from "./home-standing-chart";

const CHARTS_KEY = "nestor:home:charts";

/** Whether the person left the charts open; closed until they open them. */
function useChartsOpen() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(CHARTS_KEY) === "1";
    } catch {
      return false;
    }
  });
  return {
    open,
    toggle: () => {
      setOpen(!open);
      try {
        localStorage.setItem(CHARTS_KEY, open ? "0" : "1");
      } catch {
        // Without storage they start closed next time.
      }
    },
  };
}

/** How the search is going: two figures and a bar, the charts one click away. */
export function HomeProgress({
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
  const chartsId = useId();
  const charts = useChartsOpen();
  const { week, sentRecently, heardBack } = recent;
  const hasCharts = summary.days.some((day) => day.sent || day.replies);
  const open = hasCharts && charts.open;
  return (
    <section
      aria-labelledby="home-progress"
      className={cn(PANEL, "@container/home")}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
          <h2 className={PANEL_TITLE} id="home-progress">
            How it’s going
          </h2>
          <span className={PANEL_SUBTITLE}>last {HOME_RECENT_DAYS} days</span>
        </div>
        {hasCharts ? (
          <Button
            aria-controls={chartsId}
            aria-expanded={open}
            className="-my-1.5 -mr-2 px-2 text-(--link) has-[>svg]:px-2"
            onClick={charts.toggle}
            size="compact"
            variant="ghost"
          >
            {open ? "Hide charts" : "Show charts"}
            <ChevronDown aria-hidden className={cn(open && "rotate-180")} />
          </Button>
        ) : null}
      </div>
      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-8 gap-y-3">
        <Figure hint="Sent in the last 7 days" value={week.toLocaleString()}>
          sent this week
        </Figure>
        {sentRecently ? (
          <>
            {/* Any answer counts here, rejections included; the bar's
                "heard back" is only the replies with an open next step. */}
            <Figure
              hint={`Of applications sent in the last ${HOME_RECENT_DAYS} days, the ones with a recorded reply, assessment, interview, offer or rejection. Each application counts once.`}
              value={`${heardBack.toLocaleString()} of ${sentRecently.toLocaleString()}`}
            >
              got an answer
            </Figure>
            <div className="min-w-0 flex-1 basis-96">
              <StandingBar recent={summary.recent} shares={open} />
            </div>
          </>
        ) : (
          <p className={PANEL_SUBTITLE}>
            Nothing recorded as sent in the last {HOME_RECENT_DAYS} days
          </p>
        )}
      </div>
      {open ? (
        <div
          className="mt-5 grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
          id={chartsId}
        >
          <p className="text-(length:--text-small) tabular-nums text-foreground-soft">
            {progressDetails(summary, recent)}
          </p>
          <ActivityChart
            days={summary.days}
            sentInRecentWindow={sentRecently}
          />
        </div>
      ) : null}
    </section>
  );
}

function progressDetails(
  summary: HomeSummary,
  recent: {
    week: number;
    lastWeek: number;
    sentRecently: number;
    heardBack: number;
  },
) {
  const { week, lastWeek, sentRecently, heardBack } = recent;
  const { sentInAll } = summary.applications;
  return [
    week === lastWeek
      ? "Same as last week"
      : `${Math.abs(week - lastWeek).toLocaleString()} ${week > lastWeek ? "more" : "fewer"} than last week`,
    sentRecently
      ? `${formatHomePercent(heardBack, sentRecently)} answered`
      : null,
    sentInAll ? `${sentInAll.toLocaleString()} sent in all` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function Figure(props: { value: string; hint: string; children: string }) {
  return (
    <HintTip content={props.hint}>
      <p
        className="rounded-(--radius-small) text-(length:--text-small) whitespace-nowrap text-foreground-soft focus-ring"
        tabIndex={0}
      >
        <strong className="mr-1.5 text-(length:--text-heading-1) leading-8 font-semibold tabular-nums text-(--text-headline)">
          {props.value}
        </strong>
        {props.children}
      </p>
    </HintTip>
  );
}
