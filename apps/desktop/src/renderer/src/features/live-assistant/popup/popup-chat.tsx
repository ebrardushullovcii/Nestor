import { MeetingIndicator } from "../meeting/meeting-controls";
import { activeShortcut } from "../settings/shortcut-labels";
import { CurrentQuestion } from "../answering/current-question";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@renderer/components/ui/message-scroller";
import { cn } from "@renderer/lib/utils";
import type { LiveTurn, LiveMeetingState } from "@nestor/contracts";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "../answering/ask-box";
import { SuggestionList } from "../answering/suggestion-list";
import { TurnCard } from "../session/turn-card";
import { QuestionRail, railTurns } from "./question-rail";
import { ModelHandoff } from "../answering/chat-parts";
import { modelLabel } from "../answering/model-choices";

const Message = memo(TurnCard);
const Suggestions = memo(SuggestionList);
const Composer = memo(AskBox);

/** Back to the bottom, and following it, whenever the person sends a question. */
function FollowSent({ last }: { last: LiveTurn | undefined }) {
  const { scrollToEnd } = useMessageScroller();
  const send =
    last?.trigger === "screenshot" ||
    last?.trigger === "typed" ||
    last?.trigger === "suggestion";
  const sentId = send ? last.id : undefined;
  useLayoutEffect(() => {
    if (sentId) scrollToEnd();
  }, [sentId, scrollToEnd]);
  return null;
}

/** Dragging the scrollbar back to the bottom follows new text again, as the wheel does. */
function FollowAtEnd({ list }: { list: RefObject<HTMLDivElement | null> }) {
  const { scrollToEnd } = useMessageScroller();
  useEffect(() => {
    const pane = list.current;
    if (!pane) return;
    const release = () => {
      if (pane.scrollHeight - pane.clientHeight - pane.scrollTop < 24)
        scrollToEnd();
    };
    pane.addEventListener("pointerup", release);
    return () => pane.removeEventListener("pointerup", release);
  }, [list, scrollToEnd]);
  return null;
}

/**
 * The answers, following streaming text only while the reader is at the
 * bottom (24 px, as before). Items render in full so the rail's jumps land.
 */
function AnswerList(props: { turns: readonly LiveTurn[]; empty: boolean }) {
  const { turns } = props;
  const list = useRef<HTMLDivElement>(null);
  const railed = railTurns(turns).length > 1;
  return (
    <MessageScrollerProvider autoScroll scrollEdgeThreshold={24}>
      <FollowSent last={turns.at(-1)} />
      <FollowAtEnd list={list} />
      <MessageScroller>
        <MessageScrollerViewport
          ref={list}
          aria-label="Questions and answers"
          data-scroll-gutter="none"
        >
          <MessageScrollerContent
            // A log, but never read aloud on its own: the other side of the call could hear it.
            aria-live="off"
            // Room on the right for the question rail.
            className={cn("py-1 pl-0.5", railed ? "pr-6" : "pr-0.5")}
          >
            {props.empty ? (
              <p className="text-sm text-muted-foreground">
                Ask a question or attach an image.
              </p>
            ) : null}
            {turns.map((turn, at) => {
              const from = handoffFrom(turns, at);
              return (
                <MessageScrollerItem
                  key={turn.id}
                  messageId={turn.id}
                >
                  {from ? <Handoff turn={turn} from={from} /> : null}
                  <Message turn={turn} />
                </MessageScrollerItem>
              );
            })}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <QuestionRail turns={turns} list={list} />
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

export function AnswerChat({ compact = false }: { compact?: boolean }) {
  const captureLabel = useLiveValue((view) => attachmentLabel(view.meeting));
  const turns = useLiveValue((view) => view.turns);
  const suggestions = useLiveValue((view) => view.suggestions);
  const sendShortcut = useLiveValue((view) =>
    activeShortcut(view, "send_suggestion"),
  );
  const dismissShortcut = useLiveValue((view) =>
    activeShortcut(view, "dismiss_suggestion"),
  );
  if (!turns || !suggestions) return null;
  return (
    <>
      <MeetingIndicator />
      <section aria-label="Answer chat" className="relative min-h-12 flex-1">
        <AnswerList
          turns={turns}
          empty={!turns.length && !suggestions.length}
        />
      </section>
      <div
        data-scroll-gutter="none"
        className="grid min-w-0 max-h-[min(14rem,34dvh)] min-h-11 gap-2 overflow-y-auto overscroll-contain empty:hidden [overflow-wrap:anywhere] popup-short:max-h-[clamp(4.75rem,calc(100dvh-17rem),7rem)] popup-short:[overflow-anchor:none]"
      >
        {compact ? <CurrentQuestion /> : null}
        <Suggestions
          suggestions={suggestions}
          captureLabel={captureLabel}
          sendShortcut={sendShortcut}
          dismissShortcut={dismissShortcut}
        />
        {compact ? null : <CurrentQuestion />}
      </div>
      <Composer compact={compact} disabled={false} />
    </>
  );
}

/** The model before this turn, when this turn is the first answer from a different one. */
function handoffFrom(turns: readonly LiveTurn[], at: number) {
  const turn = turns[at];
  if (!turn || turn.status === "skipped" || !turn.model) return null;
  const before = turns
    .slice(0, at)
    .findLast((item) => item.status !== "skipped" && item.model);
  return before && before.model !== turn.model ? before.model : null;
}

function Handoff({ turn, from }: { turn: LiveTurn; from: string }) {
  const state =
    turn.status === "failed"
      ? "failed"
      : turn.status === "streaming" && !turn.answer
        ? "pending"
        : "done";
  return (
    <ModelHandoff
      from={modelLabel(from)}
      to={modelLabel(turn.model)}
      state={state}
    />
  );
}

function attachmentLabel(meeting?: LiveMeetingState | null) {
  if (!meeting || meeting.disconnected) return;
  return meeting.viewCount === undefined
    ? "Include screenshot · " + meeting.title
    : "Include recent views · " + meeting.title;
}
