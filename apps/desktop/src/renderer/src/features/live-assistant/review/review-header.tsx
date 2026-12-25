import { LIVE_INTERVIEWS, type LiveSession } from "@nestor/contracts";
import { formatDateTime } from "@renderer/lib/format-date";
import { LinkCall } from "../prep/link-call";

/** How long it was. Of a call that was cut off nobody knows. */
function length({ startedAt, endedAt, status }: LiveSession) {
  if (!endedAt || status === "interrupted") return "";
  const minutes = (Date.parse(endedAt) - Date.parse(startedAt)) / 60_000;
  return minutes < 1 ? "" : `${Math.round(minutes)} min`;
}

/** In one line: what kind of call, when, how long, and for which job. */
export function ReviewHeader(props: {
  session: LiveSession;
  onLink: (session: LiveSession) => void;
}) {
  const { session } = props;
  const facts = [
    LIVE_INTERVIEWS[session.interview ?? "general"],
    formatDateTime(session.startedAt),
    length(session),
  ];
  return (
    <header className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
      <p className="text-(length:--text-small) text-foreground-soft tabular-nums">
        {facts.filter(Boolean).join(" · ")}
        {session.endedAt && session.job ? (
          // Only while the job stands on the same line.
          <span className="hidden @2xl/review:inline"> ·</span>
        ) : null}
      </p>
      {session.endedAt ? (
        <LinkCall titled session={session} linked={props.onLink} />
      ) : null}
    </header>
  );
}
