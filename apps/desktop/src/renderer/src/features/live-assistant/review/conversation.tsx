import type { LiveSessionRecord, LiveTurn } from "@nestor/contracts";
import { useRef, useState, type RefObject } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import {
  hasInterviewer,
  heardLine,
  otherSide,
  titleOf,
} from "../conversation/asked-by";
import { TranscriptList } from "../session/transcript-list";
import { TurnCard } from "../conversation/turn-card";
import { CallPictures } from "./call-picture";
import { CallTimeline } from "./call-timeline";

function Answers({ record }: { record: LiveSessionRecord }) {
  const interviewer = hasInterviewer(record.session);
  return (
    <ol aria-label="Answers" className="grid gap-6">
      {record.turns.map((turn) => (
        <li key={turn.id} className="min-w-0 scroll-mt-14">
          <TurnCard
            review
            turn={turn}
            line={heardLine(turn, record.lines)}
            interviewer={interviewer}
            saved={<CallPictures pictures={record.pictures} turnId={turn.id} />}
          />
        </li>
      ))}
    </ol>
  );
}

/** Goes straight to one question of a long call. */
function GoToQuestion(props: {
  turns: readonly LiveTurn[];
  list: RefObject<HTMLDivElement | null>;
}) {
  const asked = props.turns.filter((turn) => turn.status !== "skipped");
  if (asked.length < 2) return null;
  const go = (id: string) =>
    props.list.current
      ?.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)
      ?.closest("li")
      ?.scrollIntoView();
  return (
    <Select value="" onValueChange={go}>
      <SelectTrigger
        size="toolbar"
        aria-label="Go to a question"
        className="w-52"
      >
        <SelectValue placeholder={`Go to a question (${asked.length})`} />
      </SelectTrigger>
      <SelectContent position="popper" align="end" className="max-w-120">
        {asked.map((turn) => (
          <SelectItem key={turn.id} value={turn.id}>
            {titleOf(turn)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The whole call in order, or only what was said, or only the answers. */
export function Conversation({ record }: { record: LiveSessionRecord }) {
  const { lines, turns } = record;
  const [show, setShow] = useState<"all" | "said" | "answers">("all");
  const list = useRef<HTMLDivElement>(null);
  if (!lines.length && !turns.length)
    return (
      <p className="text-sm text-foreground-soft">
        No speech or questions were recorded.
      </p>
    );
  // With only one side there is nothing to filter.
  const both = lines.length > 0 && turns.length > 0;
  const view = both ? show : lines.length ? "said" : "answers";
  return (
    <div ref={list} className="grid gap-3">
      <div className="sticky top-0 z-10 -my-2 flex flex-wrap items-center justify-between gap-2 bg-background py-2 empty:hidden">
        {both ? (
          <SegmentedControl
            label="Show"
            value={show}
            onValueChange={setShow}
            options={[
              { value: "all", label: "Everything" },
              { value: "said", label: "What was said" },
              { value: "answers", label: "Answers" },
            ]}
          />
        ) : null}
        {view === "said" ? null : <GoToQuestion turns={turns} list={list} />}
      </div>
      {view === "all" ? <CallTimeline record={record} /> : null}
      {view === "said" ? (
        <TranscriptList
          lines={lines}
          other={otherSide(hasInterviewer(record.session))}
          empty="Nothing was transcribed."
        />
      ) : null}
      {view === "answers" ? <Answers record={record} /> : null}
    </div>
  );
}
