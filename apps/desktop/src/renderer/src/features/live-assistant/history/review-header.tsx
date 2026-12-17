import { LIVE_INTERVIEWS, type LiveSessionRecord } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Settings2 } from "lucide-react";
import { ReviewActions } from "./review-actions";
import { JobPicker } from "../session/job-picker";

type HeaderProps = {
  session: LiveSessionRecord["session"];
  run: (action: () => Promise<unknown>) => void;
  onLink: (session: LiveSessionRecord["session"]) => void;
  onDelete: () => void;
};

export function ReviewHeader({ session, run, onLink, onDelete }: HeaderProps) {
  const [details, setDetails] = useState(false);
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <CallType session={session} />
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={details}
          onClick={() => setDetails(!details)}
        >
          <Settings2 />
          {details ? "Close details" : "Call details"}
        </Button>
      </header>
      {details ? (
        <div className="grid gap-2">
          {session.context ? (
            <p className="text-sm text-muted-foreground">{session.context}</p>
          ) : null}
          {session.endedAt && session.job ? (
            <LinkCall session={session} run={run} onLink={onLink} />
          ) : null}
          <ReviewActions sessionId={session.id} run={run} onDelete={onDelete} />
        </div>
      ) : null}
      {session.endedAt && !session.job ? (
        <LinkCall session={session} run={run} onLink={onLink} />
      ) : null}
    </>
  );
}

function CallType({ session }: { session: LiveSessionRecord["session"] }) {
  return (
    <p className="text-xs text-muted-foreground">
      {session.status === "interrupted" ? "Interrupted" : "Saved"} ·{" "}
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
