import { LiveMeetingPlace, type LiveInterviewEntry } from "@nestor/contracts";
import { AudioLines } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { formatDateTime } from "@renderer/lib/format-date";
import { startLabel, useSetupNeeded } from "../settings/setup-needed";
import { callType } from "../setup/call-type";
import type { JobNavigation } from "../sidebar/job-list";
import { JoinMeeting } from "./meeting-place";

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

/** The one thing to look at before a call: who, when, and what to press. */
export function NextInterview(props: {
  entry: LiveInterviewEntry;
  now: number;
  nav: JobNavigation;
  /** Below another one: only the first has the filled button, once all is set up. */
  second: boolean;
}) {
  const { entry, now, nav, second } = props;
  const { job, round, dueAt, place } = entry;
  const start = dueAt ? Date.parse(dueAt) : now;
  const calling = start - now <= SOON_MINUTES * MINUTE && !nav.active;
  const needed = useSetupNeeded(callType(round));
  const lead = second || needed ? "outline" : "primary";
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
      <div className="flex flex-wrap gap-2">
        {calling ? (
          <Button size="sm" variant={lead} onClick={() => nav.begin(entry)}>
            <AudioLines />
            {startLabel(needed)}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={calling ? "outline" : lead}
          onClick={() => nav.open(entry)}
        >
          Prepare
        </Button>
        <JoinMeeting place={place} />
      </div>
    </section>
  );
}
