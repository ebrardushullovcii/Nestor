import { ArrowDown } from "lucide-react";
import { memo, useMemo, useRef, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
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
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";
import { MeetingBar } from "../meeting/meeting-bar";
import { callStatus } from "../session/hearing";
import { SetupNeeded } from "../settings/setup-needed";
import { HearingNotice, useHearingProblem } from "../session/hearing-notice";
import { answerRoute } from "../settings/answer-route";
import { activeShortcut } from "../settings/shortcut-labels";
import { CurrentQuestion } from "./current-question";
import { hasInterviewer } from "./asked-by";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "./ask-box";
import { PassedQuestion, withPassed } from "./passed-question";
import { SuggestionList, useQuestionInUse } from "./suggestion-list";
import { TurnCard } from "./turn-card";
import { useFollowNewest } from "./follow-newest";
import { useShownTurns } from "./shown-turns";
import { QuestionRail } from "./question-rail";
import { ShortcutNotice } from "../popup/shortcut-notice";

const Message = memo(TurnCard);
const Suggestions = memo(SuggestionList);
const Composer = memo(AskBox);

/** The name the transcript has for the speech this turn answers. */
const speakerOf = (turn: LiveTurn, lines: readonly LiveTranscriptLine[]) =>
  turn.utteranceId
    ? lines.findLast((line) => line.utteranceId === turn.utteranceId)
        ?.speakerName
    : undefined;

/** Questions and answers, resting on the newest one. */
function AnswerList(props: {
  turns: readonly LiveTurn[];
  onTheirWay: readonly LiveComingAnswer[];
  passed: readonly LiveSuggestion[];
  /** A question waits below. */
  waiting: boolean;
  /** In place of the first question. */
  empty: ReactNode;
}) {
  const { turns, passed, onTheirWay } = props;
  const entries = useMemo(() => withPassed(turns, passed), [turns, passed]);
  const list = useRef<HTMLDivElement>(null);
  const lines = useLiveValue((view) => view.lines) ?? [];
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const newest = turns.findLast((turn) => turn.status !== "skipped");
  const unsure = onTheirWay.some((entry) => entry.turn === newest && entry.unsure);
  const { behind, catchUp } = useFollowNewest(list, newest, unsure);
  return (
    <MessageScrollerProvider>
      <MessageScroller>
        <MessageScrollerViewport
          ref={list}
          aria-label="Questions and answers"
          // Lines leaving the pane fade instead of being sliced.
          className="[mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-top,0px),black_calc(100%-var(--fade-bottom,0px)),transparent)]"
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
                    name={speakerOf(entry.turn, lines)}
                    interviewer={interviewer}
                    older={entry.turn !== newest}
                    waiting={props.waiting}
                  />
                </MessageScrollerItem>
              ) : (
                <PassedQuestion key={entry.passed.id} question={entry.passed} />
              ),
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        {behind ? (
          <Button
            type="button"
            size="xs"
            className="absolute bottom-1 left-1/2 -translate-x-1/2 shadow-sm"
            onClick={catchUp}
          >
            <ArrowDown />
            {newest?.answer ? "New answer" : "New question"}
          </Button>
        ) : null}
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

/** An empty chat: what will appear, or in its place what has to be set up first. */
function EmptyChat() {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const deaf = useLiveValue(callStatus) === "Audio off";
  const ready = useLiveValue(
    (view) => answerRoute(view.status, view.session?.interview).ready,
  );
  return (
    <div className="grid gap-2">
      <SetupNeeded />
      {mode && ready ? (
        <p className="text-sm text-muted-foreground">
          {deaf ? NOT_HEARING : EMPTY[mode]}
        </p>
      ) : null}
    </div>
  );
}

/** What is wrong with the sound, the meeting, or the shortcuts. */
function CallNotices(props: {
  waiting: boolean;
  told: string | undefined;
}) {
  const { waiting, told } = props;
  const unheard = useHearingProblem();
  const soundProblem = !!unheard && unheard.state !== "quiet";
  return (
    <>
      <HearingNotice />
      {/* A muted microphone must not hide the meeting. Only a short popup has no room for both. */}
      <div
        className={
          waiting || soundProblem
            ? "contents popup-short:hidden popup-short:popup-picking:contents"
            : "contents"
        }
      >
        <MeetingBar told={told} />
        {soundProblem ? null : <ShortcutNotice />}
      </div>
    </>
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
  const [current, passed] = useMemo(() => {
    const stays = ({ id, passed: over }: LiveSuggestion) =>
      !over || id === editing || id === held;
    const list = suggestions ?? [];
    return [list.filter(stays), list.filter((entry) => !stays(entry))];
  }, [suggestions, editing, held]);
  const sendShortcut = useLiveValue((view) =>
    activeShortcut(view, "send_suggestion"),
  );
  const dismissShortcut = useLiveValue((view) =>
    activeShortcut(view, "dismiss_suggestion"),
  );
  const ending = !!useLiveValue((view) => view.ending);
  if (!shown || !mode) return null;
  const { turns, onTheirWay } = shown;
  const empty = !turns.length && !shown.suggestions.length;
  return (
    <>
      {ending ? null : <CallNotices waiting={current.length > 0} told={props.told} />}
      {empty || ending ? null : <SetupNeeded />}
      {/* Once the call ends there is nothing left to answer. */}
      <fieldset disabled={ending} className="contents">
      {/* The scrollbar has its own lane past the column, so the edges line up and never move. */}
      <section aria-label="Answer chat" className="relative -mr-2 min-h-12 flex-1 popup-short:popup-picking:min-h-6">
        <AnswerList
          turns={turns}
          onTheirWay={onTheirWay}
          passed={passed}
          waiting={current.length > 0}
          empty={empty ? <EmptyChat /> : null}
        />
      </section>
      <div
        className="-mr-2 grid min-w-0 max-h-[min(14rem,34dvh)] min-h-11 gap-2 overflow-y-auto overscroll-contain empty:hidden scroll-edge-shadow [--scroll-edge-inset:0px] after:-mt-2 [overflow-wrap:anywhere] popup-tight:shrink-0 popup-short:max-h-32 popup-short:gap-0 popup-short:[overflow-anchor:none] popup-picking:hidden"
      >
        {/* What "Answer" would answer, while no card shows it: in Manual, or above an older question. */}
        {mode === "manual" || current.length ? <CurrentQuestion /> : null}
        {ending ? null : (
          <Suggestions
            suggestions={current}
            inUse={inUse}
            sendShortcut={sendShortcut}
            dismissShortcut={dismissShortcut}
          />
        )}
      </div>
      <Composer />
      </fieldset>
    </>
  );
}
