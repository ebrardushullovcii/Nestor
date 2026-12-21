import { MeetingIndicator } from "../meeting/meeting-controls";
import { activeShortcut } from "../settings/shortcut-labels";
import { CurrentQuestion } from "../answering/current-question";
import { ArrowDown } from "lucide-react";
import { Fragment, memo, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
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

/** Follow streaming text only while the reader is at the bottom. */
function useChatScroll(last: LiveTurn | undefined) {
  const list = useRef<HTMLDivElement>(null);
  const [following, follow] = useState(true);
  const send =
    last?.trigger === "screenshot" ||
    last?.trigger === "typed" ||
    last?.trigger === "suggestion";
  const sentId = send ? last.id : undefined;
  useLayoutEffect(() => {
    if (sentId) follow(true);
  }, [sentId]);
  useLayoutEffect(() => {
    const pane = list.current;
    if (!pane || !following) return;
    const bottom = () => {
      pane.scrollTop = pane.scrollHeight;
    };
    bottom();
    const observer = new ResizeObserver(bottom);
    observer.observe(pane);
    if (pane.firstElementChild) observer.observe(pane.firstElementChild);
    return () => observer.disconnect();
  }, [following]);
  const onScroll = () => {
    const pane = list.current;
    if (pane?.clientHeight)
      follow(pane.scrollHeight - pane.clientHeight - pane.scrollTop < 24);
  };
  return { list, following, onScroll, latest: () => follow(true) };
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
  const scroll = useChatScroll(turns?.at(-1));
  if (!turns || !suggestions) return null;
  const railed = railTurns(turns).length > 1;
  return (
    <>
      <MeetingIndicator />
      <section aria-label="Answer chat" className="relative min-h-12 flex-1">
        <div
          ref={scroll.list}
          data-scroll-gutter="none"
          onScroll={scroll.onScroll}
          className="h-full overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
        >
          <div
            className={cn("grid gap-4 py-1 pl-0.5", railed ? "pr-6" : "pr-0.5")}
          >
            {!turns.length && !suggestions.length ? (
              <p className="text-sm text-muted-foreground">
                Ask a question or attach an image.
              </p>
            ) : null}
            {turns.map((turn, at) => {
              const from = handoffFrom(turns, at);
              return (
                <Fragment key={turn.id}>
                  {from ? <Handoff turn={turn} from={from} /> : null}
                  <Message turn={turn} />
                </Fragment>
              );
            })}
          </div>
        </div>
        <QuestionRail turns={turns} list={scroll.list} />
        {!scroll.following ? (
          <Button
            size="xs"
            variant="secondary"
            className="absolute bottom-1 left-1/2 -translate-x-1/2 shadow-sm"
            onClick={scroll.latest}
          >
            <ArrowDown /> Latest
          </Button>
        ) : null}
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
