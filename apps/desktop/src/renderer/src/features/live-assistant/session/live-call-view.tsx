import { memo, useContext } from "react";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { OpenSettings } from "../settings/open-settings";
import { cn } from "@renderer/lib/utils";

import { AudioLines, MessagesSquare } from "lucide-react";
import { callStatus, hearingProblem, LISTENING } from "./hearing";

import { LIVE_TECHNICAL_INTERVIEWS } from "@nestor/contracts";
import { AnswerChat } from "../popup/popup-chat";

import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { SightFix } from "../meeting/sight-fix";
import { CallReference } from "./call-reference";
import { CallControls } from "./call-controls";
import { TranscriptList } from "./transcript-list";

const Transcript = memo(TranscriptList);
/** The transcript and answer pane titles: an icon and a small bold label. */
const PANE_TITLE =
  "flex items-center gap-2 text-(length:--text-small) font-semibold";

function Problems({ view }: { view: LiveViewState }) {
  const screenshot = view.screenshotProblem;
  return screenshot ? (
    <div className="px-4 py-2">
      <SightFix
        problem={screenshot}
        wholeTab={() =>
          window.nestor.liveAssistant.screenshotWholeTab(screenshot.question)
        }
      />
    </div>
  ) : null;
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

/** Beside the empty transcript, where the missing sound is noticed. */
function AudioFix() {
  const open = useContext(OpenSettings);
  return open ? (
    <Button
      size="sm"
      variant="secondary"
      className="mt-3"
      onClick={() => open("audio")}
    >
      Open audio settings
    </Button>
  ) : null;
}

/** Said here only when the sidebar isn't showing it, or something is wrong. */
function HeaderStatus(props: { rail: boolean; status: string }) {
  const { rail, status } = props;
  if (!rail && (LISTENING.has(status) || status === "Paused")) return null;
  return <span className="text-xs text-muted-foreground">{status}</span>;
}

/** The running call: transcript on one side, answers and the ask box on the other. */
function CallView(props: {
  visible: boolean;
  rail: boolean;
  view: LiveViewState;
}) {
  const { view } = props;
  const session = view.session;
  if (!session) return null;
  const route = answerRoute(view);
  const status = callStatus(view);
  const silent = status === "Audio off";
  return (
    <div className="flex min-h-full flex-col min-[760px]:h-full">
      <header className="flex shrink-0 items-center gap-3 border-b border-(--border-subtle) px-4 py-2">
        <HeaderStatus rail={props.rail} status={status} />
        <CallControls view={view} />
      </header>
      <Problems view={view} />
      {!route.ready && route.detail ? (
        <RouteNotice detail={route.detail} />
      ) : null}
      <div className="grid min-h-0 flex-1 min-[760px]:grid-cols-[minmax(18rem,34fr)_minmax(0,66fr)]">
        <section
          aria-label={session.job ? "Call reference" : "Transcript"}
          className="flex max-h-72 min-h-0 min-w-0 flex-col border-b border-(--border-subtle) bg-(--surface-muted) min-[760px]:max-h-none min-[760px]:border-r min-[760px]:border-b-0"
        >
          <CallReference
            brief={view.brief}
            context={session.context}
            ready={view.status.answer.ready}
            quiet={silent}
          >
            {!view.brief?.facts.job.id ? (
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
                  silent
                    ? "Nestor isn’t listening, so there is no transcript. You can still type a question or add a screenshot."
                    : (hearingProblem(view.sound, view.lanes)?.message ??
                      "Waiting for someone to speak…")
                }
              />
              {silent && !view.lines.length ? <AudioFix /> : null}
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
      <header className="flex h-10 shrink-0 border-b border-(--border-subtle)">
        <h2 className={cn(PANE_TITLE, "mx-auto w-full max-w-200 px-5")}>
          <MessagesSquare className="size-4 text-primary" />
          Answers
        </h2>
      </header>
      {/* One column, so the question, its answer and the box share both edges. */}
      <div className="mx-auto flex min-h-96 w-full max-w-200 flex-1 flex-col gap-2 px-5 py-4 min-[760px]:min-h-0">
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
