import type { LiveSessionRecord } from "@nestor/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { hasInterviewer, heardLine, otherSide } from "../chat/asked-by";
import { TurnCard } from "../chat/turn-card";
import { TranscriptList } from "../session/transcript-list";
import { callQuestions, type CallQuestion } from "./call-questions";
import { CallPictures, turnPictures } from "./call-picture";
import { CallTiming } from "./call-timing";
import { CallTimeline } from "./call-timeline";
import { useQuestionInView } from "./question-in-view";
import { QuestionList, QuestionMenu } from "./question-list";

type View = "all" | "said" | "answers";

function Answers({ record }: { record: LiveSessionRecord }) {
  const interviewer = hasInterviewer(record.session);
  return (
    <ol aria-label="Answers" className="grid gap-6">
      {record.turns.map((turn) => (
        <li
          key={turn.id}
          data-place={turn.id}
          className="min-w-0 scroll-mt-14 rounded-(--radius-button) outline-none"
        >
          <TurnCard
            review
            turn={turn}
            line={heardLine(turn, record.lines)}
            interviewer={interviewer}
            saved={
              <CallPictures pictures={turnPictures(record.pictures, turn.id)} />
            }
          />
        </li>
      ))}
    </ol>
  );
}

function Talk({ record, view }: { record: LiveSessionRecord; view: View }) {
  if (view === "all") return <CallTimeline record={record} />;
  if (view === "answers") return <Answers record={record} />;
  return (
    <TranscriptList
      lines={record.lines}
      other={otherSide(hasInterviewer(record.session))}
      empty="Nothing was transcribed."
    />
  );
}

/** Only what this view shows. */
const shownIn = (view: View) => (question: CallQuestion) =>
  view === "all" || !!(view === "said" ? question.line : question.turn);

/** The whole call in order, or only what was said, or only the answers, with its questions beside it. */
export function Conversation(props: {
  record: LiveSessionRecord;
  /** The line to open it at. */
  openAt: string | null;
}) {
  const { record, openAt } = props;
  const { lines, turns } = record;
  const [show, setShow] = useState<View>("all");
  const root = useRef<HTMLDivElement>(null);
  // With only one side there is nothing to filter.
  const both = lines.length > 0 && turns.length > 0;
  const view = both ? show : lines.length ? "said" : "answers";
  const questions = useMemo(
    () => callQuestions(record).filter(shownIn(view)),
    [record, view],
  );
  const { current, go } = useQuestionInView(root, questions, view);
  const asked = useRef(openAt);
  useEffect(() => {
    const line = asked.current;
    asked.current = null;
    if (line) go({ id: "", title: "", at: "", ...find(questions, line), line });
  }, [questions, go]);
  if (!lines.length && !turns.length)
    return (
      <p className="text-sm text-foreground-soft">
        No speech or questions were recorded.
      </p>
    );
  const list = { questions, current, go };
  const many = questions.length > 1;
  return (
    <div className="grid gap-x-10 @min-[54rem]/review:grid-cols-[minmax(0,1fr)_20rem] @min-[84rem]/review:grid-cols-[minmax(0,1fr)_24rem]">
      <div ref={root} className="grid min-w-0 content-start gap-3">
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
          {many ? (
            <div className="@min-[54rem]/review:hidden">
              <QuestionMenu {...list} />
            </div>
          ) : null}
        </div>
        <CallTiming record={record} />
        <Talk record={record} view={view} />
      </div>
      {many ? (
        <div className="sticky top-2 hidden max-h-[calc(100dvh-9rem)] grid-rows-[minmax(0,1fr)] self-start @min-[54rem]/review:grid">
          <QuestionList {...list} />
        </div>
      ) : null}
    </div>
  );
}

const find = (questions: readonly CallQuestion[], line: string) =>
  questions.find((question) => question.line === line);
