import { LIVE_INTERVIEWS, type LiveSessionRecord } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { ReviewActions } from "./review-actions";
import { JobPicker } from "../prep/job-picker";

type HeaderProps = {
  session: LiveSessionRecord["session"];
  run: (action: () => Promise<unknown>) => void;
  onLink: (session: LiveSessionRecord["session"]) => void;
  onDelete: () => void;
};

export function ReviewHeader({ session, run, onLink, onDelete }: HeaderProps) {
  return (
    <header className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CallType session={session} />
        <ReviewActions sessionId={session.id} run={run} onDelete={onDelete} />
      </div>
      {session.endedAt ? (
        <LinkCall session={session} run={run} onLink={onLink} />
      ) : null}
      {session.context ? (
        <Disclosure summary="Your notes for this call" className="-ml-2">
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
      {new Date(session.startedAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })}{" "}
      · {LIVE_INTERVIEWS[session.interview ?? "general"]}
    </p>
  );
}

function LinkCall({ session, run, onLink }: Omit<HeaderProps, "onDelete">) {
  return (
    <JobPicker
      compact
      job={session.job ?? null}
      select={(job) =>
        run(() =>
          window.nestor.liveAssistant
            .linkJob({
              sessionId: session.id,
              jobId: job?.id ?? null,
            })
            .then(() => {
              const rest = { ...session };
              delete rest.job;
              onLink(job ? { ...rest, job } : rest);
            }),
        )
      }
    />
  );
}
