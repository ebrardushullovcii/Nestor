import type { LiveSessionRecord } from "@nestor/contracts";
import { memo, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { hasInterviewer } from "../answering/asked-by";
import { TranscriptList } from "../session/transcript-list";
import { TurnCard } from "../session/turn-card";
import { InterviewTimeline } from "./call-timeline";
import type { useReview } from "./use-history";

const Answer = memo(TurnCard);
const Transcript = memo(TranscriptList);
type Paging = Pick<ReturnType<typeof useReview>, "busy" | "more">;

function Answers({
  record,
  busy,
  more,
}: { record: LiveSessionRecord } & Paging) {
  const interviewer = hasInterviewer(record.session);
  return (
    <section aria-label="Answers" className="grid gap-6">
      {record.turns.map((turn) => (
        <Answer review key={turn.id} turn={turn} interviewer={interviewer} />
      ))}
      {record.turns.length < record.session.turnCount ? (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          disabled={busy}
          onClick={() => more("turns")}
        >
          Load more answers
        </Button>
      ) : null}
    </section>
  );
}

function Spoken({
  record,
  busy,
  more,
}: { record: LiveSessionRecord } & Paging) {
  return (
    <section aria-label="What was said" className="grid gap-3">
      <Transcript lines={record.lines} empty="Nothing was transcribed." />
      {record.lines.length < record.session.lineCount ? (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          disabled={busy}
          onClick={() => more("lines")}
        >
          Load more
        </Button>
      ) : null}
    </section>
  );
}

/** The whole call in order, or only what was said, or only the answers. */
export function Conversation(props: { record: LiveSessionRecord } & Paging) {
  const { lineCount, turnCount } = props.record.session;
  const [show, setShow] = useState<"all" | "said" | "answers">("all");
  if (!lineCount && !turnCount)
    return (
      <p className="text-sm text-foreground-soft">
        No speech or questions were recorded.
      </p>
    );
  // With only one side there is nothing to filter.
  const both = lineCount > 0 && turnCount > 0;
  const view = both ? show : lineCount ? "said" : "answers";
  return (
    <div className="grid max-w-[80ch] gap-4">
      {both ? (
        <SegmentedControl
          label="Show"
          className="w-fit"
          value={show}
          onValueChange={setShow}
          options={[
            { value: "all", label: "Everything" },
            { value: "said", label: "What was said" },
            { value: "answers", label: "Answers" },
          ]}
        />
      ) : null}
      {view === "all" ? <InterviewTimeline record={props.record} /> : null}
      {view === "said" ? <Spoken {...props} /> : null}
      {view === "answers" ? <Answers {...props} /> : null}
    </div>
  );
}
