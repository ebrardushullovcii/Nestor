import { memo, useMemo, useRef, type ReactNode, type RefObject } from "react";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@renderer/components/ui/message-scroller";
import { cn } from "@renderer/lib/utils";
import type {
  LiveComingAnswer,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import { askedBy, hasInterviewer, heardLine, ownIsRead } from "./asked-by";
import { useQuestionRoom } from "../questions/question-room";
import { AutomaticProgress } from "./automatic-progress";
import { BelowSign } from "./below-sign";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "../ask/ask-box";
import { EmptyChat } from "./empty-chat";
import { PassedQuestions, withPassed } from "../questions/unanswered-questions";
import { TurnCard } from "./turn-card";
import { useFollowNewest } from "./follow-newest";
import { useShownTurns } from "./shown-turns";
import { QuestionRail } from "./question-rail";
import { CallNotices } from "../readiness/call-notices";
import { useWaiting, WaitingQuestions } from "../questions/waiting-questions";
import { useChatKey } from "../ask/chat-keys";

const SCROLL = ["up", "down"] as const;
/** Of the pane, so the last lines before a step are still there after it. */
const STEP = 0.8;

function useScrollKeys(
  list: RefObject<HTMLDivElement | null>,
  moved: (pane: HTMLElement) => void,
) {
  // The scroll shortcuts, from the meeting, where the mouse can't reach the pane.
  const hidden = useLiveValue((view) => view.windowHidden || view.layerHidden);
  useChatKey(SCROLL, ({ key }) => {
    const pane = list.current;
    if (!pane) return;
    const top = (key === "up" ? -STEP : STEP) * pane.clientHeight;
    if (!hidden && !document.hidden)
      return pane.scrollBy({ top, behavior: "smooth" });
    pane.scrollBy({ top, behavior: "instant" });
    moved(pane);
  });
}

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
  useScrollKeys(list, below.moved);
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
            // As tall as the pane, and the messages run on below it: so a message can take
            // the pane's height in %. The line after them is the space below the last one.
            className="h-full gap-6 pt-2 after:-mt-6 after:h-2 after:shrink-0 after:content-['']"
          >
            {props.empty}
            {entries.map((entry) =>
              "turn" in entry ? (
                <MessageScrollerItem
                  key={entry.turn.id}
                  messageId={entry.turn.id}
                  className={
                    entry.turn === newest
                      ? "min-h-[calc(100%+0.5rem+var(--rest,0px))] content-start"
                      : undefined
                  }
                >
                  <Message
                    turn={entry.turn}
                    waitingFor={
                      onTheirWay.find((one) => one.turn === entry.turn)
                        ?.waitingFor
                    }
                    line={heardLine(entry.turn, lines)}
                    interviewer={interviewer}
                    older={entry.turn !== newest}
                    replaced={props.replaced.has(entry.turn)}
                    waiting={props.waiting}
                  />
                </MessageScrollerItem>
              ) : (
                <PassedQuestions
                  key={entry.passed[0]?.id}
                  questions={entry.passed}
                />
              ),
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <BelowSign list={list} newest={newest} {...below} />
      </MessageScroller>
      <QuestionRail turns={turns} list={list} />
    </MessageScrollerProvider>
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

/** First question at the top. Subsequent ones grow below the previous answer. */
function questionProgress(
  { turns, onTheirWay }: NonNullable<ReturnType<typeof useShownTurns>>,
  { automatic, empty }: { automatic: boolean; empty: boolean },
) {
  const fallback = empty ? <EmptyChat /> : null;
  const pending = onTheirWay.findLast((one) => !!one.waitingFor);
  if (!automatic || (pending && turns.includes(pending.turn))) return fallback;
  return <AutomaticProgress pending={pending} fallback={fallback} />;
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
  const progress = questionProgress(shown, {
    automatic: mode === "automatic" && !ending && !waits.length,
    empty,
  });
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
            empty={empty ? progress : null}
          />
        </section>
        {!empty ? progress : null}
        <WaitingQuestions
          box={waiting}
          rooms={rooms}
          waits={waits}
          inUse={inUse}
        />
        <Composer
          card={waits.length === 1 && !inUse.editing ? waits[0] : undefined}
        />
      </fieldset>
    </>
  );
}
