import { CirclePlay } from "lucide-react";
import { memo, useMemo, useRef, type ReactNode, type RefObject } from "react";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@renderer/components/ui/message-scroller";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import type {
  LiveComingAnswer,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import { callStatus, hearsThem, pausedNote } from "../session/hearing";
import { canAnswer } from "../settings/answer-route";
import { askedBy, hasInterviewer, heardLine, ownIsRead } from "./asked-by";
import { useQuestionRoom } from "./answer-room";
import { BelowSign } from "./below-sign";
import { Problem, useAttempt } from "../shell/attempt";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "./ask-box";
import { PassedQuestion, withPassed } from "./passed-question";
import { TurnCard } from "./turn-card";
import { useFollowNewest } from "./follow-newest";
import { useShownTurns } from "./shown-turns";
import { QuestionRail } from "./question-rail";
import { CallNotices } from "./call-notices";
import { useWaiting, WaitingQuestions } from "./waiting-questions";

const Message = memo(TurnCard);
const Composer = memo(AskBox);

/** Questions and answers, resting on the newest one. */
function AnswerList(props: {
  list: RefObject<HTMLDivElement | null>;
  turns: readonly LiveTurn[];
  newest: LiveTurn | undefined;
  replaced: ReadonlySet<LiveTurn>;
  onTheirWay: readonly LiveComingAnswer[];
  passed: readonly LiveSuggestion[];
  /** A question waits below. */
  waiting: boolean;
  /** In place of the first question. */
  empty: ReactNode;
}) {
  const { list, turns, newest, passed, onTheirWay } = props;
  const entries = useMemo(() => withPassed(turns, passed), [turns, passed]);
  const lines = useLiveValue((view) => view.lines) ?? [];
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const { pressed = false } =
    onTheirWay.find((entry) => entry.turn === newest) ?? {};
  const own = turns.findLast((turn) => askedBy(turn) === "you")?.id;
  const keeps = (id: string) => ownIsRead(turns.find((turn) => turn.id === id));
  const below = useFollowNewest(list, newest, {
    ...{ pressed, own, keeps },
  });
  return (
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport
          ref={list}
          aria-label="Questions and answers"
          // Their own question can come in above one on its way. What moves then is decided here.
          preserveScrollOnPrepend={false}
          // Lines leaving the pane fade instead of being sliced; over the sign below, whole ones end.
          className="data-fades:[mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-top,0px),black_calc(100%-var(--below,0px)-var(--fade-bottom,0px)),transparent_calc(100%-var(--below,0px)))]"
        >
          <MessageScrollerContent
            // A log, but never read aloud on its own: the other side of the call could hear it.
            aria-live="off"
            className="gap-6 py-2"
          >
            {props.empty}
            {entries.map((entry) =>
              "turn" in entry ? (
                <MessageScrollerItem
                  key={entry.turn.id}
                  messageId={entry.turn.id}
                  className={
                    entry.turn === newest
                      ? "min-h-(--rest) content-start"
                      : undefined
                  }
                >
                  <Message
                    turn={entry.turn}
                    line={heardLine(entry.turn, lines)}
                    interviewer={interviewer}
                    older={entry.turn !== newest}
                    replaced={props.replaced.has(entry.turn)}
                    waiting={props.waiting}
                  />
                </MessageScrollerItem>
              ) : (
                <PassedQuestion key={entry.passed.id} question={entry.passed} />
              ),
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <BelowSign
          list={list}
          newest={newest}
          thinking={
            newest?.status === "done" && onTheirWay.some(({ unsure }) => unsure)
          }
          {...below}
        />
      </MessageScroller>
      <QuestionRail turns={turns} list={list} />
    </MessageScrollerProvider>
  );
}

const STILL = " You can still type a question or add a screenshot.";
/** Nothing is heard, so nothing can appear by itself. */
function notHearing(view: LiveViewState) {
  const status = callStatus(view);
  if (status === "Paused") return pausedNote(view) + STILL;
  return status === "Audio off" ? "Nestor isn’t listening." + STILL : null;
}
const MIC_ONLY =
  "Only your microphone is on, so Nestor can’t hear their questions. You can type one.";
const ASKS = "Their questions appear here, each with an Answer button.";
const EMPTY = {
  automatic: "Answers appear here by themselves when they ask something.",
  suggest: ASKS,
  manual: ASKS,
} as const;

/** An empty chat: what will appear. What has to be set up first stands above it. */
function EmptyChat() {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const deaf = useLiveValue(notHearing);
  const paused = useLiveValue((view) => view.session?.status === "paused");
  const { attempt, problem } = useAttempt();
  const { systemAudio } = useLiveValue((view) => view.settings.capture) ?? {};
  const hears = useLiveValue(hearsThem);
  const ready = useLiveValue(canAnswer);
  if (!mode || !ready) return null;
  const line =
    deaf ??
    (systemAudio
      ? // What the notice above says is not heard can't appear here either.
        hears && EMPTY[mode]
      : MIC_ONLY);
  if (!line) return null;
  return (
    <div className="grid justify-items-start gap-2">
      <p className="text-sm text-muted-foreground">{line}</p>
      {/* The popup's strip has only a sign for it; the call page has the word. */}
      {paused ? (
        <Button
          size="xs"
          variant="soft"
          className="hidden in-[.call-popup]:inline-flex"
          onClick={() =>
            void attempt(() =>
              window.nestor.liveAssistant.runAction("toggle_pause"),
            )
          }
        >
          <CirclePlay />
          Resume
        </Button>
      ) : null}
      <Problem text={problem} />
    </div>
  );
}

/** The newest one. Until the AI has decided that another needs an answer, the one they may be reading stays it. */
function inFront({
  turns,
  onTheirWay,
}: NonNullable<ReturnType<typeof useShownTurns>>) {
  const unsure = onTheirWay.flatMap((one) => (one.unsure ? one.turn : []));
  const all = turns.filter(({ status }) => status !== "skipped");
  return all.findLast((turn) => !unsure.includes(turn)) ?? all.at(-1);
}

export function AnswerChat(props: {
  /** The meeting's reason that the notice above has. */
  told: string | undefined;
}) {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const shown = useShownTurns();
  const { inUse, waits, passed, empty, alone } = useWaiting(shown);
  const ending = !!useLiveValue((view) => view.ending);
  const list = useRef<HTMLDivElement>(null);
  const waiting = useRef<HTMLDivElement>(null);
  const newest = shown ? inFront(shown) : undefined;
  const rooms = useQuestionRoom({ list, waiting, newest, alone });
  if (!shown || !mode) return null;
  const { turns, onTheirWay, replaced } = shown;
  return (
    <>
      {ending ? null : (
        <CallNotices waiting={waits.length > 0} told={props.told} />
      )}
      {/* Once the call ends there is nothing left to answer. */}
      <fieldset disabled={ending} className="contents">
        {/* The scrollbar has its own lane past the column, so the edges line up and never move. */}
        <section
          aria-label="Answer chat"
          className={cn(
            "group/chat relative -mr-2 flex-1 popup-short:popup-picking:min-h-6",
            // Two lines, and the sign that there are more.
            alone ? "min-h-0" : "min-h-20 popup-short:min-h-7",
          )}
        >
          <AnswerList
            list={list}
            turns={turns}
            newest={newest}
            replaced={replaced}
            onTheirWay={onTheirWay}
            passed={passed}
            waiting={waits.length > 0}
            empty={empty ? <EmptyChat /> : null}
          />
        </section>
        <WaitingQuestions
          box={waiting}
          rooms={rooms}
          waits={waits}
          inUse={inUse}
        />
        <Composer />
      </fieldset>
    </>
  );
}
