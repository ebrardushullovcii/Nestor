import type { LiveProgress, LiveSessionRecord } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Textarea } from "@renderer/components/ui/textarea";
import { formatDate } from "@renderer/lib/format-date";

function useReflection(record: LiveSessionRecord) {
  const [goal, setGoal] = useState(record.reflection?.goal ?? "");
  const [result, setResult] = useState(record.reflection?.result ?? "");
  const [status, report] = useState("");
  const [recent, show] = useState<LiveProgress[]>();
  const [busy, pending] = useState(false);
  const bridge = window.nestor.liveAssistant;
  const sessionId = record.session.id;
  async function load(save: boolean) {
    pending(true);
    let saved = false;
    try {
      if (save) await bridge.reflect({ sessionId, goal, result });
      saved = save;
      report(save ? "Saved." : "");
      show(await bridge.progress());
    } catch {
      report(
        saved
          ? "Saved. Couldn’t load earlier calls."
          : save
            ? "Couldn’t save. Try again."
            : "Couldn’t load earlier calls.",
      );
    } finally {
      pending(false);
    }
  }
  return { goal, setGoal, result, setResult, status, recent, busy, load };
}

/** The person's own notes on how it went, beside those of earlier interviews. */
export function NextTime({ record }: { record: LiveSessionRecord }) {
  const own = useReflection(record);
  return (
    <Disclosure
      size="block"
      className="border-t border-(--border-subtle) pt-3"
      contentClassName="grid max-w-[75ch] gap-3 pt-3"
      summary="For next time"
      onOpenChange={(open) => {
        if (open && !own.recent) void own.load(false);
      }}
    >
      <Field>
        <FieldLabel htmlFor="went-well">What went better?</FieldLabel>
        <Textarea
          id="went-well"
          maxLength={600}
          value={own.result}
          onChange={(event) => own.setResult(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="next-goal">One thing to do next time</FieldLabel>
        <Textarea
          id="next-goal"
          maxLength={300}
          value={own.goal}
          onChange={(event) => own.setGoal(event.target.value)}
        />
      </Field>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          pending={own.busy}
          onClick={() => void own.load(true)}
        >
          Save
        </Button>
        <span role="status" className="text-xs text-foreground-soft">
          {own.status}
        </span>
      </div>
      <Recent
        rows={own.recent?.filter(
          (item) =>
            item.sessionId !== record.session.id && (item.goal || item.result),
        )}
      />
    </Disclosure>
  );
}

function Recent({ rows }: { rows: LiveProgress[] | undefined }) {
  if (!rows?.length) return null;
  return (
    <section className="grid gap-2 text-(length:--text-small) leading-5">
      <h4 className="font-semibold">From earlier interviews</h4>
      {rows.map((item) => (
        <article
          className="border-l-2 border-(--border) pl-3"
          key={item.sessionId}
        >
          <p className="text-xs text-foreground-soft">
            {formatDate(item.startedAt)} · {item.title}
          </p>
          {item.result ? <p>{item.result}</p> : null}
          {item.goal ? <p>Next time: {item.goal}</p> : null}
        </article>
      ))}
    </section>
  );
}
