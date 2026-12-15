import { memo, useEffect, useRef } from "react";
import { AudioLines, MessagesSquare } from "lucide-react";
import { callStatus } from "./call-status";
import { QuestionMode } from "./question-mode";
import { LIVE_TECHNICAL_INTERVIEWS, type LiveSpeaker } from "@nestor/contracts";
import { AskBox } from "../ask/ask-box";
import { SuggestionList } from "../ask/suggestion-list";
import type { CaptureProblems } from "../capture/use-call-capture";
import type { LiveViewState } from "../state/apply-live-event";
import { CallReference } from "./call-reference";
import { CallControls } from "./call-controls";
import { TranscriptList } from "./transcript-list";
import { TurnCard } from "./turn-card";

const Answer = memo(TurnCard);
const Transcript = memo(TranscriptList);
const Composer = memo(AskBox);
const Suggestions = memo(SuggestionList);
const SOURCE = { me: "Microphone", them: "Call audio" } as const;

function Problems(props: { view: LiveViewState; capture: CaptureProblems }) {
  const problems = (["me", "them"] as LiveSpeaker[]).flatMap((speaker) => {
    const detail =
      props.capture[speaker] ??
      (props.view.lanes[speaker]?.state === "error"
        ? props.view.lanes[speaker]?.detail
        : null);
    return detail ? [`${SOURCE[speaker]}: ${detail}`] : [];
  });
  if (props.view.screenshotError) problems.push(props.view.screenshotError);
  if (problems.length === 0) return null;
  return (
    <ul role="alert" className="grid gap-1 text-sm text-destructive">
      {problems.map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

/** The running call: transcript on one side, answers and the ask box on the other. */
function CallView(props: {
  visible: boolean;
  view: LiveViewState;
  capture: CaptureProblems;
}) {
  const { view } = props;
  const session = view.session;
  if (!session) return null;
  const route = LIVE_TECHNICAL_INTERVIEWS.includes(
    session.interview ?? "general",
  )
    ? (view.status.overrides?.technical ?? view.status.answer)
    : view.status.answer;

  return (
    <div className="mx-auto flex min-h-full max-w-472 flex-col gap-3 p-4 lg:h-full">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-(--surface-panel-border) pb-3">
        <div>
          <h1
            data-page-title
            className="font-display text-(length:--text-page-title-compact) font-semibold leading-tight text-(--headline-primary) [overflow-wrap:anywhere]"
          >
            {session.title}
          </h1>
          <p className="text-xs text-muted-foreground">
            {Object.keys(props.capture).length
              ? "Audio issue"
              : callStatus(view)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <QuestionMode mode={view.settings.questions.mode} />
          <CallControls view={view} />
        </div>
      </header>
      <Problems view={view} capture={props.capture} />
      {!route.ready ? (
        <p role="alert" className="text-sm text-destructive">
          {route.detail}
        </p>
      ) : null}
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section
          aria-label={view.brief ? "Call reference" : "Transcript"}
          className="flex max-h-72 min-h-0 min-w-0 flex-col rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) lg:max-h-none"
        >
          <CallReference
            brief={view.brief}
            context={session.context}
            ready={view.status.answer.ready}
            lineCount={view.lines.length}
          >
            {!view.brief ? (
              <h2 className="flex items-center gap-2 border-b border-(--surface-panel-border) px-4 py-3 font-semibold">
                <AudioLines className="size-4 text-primary" />
                Transcript
              </h2>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto p-4 [overflow-wrap:anywhere]">
              <Transcript
                lines={view.lines}
                captions={view.captions}
                empty={
                  callStatus(view) === "Audio off"
                    ? "Audio is off. You can still type a question or take a screenshot."
                    : "Waiting for speech…"
                }
              />
            </div>
          </CallReference>
        </section>
        <AnswerPane turns={view.turns} suggestions={view.suggestions} />
      </div>
    </div>
  );
}
// Keep the composer mounted while another tab is open, and catch up on return.
export const LiveCallView = memo(CallView, (_previous, next) => !next.visible);

const AnswerPane = memo(function AnswerPane(
  view: Pick<LiveViewState, "turns" | "suggestions">,
) {
  const turns = [...view.turns].reverse();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [turns[0]?.id, view.suggestions[0]?.id]);
  return (
    <section
      aria-label="Answers"
      className="flex min-h-0 min-w-0 flex-col rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel)"
    >
      <h2 className="flex items-center gap-2 border-b border-(--surface-panel-border) px-4 py-3 font-semibold">
        <MessagesSquare className="size-4 text-primary" />
        Answers
      </h2>
      <div
        ref={list}
        className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto p-4 [overflow-wrap:anywhere]"
      >
        <Suggestions suggestions={view.suggestions} />
        {!turns.length && !view.suggestions.length ? (
          <p className="text-sm text-foreground-soft">
            Ask a question below or use a screenshot to get an answer.
          </p>
        ) : null}
        {turns.map((turn) => (
          <Answer key={turn.id} turn={turn} />
        ))}
      </div>
      <div className="border-t border-(--surface-panel-border) p-4">
        <Composer disabled={false} />
      </div>
    </section>
  );
});
