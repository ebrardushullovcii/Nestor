import type { LiveOverview } from "@nestor/contracts";
import { CalendarDays, Headset, Plus } from "lucide-react";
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
import type { JobNavigation } from "../sidebar/job-list";
import { LoadingNote } from "../shell/loading-note";
import { SetupNeeded, useSetupNeeded } from "../settings/setup-needed";
import { callType } from "../setup/call-type";
import { askForSound } from "../transcription/audio-sample";
import { CallAttention } from "./call-attention";
import { MonthNumbers } from "./month-numbers";
import { NextInterview } from "./next-interview";
import { atTheTop, entryKey } from "./schedule";
import { InterviewList } from "./schedule-agenda";

const LISTED = 5;

function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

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
      <Button variant={needed ? "outline" : "primary"} onClick={start}>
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
  const now = useNow();
  const { entries, thisMonth } = nav.schedule;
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
              variant="outline"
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
