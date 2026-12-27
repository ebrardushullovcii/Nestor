import type { LiveJobLink, LiveSession } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { CalendarPlus } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { formatDate, formatDateTime } from "@renderer/lib/format-date";
import type { CallWorkspace } from "../workspace/use-call-workspace";
import { SIDE_TITLE } from "./section-titles";
import { useHistory } from "./use-history";

const AT_FIRST = 5;

/** "6 of 10 strong", from the review of that call. */
async function howItWent({ id, status }: LiveSession) {
  if (status === "interrupted") return "Cut off";
  const record = await window.nestor.liveAssistant.getSession(id);
  const judged = record?.review?.answers.filter(
    ({ label }) => label !== "unclear",
  );
  if (!judged?.length) return "";
  const strong = judged.filter(({ label }) => label === "strong").length;
  return `${strong} of ${judged.length} strong`;
}

/** The job's other calls, newest first. */
export function JobRounds(props: {
  job: LiveJobLink;
  /** The call on screen. */
  current: string;
  nav: CallWorkspace["nav"];
}) {
  const { job, current, nav } = props;
  const { historyVersion } = nav;
  const [all, showAll] = useState(false);
  const { sessions, more } = useHistory({ job, historyVersion }, "");
  const others = (sessions ?? []).filter(
    ({ id, endedAt }) => endedAt && id !== current,
  );
  if (!others.length) return null;
  const shown = all ? others : others.slice(0, AT_FIRST);
  return (
    <section aria-label="All rounds for this job" className="grid gap-1">
      <h2 className={SIDE_TITLE}>All rounds for this job</h2>
      <ul className="-mx-2 grid gap-0.5">
        {shown.map((call) => (
          <li key={call.id}>
            <Round
              call={call}
              version={historyVersion}
              open={() => nav.review(call)}
            />
          </li>
        ))}
      </ul>
      {others.length > shown.length ? (
        <Button
          size="sm"
          variant="soft"
          className="justify-self-start"
          onClick={() => showAll(true)}
        >
          Show all {others.length}
          {more ? "+" : ""}
        </Button>
      ) : null}
    </section>
  );
}

function Round(props: {
  call: LiveSession;
  version: number;
  open: () => void;
}) {
  const { call, version } = props;
  const [went, setWent] = useState("");
  useEffect(() => {
    let live = true;
    howItWent(call).then(
      (text) => live && setWent(text),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [call, version]);
  return (
    <button
      type="button"
      onClick={props.open}
      className="grid w-full gap-0.5 rounded-(--radius-button) px-2 py-1.5 text-left text-(length:--text-small) leading-5 transition-colors focus-ring hover:bg-accent active:bg-pressed"
    >
      <span className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
          {call.title}
        </span>
        <span className="shrink-0 text-foreground-soft tabular-nums">
          {formatDate(call.startedAt)}
        </span>
      </span>
      {went ? (
        <span className="text-foreground-soft tabular-nums">{went}</span>
      ) : null}
    </button>
  );
}

/** When the job's next interview is, and the way to prepare for it. */
export function NextRound(props: {
  job: LiveJobLink;
  nav: CallWorkspace["nav"];
}) {
  const { job, nav } = props;
  const { entries, now } = nav.schedule;
  // The schedule comes in order of time, rounds without a date last.
  const next = entries.find(
    ({ job: { id }, dueAt }) =>
      id === job.id && (!dueAt || Date.parse(dueAt) > now),
  );
  return (
    <section aria-label="Next round" className="grid gap-3">
      <div className="grid">
        <h2 className={SIDE_TITLE}>Next round</h2>
        {next?.dueAt ? (
          <p className="text-base leading-6 font-medium tabular-nums">
            {formatDateTime(next.dueAt)}
          </p>
        ) : null}
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          {[next?.round, next?.dueAt ? "" : "No date yet"]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <Button
        size="sm"
        variant="soft"
        className="justify-self-start"
        onClick={() => (next ? nav.open(next) : nav.add(job))}
      >
        <CalendarPlus />
        Prepare the next round
      </Button>
    </section>
  );
}
