import { memo } from "react";
import { cn } from "@renderer/lib/utils";

import { AudioLines, MessagesSquare } from "lucide-react";
import {
  callStatus,
  ENDING_NOTE,
  hearingProblem,
  pausedNote,
  saidByStatus,
} from "./hearing";

import { AnswerChat } from "../conversation/popup-chat";
import { keepCursor } from "../conversation/cursor";

import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { answerRoute } from "../settings/answer-route";
import { LoadingNote } from "../shell/loading-note";
import { CallProblem } from "./call-problem";
import { useCallProblem } from "./use-call-problem";
import { CallReference } from "./call-reference";
import { CallControls } from "./call-controls";
import { hasInterviewer, otherSide } from "../conversation/asked-by";
import { TranscriptList } from "./transcript-list";

const Transcript = memo(TranscriptList);
/** The transcript and answer pane titles: an icon and a small bold label. */
const PANE_TITLE =
  "flex items-center gap-2 text-(length:--text-small) font-semibold";

function CallHeader(props: {
  view: LiveViewState;
  rail: boolean;
  status: string;
}) {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-(--border-subtle) px-4 py-2">
      {props.view.ending ? (
        <LoadingNote className="min-h-8 text-sm">{ENDING_NOTE}</LoadingNote>
      ) : (
        <CallControls view={props.view}>
          {/* The full sidebar shows it. After the buttons, which stay put. */}
          {props.rail ? (
            <span className="text-xs text-muted-foreground">
              {props.status}
            </span>
          ) : null}
        </CallControls>
      )}
    </header>
  );
}

/** Why there is no line yet. What the notice beside it explains, it only names. */
function nothingSaid(view: LiveViewState) {
  if (view.session?.status === "paused") return pausedNote(view);
  const problem = hearingProblem(view);
  if (!problem) return "Waiting for someone to speak…";
  return saidByStatus(problem) ? problem.message : problem.status + ".";
}

/** The running call: transcript on one side, answers and the ask box on the other. */
function CallView(props: {
  visible: boolean;
  rail: boolean;
  view: LiveViewState;
}) {
  const { view } = props;
  const session = view.session;
  const notice = useCallProblem();
  if (!session) return null;
  const status = callStatus(view);
  const silent = status === "Audio off";
  return (
    <div
      className="flex min-h-full flex-col min-[760px]:h-full"
      onMouseDown={keepCursor}
    >
      <CallHeader view={view} rail={props.rail} status={status} />
      <CallProblem notice={notice} className="mx-4 my-2" />
      <div className="grid min-h-0 flex-1 min-[760px]:grid-cols-[minmax(18rem,34fr)_minmax(0,66fr)]">
        <section
          aria-label={session.job ? "Call reference" : "Transcript"}
          className="flex max-h-72 min-h-0 min-w-0 flex-col border-b border-(--border-subtle) bg-(--surface-muted) min-[760px]:max-h-none min-[760px]:border-r min-[760px]:border-b-0"
        >
          <CallReference
            brief={view.brief}
            context={session.context}
            ready={answerRoute(view.status, session.interview).ready}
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
                other={otherSide(hasInterviewer(session))}
                speakerName={captionSpeaker(view)}
                captions={view.captions}
                empty={
                  silent
                    ? "Nestor isn’t listening, so there is no transcript."
                    : nothingSaid(view)
                }
              />
            </div>
          </CallReference>
        </section>
        <AnswerPane told={notice.told} />
      </div>
    </div>
  );
}
// Keep the composer mounted while another tab is open, and catch up on return.
export const LiveCallView = memo(CallView, (_previous, next) => !next.visible);

function AnswerPane({ told }: { told: string | undefined }) {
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
      <div className="@container mx-auto flex min-h-96 w-full max-w-200 flex-1 flex-col gap-2 px-5 py-4 min-[760px]:min-h-0">
        <AnswerChat told={told} />
      </div>
    </section>
  );
}
