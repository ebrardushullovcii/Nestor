import { useState } from "react";
import type { LiveProgress, LiveSessionRecord } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { CopyMessage } from "../answering/copy-message";

export function RoundProgress({ record }: { record: LiveSessionRecord }) {
  const { session, reflection } = record;
  const [goal, setGoal] = useState(reflection?.goal ?? "");
  const [result, setResult] = useState(reflection?.result ?? "");
  const [saved, report] = useState("");
  const [recent, show] = useState<LiveProgress[]>();
  const [busy, pending] = useState(false);
  async function load(save: boolean) {
    pending(true);
    try {
      const bridge = window.nestor.liveAssistant;
      if (save) await bridge.reflect({ sessionId: session.id, goal, result });
      report(save ? "Saved on this device." : "");
      show(await bridge.progress());
    } catch {
      report("Couldn’t update progress. Try again.");
    } finally {
      pending(false);
    }
  }
  if (
    !session.endedAt ||
    (!session.job && (!session.interview || session.interview === "general"))
  )
    return null;
  return (
    <section className="grid gap-3 text-sm">
      <details
        className="border-b border-(--border-subtle) pb-3"
        onToggle={(event) => {
          if (event.currentTarget.open && !recent) void load(false);
        }}
      >
        <summary className="w-fit cursor-pointer font-medium focus-ring">
          Interview progress
        </summary>
        <div className="mt-3 grid gap-2">
          <label>
            What improved?
            <Textarea
              maxLength={600}
              value={result}
              onChange={(e) => {
                setResult(e.target.value);
                report("");
              }}
            />
          </label>
          <label>
            One goal for next time
            <Textarea
              maxLength={300}
              value={goal}
              onChange={(e) => {
                setGoal(e.target.value);
                report("");
              }}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            pending={busy}
            onClick={() => void load(true)}
          >
            Save progress
          </Button>
          <p className="text-xs text-muted-foreground" role="status">
            {saved}
          </p>
          {recent ? <Recent recent={recent} /> : null}{" "}
        </div>
      </details>
      {session.lineCount ? <FollowUp id={session.id} /> : null}
    </section>
  );
}

function FollowUp({ id }: { id: string }) {
  const [text, edit] = useState("");
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  async function draft() {
    pending(true);
    fail("");
    try {
      edit(await window.nestor.liveAssistant.draftEmail(id));
    } catch {
      fail("Couldn’t draft the email. Check the summary model and try again.");
    } finally {
      pending(false);
    }
  }
  return (
    <details className="border-b border-(--border-subtle) pb-3">
      <summary className="w-fit cursor-pointer font-medium focus-ring">
        Follow-up email
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        Uses both sides of the transcript and the job title and company.
        Excludes private chat. Copy the draft before leaving. Nothing is sent to
        the interviewer.
      </p>
      {text ? (
        <>
          <Textarea
            className="min-h-52"
            aria-label="Email draft"
            value={text}
            onChange={(e) => edit(e.target.value)}
          />
          <CopyMessage kind="reply" text={text} />
        </>
      ) : (
        <Button
          pending={busy}
          size="sm"
          variant="outline"
          onClick={() => void draft()}
        >
          Draft email
        </Button>
      )}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </details>
  );
}

function Recent({ recent }: { recent: LiveProgress[] }) {
  return (
    <>
      {" "}
      {recent?.length ? (
        <h4 className="font-medium">Recent interviews</h4>
      ) : null}
      {recent?.map((item) => (
        <article
          className="border-l-2 border-(--border) pl-3 text-xs leading-5"
          key={item.sessionId}
        >
          <p className="font-medium">
            {new Date(item.startedAt).toLocaleDateString()} · {item.title}
          </p>
          <p className="text-muted-foreground">
            {item.replies} mic transcript lines · {item.questions} AI answers
          </p>
          {item.result ? <p>{item.result}</p> : null}
          {item.goal ? <p>Next time — {item.goal}</p> : null}
        </article>
      ))}
    </>
  );
}
