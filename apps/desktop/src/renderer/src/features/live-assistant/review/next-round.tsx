import type { LiveJobLink } from "@nestor/contracts";
import { CalendarPlus } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { formatDateTime } from "@renderer/lib/format-date";
import type { CallWorkspace } from "../state/use-call-workspace";

/** As tall as the titles in the wide column, so both start on one line. */
export const SIDE_TITLE =
  "flex min-h-8 items-center text-sm font-semibold text-(--text-headline)";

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
