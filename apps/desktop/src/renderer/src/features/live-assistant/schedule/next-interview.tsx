import type { LiveInterviewEntry } from "@nestor/contracts";
import { AudioLines } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type { JobNavigation } from "../shell/job-list";
import { JoinMeeting, meetingPlace } from "./meeting-place";

const MINUTE = 60_000;
/** From here on the call itself matters more than preparing for it. */
const SOON_MINUTES = 30;

function untilStart(start: number, now: number) {
  const minutes = Math.round((start - now) / MINUTE);
  if (minutes <= 0) return minutes > -2 ? "now" : `started ${-minutes} min ago`;
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

/** The one thing to look at before a call: who, when, and what to press. */
export function NextInterview(props: {
  entry: LiveInterviewEntry;
  now: number;
  nav: JobNavigation;
}) {
  const { entry, now, nav } = props;
  const { job, round, dueAt, place } = entry;
  const start = dueAt ? Date.parse(dueAt) : now;
  const soon = start - now <= SOON_MINUTES * MINUTE;
  const when = new Date(start).toLocaleString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <section
      aria-label="Next interview"
      className="surface-panel-shell grid min-w-0 gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-4"
    >
      <div className="grid min-w-0 gap-1">
        <p className="text-(length:--text-small) font-semibold text-primary">
          Next interview · {untilStart(start, now)}
        </p>
        <h2 className="text-(length:--text-heading-2) font-semibold text-(--text-headline) [overflow-wrap:anywhere]">
          {job.company}
        </h2>
        <p className="text-sm text-foreground-soft">
          {[job.title, round, when, meetingPlace(place)?.label]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {soon && !nav.active ? (
          <Button size="sm" onClick={() => nav.begin(entry)}>
            <AudioLines />
            Start call
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={soon && !nav.active ? "outline" : "primary"}
          onClick={() => nav.open(entry)}
        >
          Prepare
        </Button>
        <JoinMeeting place={place} />
      </div>
    </section>
  );
}
