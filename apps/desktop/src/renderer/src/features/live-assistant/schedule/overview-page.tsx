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
import type { JobNavigation } from "../shell/job-list";
import { LoadingNote } from "../shell/loading-note";
import { CallAttention } from "./call-attention";
import { MonthNumbers } from "./month-numbers";
import { NextInterview } from "./next-interview";
import { InterviewList } from "./schedule-agenda";

const HOUR = 3_600_000;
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
function useOverview(version: number) {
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
  }, [version, tries]);
  return { overview, failed, retry: () => setTries((count) => count + 1) };
}

function FirstTime({ start }: { start: () => void }) {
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
      <Button onClick={start}>
        <Plus />
        New call
      </Button>
    </Empty>
  );
}

function ComingUp({
  rows,
  nav,
}: {
  rows: JobNavigation["schedule"]["entries"];
  nav: JobNavigation;
}) {
  return (
    <section aria-labelledby="coming-up" className="grid min-w-0 gap-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h2 id="coming-up" className="text-sm leading-5 font-semibold">
          {rows.length ? "Coming up" : "Nothing else planned"}
        </h2>
        <Button
          size="sm"
          variant="ghost"
          className="-mr-2.5"
          onClick={() => nav.agenda(null)}
        >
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
  const { entries } = nav.schedule;
  if (!entries.length && nothingYet(overview))
    return <FirstTime start={() => nav.open()} />;
  const [next, ...later] = entries.filter(
    ({ dueAt }) => dueAt && Date.parse(dueAt) > now - HOUR,
  );
  const waiting = entries.filter(({ dueAt }) => !dueAt);
  return (
    <>
      {next ? <NextInterview entry={next} now={now} nav={nav} /> : null}
      <CallAttention calls={overview.attention} nav={nav} />
      {entries.length ? (
        <ComingUp rows={[...later, ...waiting]} nav={nav} />
      ) : null}
      <MonthNumbers month={overview.month} />
    </>
  );
}

/** What is next, what past calls still need, and the way into a new call. */
export function OverviewPage(nav: JobNavigation) {
  const { overview, failed, retry } = useOverview(nav.historyVersion);
  const { status, refresh } = nav.schedule;
  const broken = failed || status === "error";
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto p-4 pr-2">
      <div className="mx-auto grid min-w-0 max-w-260 gap-6">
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
        {overview && status !== "loading" ? (
          <OverviewBody nav={nav} overview={overview} />
        ) : broken ? null : (
          <LoadingNote>Loading your calls…</LoadingNote>
        )}
      </div>
    </div>
  );
}
