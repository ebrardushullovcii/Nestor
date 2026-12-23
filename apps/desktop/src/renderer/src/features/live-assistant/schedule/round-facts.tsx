import { LiveMeetingPlace } from "@nestor/contracts";
import { Link } from "react-router-dom";
import { formatDateTime } from "@renderer/lib/format-date";
import type { RoundEntry } from "./schedule";

const applicationOf = ({ id, company, title }: RoundEntry["job"]) => ({
  jobId: id,
  company,
  title,
});

function When({ dueAt, job, eventId, round }: RoundEntry) {
  if (dueAt) return formatDateTime(dueAt);
  // Interview dates live with the application, where reminders read them too.
  return (
    <>
      No date yet ·{" "}
      <Link
        className="font-medium text-primary underline-offset-4 hover:underline focus-ring rounded-sm"
        {...(eventId === null
          ? {
              to: "/job-finder/schedule",
              state: { setDate: { ...applicationOf(job), round } },
            }
          : { to: "/job-finder/applications?jobId=" + job.id })}
      >
        Set a date
      </Link>
    </>
  );
}

/** The role, when the round is and where, with the way to its missing date. */
export function RoundFacts(props: {
  entry: RoundEntry;
  title?: string | undefined;
}) {
  const { entry, title } = props;
  const place = LiveMeetingPlace(entry.place)?.label;
  return (
    <p className="text-(length:--text-small) leading-5 text-foreground-soft select-text [overflow-wrap:anywhere]">
      {title ? title + " · " : null}
      <When {...entry} />
      {place ? " · " + place : null}
    </p>
  );
}
