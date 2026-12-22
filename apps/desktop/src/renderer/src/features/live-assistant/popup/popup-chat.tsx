import { ArrowDown } from "lucide-react";
import { memo, useMemo, useRef } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@renderer/components/ui/message-scroller";
import type {
  LiveSuggestion,
  LiveTranscriptLine,
  LiveTurn,
} from "@nestor/contracts";
import { MeetingBar } from "../meeting/meeting-bar";
import { HearingNotice, useHearingProblem } from "../session/hearing-notice";
import { activeShortcut } from "../settings/shortcut-labels";
import { CurrentQuestion } from "../answering/current-question";
import { hasInterviewer } from "../answering/asked-by";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "../answering/ask-box";
import { PassedQuestion, withPassed } from "../answering/passed-question";
import { SuggestionList, useQuestionInUse } from "../answering/suggestion-list";
import { TurnCard } from "../session/turn-card";
import { useFollowNewest } from "./follow-newest";
import { QuestionRail } from "./question-rail";
import { ShortcutNotice } from "./shortcut-notice";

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
  passed: readonly LiveSuggestion[];
  empty: string;
}) {
  const { turns, passed } = props;
  const entries = useMemo(() => withPassed(turns, passed), [turns, passed]);
  const list = useRef<HTMLDivElement>(null);
  const lines = useLiveValue((view) => view.lines) ?? [];
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const newest = turns.findLast((turn) => turn.status !== "skipped");
  const { behind, catchUp } = useFollowNewest(list, newest);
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
            {props.empty ? (
              <p className="text-sm text-muted-foreground">{props.empty}</p>
            ) : null}
            {entries.map((entry) =>
              "turn" in entry ? (
                <MessageScrollerItem
                  key={entry.turn.id}
                  messageId={entry.turn.id}
                >
                  <Message
                    turn={entry.turn}
                    name={speakerOf(entry.turn, lines)}
                    interviewer={interviewer}
                    older={entry.turn !== newest}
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
            New answer
          </Button>
        ) : null}
      </MessageScroller>
      <QuestionRail turns={turns} list={list} />
    </MessageScrollerProvider>
  );
}

const EMPTY = {
  automatic: "Answers appear here by themselves when they ask something.",
  suggest: "Their questions appear here. Press Answer to get one.",
  manual: "Press Answer now, or type a question below.",
} as const;

/** Small talk Nestor chose not to answer stays in the transcript and in Review. */
const worthShowing = (turn: LiveTurn) =>
  turn.status !== "skipped" || turn.trigger !== "detected_question";

export function AnswerChat() {
  const mode = useLiveValue((view) => view.settings.questions.mode);
  const all = useLiveValue((view) => view.turns);
  const turns = useMemo(() => all?.filter(worthShowing), [all]);
  const suggestions = useLiveValue((view) => view.suggestions);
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
  const unheard = useHearingProblem();
  if (!turns || !suggestions || !mode) return null;
  const waiting = current.length > 0;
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
        <MeetingBar />
        {soundProblem ? null : <ShortcutNotice />}
      </div>
      {/* The scrollbar has its own lane past the column, so the edges line up and never move. */}
      <section aria-label="Answer chat" className="relative -mr-2 min-h-12 flex-1 popup-short:popup-picking:min-h-6">
        <AnswerList
          turns={turns}
          passed={passed}
          empty={turns.length || suggestions.length ? "" : EMPTY[mode]}
        />
      </section>
      <div
        className="-mr-2 grid min-w-0 max-h-[min(14rem,34dvh)] min-h-11 gap-2 overflow-y-auto overscroll-contain empty:hidden scroll-edge-shadow [--scroll-edge-inset:0px] after:-mt-2 [overflow-wrap:anywhere] popup-tight:shrink-0 popup-short:max-h-32 popup-short:gap-0 popup-short:[overflow-anchor:none] popup-picking:hidden"
      >
        <Suggestions
          suggestions={current}
          inUse={inUse}
          sendShortcut={sendShortcut}
          dismissShortcut={dismissShortcut}
        />
        {/* Nothing else shows what "Answer" would answer in this mode. */}
        {mode === "manual" ? <CurrentQuestion /> : null}
      </div>
      <Composer disabled={false} />
    </>
  );
}
