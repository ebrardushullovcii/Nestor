import { AnswerContext } from "../answering/answer-context";
import { memo, useContext } from "react";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { OpenSettings } from "../settings/open-settings";
import { cn } from "@renderer/lib/utils";

import { AudioLines, MessagesSquare } from "lucide-react";
import { callStatus } from "./call-status";

import { LIVE_TECHNICAL_INTERVIEWS, type LiveSpeaker } from "@nestor/contracts";
import { AnswerChat } from "../popup/popup-chat";

import type { CaptureProblems } from "../transcription/use-call-capture";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { CallReference } from "./call-reference";
import { CallControls } from "./call-controls";
import { TranscriptList } from "./transcript-list";

const Transcript = memo(TranscriptList);
const SOURCE = { me: "Microphone", them: "Call audio" } as const;
/** The transcript and answer pane titles: an icon and a small bold label. */
const PANE_TITLE =
  "flex items-center gap-2 text-(length:--text-small) font-semibold";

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
    <ul role="alert" className="grid gap-1 px-4 py-1 text-sm text-destructive">
      {problems.map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

/**
 * Answers need setup (a key or a custom address): a calm notice with the way
 * to fix it, as on the call setup screen, not a sentence in the error colour
 * (C2). Typing and screenshots still work meanwhile.
 */
function RouteNotice(props: { detail: string }) {
  const open = useContext(OpenSettings);
  return (
    <Alert variant="warning" className="mx-4 my-2 w-auto">
      <AlertDescription>
        {props.detail}
        {open ? (
          <Button variant="link" onClick={() => open("model")}>
            Open AI model settings
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** The running call: transcript on one side, answers and the ask box on the other. */
function CallView(props: {
  visible: boolean;
  rail: boolean;
  view: LiveViewState;
  capture: CaptureProblems;
}) {
  const { view } = props;
  const session = view.session;
  if (!session) return null;
  const route = answerRoute(view);
  return (
    <div className="flex min-h-full flex-col min-[760px]:h-full">
      <header className="flex shrink-0 items-center gap-3 border-b border-(--border-subtle) px-3 py-2">
        {props.rail || Object.keys(props.capture).length ? (
          <span className="text-xs text-muted-foreground">
            {Object.keys(props.capture).length
              ? "Audio issue"
              : callStatus(view)}
          </span>
        ) : null}
        <CallControls view={view} />
      </header>
      <Problems view={view} capture={props.capture} />
      {!route.ready && route.detail ? (
        <RouteNotice detail={route.detail} />
      ) : null}
      <div className="grid min-h-0 flex-1 min-[760px]:grid-cols-[minmax(17rem,43fr)_minmax(0,57fr)]">
        <section
          aria-label={view.brief ? "Call reference" : "Transcript"}
          className="flex max-h-72 min-h-0 min-w-0 flex-col border-b border-(--border-subtle) bg-(--surface-muted) min-[760px]:max-h-none min-[760px]:border-r min-[760px]:border-b-0"
        >
          <CallReference
            brief={view.brief}
            context={session.context}
            ready={view.status.answer.ready}
          >
            {!view.brief ? (
              <h2
                className={cn(
                  PANE_TITLE,
                  "h-10 shrink-0 border-b border-(--border-subtle) px-4",
                )}
              >
                <AudioLines className="size-4 text-primary" />
                Transcript
              </h2>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto p-4 [overflow-wrap:anywhere]">
              <Transcript
                lines={view.lines}
                speakerName={captionSpeaker(view)}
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
        <AnswerPane />
      </div>
    </div>
  );
}
// Keep the composer mounted while another tab is open, and catch up on return.
export const LiveCallView = memo(CallView, (_previous, next) => !next.visible);

function AnswerPane() {
  return (
    <section
      aria-label="Answers"
      className="flex min-h-0 min-w-0 flex-col bg-(--surface-panel)"
    >
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-(--border-subtle) pr-3 pl-4">
        <h2 className={PANE_TITLE}>
          <MessagesSquare className="size-4 text-primary" />
          Answers
        </h2>
        <AnswerContext />
      </header>
      <div className="flex min-h-96 min-[760px]:min-h-0 flex-1 flex-col gap-2 p-3">
        <AnswerChat />
      </div>
    </section>
  );
}

function answerRoute(view: LiveViewState) {
  const route = LIVE_TECHNICAL_INTERVIEWS.includes(
    view.session?.interview ?? "general",
  )
    ? (view.status.overrides?.technical ?? view.status.answer)
    : view.status.answer;

  return route;
}
