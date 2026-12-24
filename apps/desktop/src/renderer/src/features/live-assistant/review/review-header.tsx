import { LIVE_INTERVIEWS, type LiveSessionRecord } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { formatDateTime } from "@renderer/lib/format-date";
import { ReviewActions } from "./review-actions";
import { LinkCall } from "../prep/link-call";

type HeaderProps = {
  session: LiveSessionRecord["session"];
  run: (action: () => Promise<unknown>) => void;
  onLink: (session: LiveSessionRecord["session"]) => void;
  onDelete: () => void;
};

export function ReviewHeader({ session, run, onLink, onDelete }: HeaderProps) {
  const link = session.endedAt ? (
    <LinkCall session={session} linked={onLink} />
  ) : null;
  return (
    <header className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <CallType session={session} />
          {session.job ? link : null}
        </div>
        <ReviewActions sessionId={session.id} run={run} onDelete={onDelete} />
      </div>
      {session.job ? null : link}
      {session.context ? (
        <Disclosure
          summary="Your notes for this call"
          className="-ml-2 max-w-[80ch]"
        >
          <p className="max-h-60 overflow-y-auto px-2 text-sm whitespace-pre-wrap text-foreground-soft">
            {session.context}
          </p>
        </Disclosure>
      ) : null}
    </header>
  );
}

function CallType({ session }: { session: LiveSessionRecord["session"] }) {
  return (
    <p className="text-(length:--text-small) text-muted-foreground tabular-nums">
      {session.status === "interrupted" ? "Cut off" : "Saved"} ·{" "}
      {formatDateTime(session.startedAt)} ·{" "}
      {LIVE_INTERVIEWS[session.interview ?? "general"]}
      {session.job ? " ·" : ""}
    </p>
  );
}
