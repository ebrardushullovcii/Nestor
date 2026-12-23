import { memo, useMemo, useRef, type ReactNode, type RefObject } from "react";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@renderer/components/ui/message-scroller";
import type {
  LiveComingAnswer,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import { callStatus } from "../session/hearing";
import { answerRoute } from "../settings/answer-route";
import { activeShortcut } from "../settings/shortcut-labels";
import { CurrentQuestion, standsAlone } from "./current-question";
import { hasInterviewer, heardLine } from "./asked-by";
import { halved, useQuestionRoom, type QuestionRoom } from "./answer-room";
import { BelowSign } from "./below-sign";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "./ask-box";
import { PassedQuestion, withPassed } from "./passed-question";
import { SuggestionList, useQuestionInUse } from "./suggestion-list";
import { TurnCard } from "./turn-card";
import { useFollowNewest } from "./follow-newest";
import { useShownTurns } from "./shown-turns";
import { QuestionRail } from "./question-rail";
import { CallNotices } from "./call-notices";

const Message = memo(TurnCard);
const Suggestions = memo(SuggestionList);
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
  const unsure = onTheirWay.some(
    (entry) => entry.turn === newest && entry.unsure,
  );
  const below = useFollowNewest(list, newest, unsure);
  return (
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport
          ref={list}
          aria-label="Questions and answers"
          // Lines leaving the pane fade instead of being sliced.
          className="[mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-top,0px),black_calc(100%-var(--sign,0px)-var(--fade-bottom,0px)),transparent_calc(100%-var(--sign,0px)))]"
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
        <BelowSign list={list} newest={newest} {...below} />
      </MessageScroller>
      <QuestionRail turns={turns} list={list} />
    </MessageScrollerProvider>
  );
}

const NOT_HEARING =
  "Nestor isn’t listening. You can still type a question or add a screenshot.";
const EMPTY = {
  automatic: "Answers appear here by themselves when they ask something.",
  suggest: "Their questions appear here. Press Answer to get one.",
  manual: "Press Answer now, or type a question below.",
} as const;

/** An empty chat: what will appear. What has to be set up first stands above it. */
function EmptyChat() {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const deaf = useLiveValue(callStatus) === "Audio off";
  const ready = useLiveValue(
    (view) => answerRoute(view.status, view.session?.interview).ready,
  );
  if (!mode || !ready) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {deaf ? NOT_HEARING : EMPTY[mode]}
    </p>
  );
}

/** Below the answers: what waits for the person to answer it. */
function Waiting(props: {
  box: RefObject<HTMLDivElement | null>;
  room: QuestionRoom;
  waits: readonly LiveSuggestion[];
  inUse: ReturnType<typeof useQuestionInUse>;
}) {
  const { room, waits } = props;
  const sendShortcut = useLiveValue((view) =>
    activeShortcut(view, "send_suggestion"),
  );
  const dismissShortcut = useLiveValue((view) =>
    activeShortcut(view, "dismiss_suggestion"),
  );
  const ending = !!useLiveValue((view) => view.ending);
  // What "Answer" would answer, while no card shows it: in Manual, above an older question, or added too late to an answer.
  const saying = useLiveValue(
    (view) =>
      standsAlone(view) &&
      (view.settings.questions.mode === "manual" ||
        !!waits.length ||
        !!view.currentQuestion?.adds),
  );
  const both = !!saying && waits.length > 0;
  const each = useMemo(() => (both ? halved(room) : room), [both, room]);
  return (
    <div
      ref={props.box}
      style={{ maxHeight: room.opened }}
      className="-mr-2 flex min-w-0 min-h-11 flex-col gap-2 overflow-y-auto *:shrink-0 overscroll-contain empty:hidden scroll-edge-shadow [--scroll-edge-inset:0px] after:-mt-2 [overflow-wrap:anywhere] popup-short:gap-0 popup-short:after:mt-0 popup-short:[overflow-anchor:none] popup-picking:hidden"
    >
      {saying ? <CurrentQuestion room={each} /> : null}
      {ending ? null : (
        <Suggestions
          suggestions={waits}
          inUse={props.inUse}
          room={each}
          sendShortcut={sendShortcut}
          dismissShortcut={dismissShortcut}
        />
      )}
    </div>
  );
}

export function AnswerChat(props: {
  /** The meeting's reason that the notice above has. */
  told: string | undefined;
}) {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const shown = useShownTurns();
  const suggestions = shown?.suggestions;
  const inUse = useQuestionInUse();
  const { editing, held } = inUse;
  const [waits, passed] = useMemo(() => {
    const stays = ({ id, passed: over }: LiveSuggestion) =>
      !over || id === editing || id === held;
    const list = suggestions ?? [];
    return [list.filter(stays), list.filter((entry) => !stays(entry))];
  }, [suggestions, editing, held]);
  const ending = !!useLiveValue((view) => view.ending);
  const list = useRef<HTMLDivElement>(null);
  const waiting = useRef<HTMLDivElement>(null);
  const newest = shown?.turns.findLast((turn) => turn.status !== "skipped");
  const room = useQuestionRoom(list, waiting, newest);
  if (!shown || !mode) return null;
  const { turns, onTheirWay, replaced } = shown;
  const empty = !turns.length && !shown.suggestions.length;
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
          className="relative -mr-2 min-h-12 flex-1 popup-short:popup-picking:min-h-6"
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
        <Waiting box={waiting} room={room} waits={waits} inUse={inUse} />
        <Composer />
      </fieldset>
    </>
  );
}
