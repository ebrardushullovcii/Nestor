import { memo, type ReactNode, useState } from "react";
import { MessagesSquare } from "lucide-react";
import type { LiveInterviewBrief } from "@nestor/contracts";
import { cn } from "@renderer/lib/utils";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import {
  callStatus,
  ENDING_NOTE,
  hearingProblem,
  isDeaf,
  pausedNote,
  saidByStatus,
} from "../readiness/hearing";
import { AnswerChat } from "../chat/answer-chat";
import { CallDot } from "../popup/call-dot";
import { keepCursor } from "../ask/cursor";
import { captionSpeaker, type LiveViewState } from "../state/apply-live-event";
import { answerRoute } from "../models/answer-route";
import { LoadingNote } from "../shared/loading-note";
import { CallProblem, useCallProblem } from "../readiness/call-problem";
import { CallControls } from "./call-controls";
import { hasInterviewer, otherSide } from "../chat/asked-by";
import { TranscriptList } from "./transcript-list";
import { JobPanel } from "../prep/job-brief";
import { CALL_TAB, CALL_TABS } from "../shared/call-tabs";

const Transcript = memo(TranscriptList);
/** The answers' title: an icon and a small bold label. */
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
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CallDot status={props.status} />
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
  if (problem.state === "stopped")
    return problem.status + ". Nestor keeps the sound.";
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
  const silent = isDeaf(status);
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
              // As the tab it is once the call has a job.
              <div
                className={cn(
                  CALL_TABS,
                  "shrink-0 border-b border-(--border-subtle)",
                )}
              >
                <h2 className="-mb-px flex items-center border-b-2 border-primary text-(length:--text-small) font-semibold text-primary">
                  Transcript
                </h2>
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto p-4 scroll-edge-shadow [--scroll-edge-inset:1rem] [overflow-wrap:anywhere]">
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

type Section = "live" | "job";
const SECTIONS: { value: Section; label: string }[] = [
  { value: "live", label: "Transcript" },
  { value: "job", label: "The job" },
];

/** The transcript, and beside it the job's brief when the call has a job. */
function CallReference(props: {
  brief: LiveInterviewBrief | null | undefined;
  context: string;
  ready: boolean;
  /** Nothing is being heard, so the brief is the more useful side to open on. */
  quiet: boolean;
  children: ReactNode;
}) {
  const { brief, context, ready, children, quiet } = props;
  const [selected, select] = useState<Section>();
  const section = selected ?? (quiet ? "job" : "live");
  if (!brief?.facts.job.id) return children;
  return (
    <>
      <SegmentedControl
        variant="tabs"
        label="Call view"
        value={section}
        className={CALL_TABS + " gap-4 px-4"}
        segmentClassName={CALL_TAB}
        onValueChange={select}
        options={SECTIONS}
      />
      {section === "live" ? (
        children
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto p-4 scroll-edge-shadow [--scroll-edge-inset:1rem]"
          // Someone who started using the brief stays on it when speech starts.
          onFocusCapture={() => select(section)}
        >
          <JobPanel context={context} brief={brief} ready={ready} />
        </div>
      )}
    </>
  );
}
