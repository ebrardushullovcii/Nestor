import type { LiveOverview, LiveCallNeed } from "@nestor/contracts";
import { CalendarDays, Headset, Plus, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@renderer/components/page-header";
import { Button } from "@renderer/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@renderer/components/ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@renderer/components/ui/item";
import type { JobNavigation } from "../workspace/use-call-workspace";
import { LoadingNote } from "../shared/loading-note";
import { SetupNeeded, useSetupNeeded } from "../readiness/setup-needed";
import { callType } from "../setup/call-type";
import { askForSound } from "../transcription/audio-sample";
import { NextInterview } from "./next-interview";
import { atTheTop, entryKey } from "./round-entries";
import { InterviewList } from "./schedule-agenda";
import { callDay } from "../shared/call-day";

const LISTED = 5;

/** Counts and unfinished calls from the saved calls, without their text. */
function useOverview(version: number, today: number) {
  const [overview, setOverview] = useState<LiveOverview>();
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let current = true;
    window.nestor.liveAssistant.overview().then(
      (next) => {
        if (!current) return;
        setOverview(next);
        setFailed(false);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [version, tries, today]);
  return { overview, failed, retry: () => setTries((count) => count + 1) };
}

function FirstTime({ start }: { start: () => void }) {
  const needed = useSetupNeeded();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia>
          <Headset className="size-6 text-primary" />
        </EmptyMedia>
        <EmptyTitle>
          <h2>Get help during your calls</h2>
        </EmptyTitle>
        <EmptyDescription>
          Nestor listens, spots their questions and suggests answers. Interviews
          you add in Job Finder show up here.
        </EmptyDescription>
      </EmptyHeader>
      <Button variant={needed ? "soft" : "primary"} onClick={start}>
        <Plus />
        New call
      </Button>
    </Empty>
  );
}

function ComingUp({
  hasNext,
  rows,
  nav,
}: {
  hasNext: boolean;
  rows: JobNavigation["schedule"]["entries"];
  nav: JobNavigation;
}) {
  return (
    <section aria-labelledby="coming-up" className="grid min-w-0 gap-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 id="coming-up" className="text-sm leading-5 font-semibold">
          {rows.length
            ? "Coming up"
            : hasNext
              ? "No other interviews scheduled"
              : "No upcoming interviews"}
        </h2>
        <Button size="sm" variant="ghost" onClick={() => nav.agenda(null)}>
          <CalendarDays />
          Full schedule
        </Button>
      </div>
      {rows.length ? (
        <InterviewList rows={rows.slice(0, LISTED)} nav={nav} dated />
      ) : null}
    </section>
  );
}

const nothingYet = ({ month, attention }: LiveOverview) =>
  !attention.length && !month.minutes && !month.answers;

function OverviewBody({
  nav,
  overview,
}: {
  nav: JobNavigation;
  overview: LiveOverview;
}) {
  const { entries, thisMonth, now } = nav.schedule;
  if (!entries.length && !thisMonth && nothingYet(overview))
    return (
      <>
        <SetupNeeded ask={askForSound} />
        <FirstTime start={() => nav.open()} />
      </>
    );
  const { top, later } = atTheTop(entries, now);
  const waiting = entries.filter(({ dueAt }) => !dueAt);
  return (
    <>
      <SetupNeeded
        interview={top[0] && callType(top[0].round)}
        ask={askForSound}
      />
      {top.map((entry, index) => (
        <NextInterview
          key={entryKey(entry)}
          entry={entry}
          now={now}
          nav={nav}
          second={index > 0}
        />
      ))}
      <CallAttention calls={overview.attention} nav={nav} />
      <ComingUp
        hasNext={top.length > 0}
        rows={[...later, ...waiting]}
        nav={nav}
      />
      <MonthNumbers interviews={thisMonth} month={overview.month} />
    </>
  );
}

/** What is next, what past calls still need, and the way into a new call. */
export function OverviewPage(nav: JobNavigation) {
  const { overview, failed, retry } = useOverview(
    nav.historyVersion,
    nav.schedule.today,
  );
  const { status, refresh } = nav.schedule;
  const broken = failed || status === "error";
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto p-4 pr-2 scroll-edge-shadow [--scroll-edge-inset:1rem]">
      <div className="grid min-w-0 max-w-260 gap-6">
        <PageHeader
          title="Overview"
          description="Your next interview, and what your calls still need."
        />
        {broken ? (
          <div role="alert" className="flex items-center gap-2 text-sm">
            Couldn’t load everything here.
            <Button
              size="sm"
              variant="soft"
              onClick={() => {
                retry();
                refresh();
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {overview && !broken && status !== "loading" ? (
          <OverviewBody nav={nav} overview={overview} />
        ) : broken ? null : (
          <LoadingNote>Loading your calls…</LoadingNote>
        )}
      </div>
    </div>
  );
}

function duration(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h` + (rest ? ` ${rest} min` : "");
}

/** Only true, non-zero numbers; a new person sees none. */
function MonthNumbers(props: {
  /** As many as the calendar marks. */
  interviews: number;
  month: LiveOverview["month"];
}) {
  const { interviews } = props;
  const { minutes, answers } = props.month;
  const figures = [
    interviews && {
      value: String(interviews),
      label: interviews === 1 ? "interview" : "interviews",
    },
    minutes && { value: duration(minutes), label: "in calls" },
    answers && {
      value: answers.toLocaleString(),
      label: answers === 1 ? "question answered" : "questions answered",
    },
  ].filter((item) => !!item);
  if (!figures.length) return null;
  return (
    <div
      role="group"
      aria-label="This month"
      className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-(length:--text-small) text-foreground-soft"
    >
      <span className="font-semibold text-foreground">This month</span>
      {figures.map(({ value, label }) => (
        <span key={label}>
          <strong className="mr-1 text-(length:--text-title) font-semibold tabular-nums text-(--text-headline)">
            {value}
          </strong>
          {label}
        </span>
      ))}
    </div>
  );
}

const NEEDS: Record<LiveCallNeed, string> = {
  "cut-off": "Cut off before it ended",
  summary: "No summary yet",
  "follow-up": "No follow-up email yet",
};

/** Recent calls with something left to do; each row opens where it is done. */
function CallAttention(props: {
  calls: LiveOverview["attention"];
  nav: JobNavigation;
}) {
  if (!props.calls.length) return null;
  const calls = props.calls.map(({ call }) => call);
  return (
    <section aria-labelledby="after-your-calls" className="grid min-w-0 gap-2">
      <h2 id="after-your-calls" className="text-sm leading-5 font-semibold">
        After your calls
      </h2>
      <div className="surface-panel-shell grid min-w-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border)">
        {props.calls.map(({ call, need }) => (
          <Item
            asChild
            key={call.id}
            variant="list"
            className="min-h-14 gap-x-3 border-(--surface-panel-border)/60 px-3.5 py-2.5"
          >
            <button type="button" onClick={() => props.nav.review(call)}>
              <ItemContent>
                <ItemTitle
                  title={[call.job?.company, call.title]
                    .filter(Boolean)
                    .join(" · ")}
                  className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere]"
                >
                  {call.job ? call.job.company + " · " : ""}
                  {call.title}
                </ItemTitle>
                <ItemDescription>
                  {[callDay(call, calls), NEEDS[need]]
                    .filter(Boolean)
                    .join(" · ")}
                </ItemDescription>
              </ItemContent>
              <span className="shrink-0 text-(length:--text-small) font-medium text-primary">
                Open call
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </Item>
        ))}
      </div>
    </section>
  );
}
