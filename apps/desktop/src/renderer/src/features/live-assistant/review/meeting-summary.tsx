import type { LiveSessionRecord } from "@nestor/contracts";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { OptionalAction } from "../settings/automation";
export function MeetingSummary({
  record,
  run,
}: {
  record: LiveSessionRecord;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { session, summary } = record;
  const empty =
    !session.lineCount &&
    !record.notes.length &&
    !record.turns.some((t) => t.question);
  return (
    <section aria-label="Meeting summary" className="grid gap-3">
      {summary?.text ? <AssistantMarkdown content={summary.text} /> : null}
      {summary?.error ? (
        <p className="text-sm text-destructive" role="alert">
          {summary.error}
        </p>
      ) : null}
      <OptionalAction
        name="autoSummary"
        pending={!!summary?.pending}
        result={!!summary?.text}
        disabled={empty || !session.endedAt}
        hint={
          empty
            ? "Add a note first. There’s no transcript or question to summarize."
            : undefined
        }
        onClick={() =>
          run(() => window.nestor.liveAssistant.summarize(session.id))
        }
      />
    </section>
  );
}
