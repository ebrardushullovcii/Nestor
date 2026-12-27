import { LiveMeetingPlace, type LiveInterviewEntry } from "@nestor/contracts";
import { AudioLines } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { formatDateTime } from "@renderer/lib/format-date";
import { useSetupNeeded } from "../readiness/setup-needed";
import { callType } from "../setup/call-type";
import { StartButton } from "../setup/start-button";
import type { JobNavigation } from "../workspace/use-call-workspace";
import { entryKey } from "./round-entries";
import { isOnline, OpenMeeting } from "./meeting-place";

const MINUTE = 60_000;
/** From here on the call itself matters more than preparing for it. */
const SOON_MINUTES = 30;

function untilStart(start: number, now: number) {
  const minutes = Math.round((start - now) / MINUTE);
  if (minutes === 0) return "Starting now";
  if (minutes < 0) return `Happening now · started ${-minutes} min ago`;
  return "Next interview · " + timeLeft(minutes);
}

function timeLeft(minutes: number) {
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24 && minutes % 60) return `in ${hours} h ${minutes % 60} min`;
  if (hours < 24) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

type NextProps = {
  entry: LiveInterviewEntry;
  now: number;
  nav: JobNavigation;
  /** Below another one: only the first has the filled button, once all is set up. */
  second: boolean;
};

/** The one thing to look at before a call: who, when, and what to press. */
export function NextInterview(props: NextProps) {
  const { entry, now } = props;
  const { job, round, dueAt, place } = entry;
  const start = dueAt ? Date.parse(dueAt) : now;
  const soon = start - now <= SOON_MINUTES * MINUTE;
  return (
    <section
      aria-label={start <= now ? "Interview happening now" : "Next interview"}
      className="surface-panel-shell grid min-w-0 gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-4"
    >
      <div className="grid min-w-0 gap-1">
        <p className="text-(length:--text-small) font-semibold text-primary">
          {untilStart(start, now)}
        </p>
        <h2 className="text-(length:--text-heading-2) font-semibold text-(--text-headline) [overflow-wrap:anywhere]">
          {job.company}
        </h2>
        <p className="text-sm text-foreground-soft [overflow-wrap:anywhere]">
          {[
            job.title,
            round,
            formatDateTime(start),
            LiveMeetingPlace(place)?.label,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <NextActions {...props} soon={soon} />
    </section>
  );
}

/** Its call runs already: that is where to go. */
function BackToCall({ entry, nav }: NextProps) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={() => nav.open()}>
        <AudioLines />
        Back to call
      </Button>
      <OpenMeeting place={entry.place} />
    </div>
  );
}

/** What matters most now stands first and is filled. */
function BeforeCall(props: NextProps & { soon: boolean }) {
  const { entry, nav, second, soon } = props;
  const needed = useSetupNeeded(callType(entry.round));
  // Opening the meeting isn’t enough: Nestor only listens once the call starts.
  const starts = !nav.active && (soon || isOnline(entry.place));
  const calling = starts && soon;
  const start = starts ? (
    <StartButton
      needed={needed}
      second={second || !soon}
      start={() => nav.begin(entry)}
    />
  ) : null;
  return (
    <div className="flex flex-wrap gap-2">
      {calling ? start : null}
      <Button
        size="sm"
        variant={calling || second || needed ? "soft" : "primary"}
        onClick={() => nav.open(entry)}
      >
        Prepare
      </Button>
      {calling ? null : start}
      <OpenMeeting place={entry.place} />
    </div>
  );
}

function NextActions(props: NextProps & { soon: boolean }) {
  const runs = props.nav.session?.roundKey === entryKey(props.entry);
  return runs ? <BackToCall {...props} /> : <BeforeCall {...props} />;
}
