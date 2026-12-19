import { MeetingIndicator } from "../meeting/meeting-controls";
import { activeShortcut } from "../settings/shortcut-labels";
import { CurrentQuestion } from "../answering/current-question";
import { ArrowDown } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import type { LiveTurn, LiveMeetingState } from "@nestor/contracts";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "../answering/ask-box";
import { SuggestionList } from "../answering/suggestion-list";
import { TurnCard } from "../session/turn-card";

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
          <div className="grid gap-4 px-0.5 py-1">
            {!turns.length && !suggestions.length ? (
              <p className="text-sm text-muted-foreground">
                Ask a question or attach an image.
              </p>
            ) : null}
            {turns.map((turn) => (
              <Message key={turn.id} turn={turn} />
            ))}
          </div>
        </div>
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
        className="call-prompts grid min-w-0 max-h-[min(14rem,34dvh)] min-h-11 gap-2 overflow-y-auto overscroll-contain empty:hidden [overflow-wrap:anywhere]"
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

function attachmentLabel(meeting?: LiveMeetingState | null) {
  if (!meeting || meeting.disconnected) return;
  return meeting.viewCount === undefined
    ? "Include screenshot · " + meeting.title
    : "Include recent views · " + meeting.title;
}
