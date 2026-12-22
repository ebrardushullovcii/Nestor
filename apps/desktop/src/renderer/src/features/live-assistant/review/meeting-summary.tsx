import type { LiveSessionRecord } from "@nestor/contracts";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { Button } from "@renderer/components/ui/button";
import { Spinner } from "@renderer/components/ui/spinner";
import { Sparkles } from "lucide-react";

/** The first thing to read after a call, or the one button that writes it. */
export function MeetingSummary({
  record,
  run,
}: {
  record: LiveSessionRecord;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { session, summary } = record;
  return (
    <section aria-label="Summary" className="grid gap-3">
      {summary?.text ? (
        <div className="max-w-[75ch] text-sm leading-6">
          <AssistantMarkdown content={summary.text} />
        </div>
      ) : null}
      {summary?.error ? (
        <p className="text-sm text-destructive" role="alert">
          {summary.error}
        </p>
      ) : null}
      {summary?.pending ? (
        <p
          role="status"
          className="flex min-h-8 items-center gap-2 text-sm text-foreground-soft"
        >
          <Spinner /> Writing the summary…
        </p>
      ) : (
        <WriteSummary
          written={!!summary?.text}
          disabled={!session.endedAt}
          write={() =>
            run(() => window.nestor.liveAssistant.summarize(session.id))
          }
        />
      )}
    </section>
  );
}

function WriteSummary(props: {
  written: boolean;
  disabled: boolean;
  write: () => void;
}) {
  const { written } = props;
  return (
    <div className="grid justify-items-start gap-2">
      <Button
        size="sm"
        variant={written ? "outline" : "primary"}
        disabled={props.disabled}
        onClick={props.write}
      >
        <Sparkles />
        {written ? "Write it again" : "Write summary"}
      </Button>
      {written ? null : (
        <p className="text-xs leading-5 text-foreground-soft">
          What was discussed, next steps and feedback on your replies. Your AI
          provider reads the whole call.
        </p>
      )}
    </div>
  );
}
