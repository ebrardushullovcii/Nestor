import { ArrowDown } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import type { LiveTurn } from "@nestor/contracts";
import { useLiveValue } from "../state/live-store";
import { AskBox } from "../ask/ask-box";
import { SuggestionList } from "../ask/suggestion-list";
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

export function PopupChat() {
  const turns = useLiveValue((view) => view.turns);
  const suggestions = useLiveValue((view) => view.suggestions);
  const scroll = useChatScroll(turns?.at(-1));
  if (!turns || !suggestions) return null;
  return (
    <>
      <section aria-label="Answer chat" className="relative min-h-0 flex-1">
        <div
          ref={scroll.list}
          onScroll={scroll.onScroll}
          className="h-full overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
        >
          <div className="grid gap-4 px-0.5 py-1">
            {!turns.length && !suggestions.length ? (
              <p className="text-sm text-muted-foreground">
                Ask below or use the camera to send a screenshot.
              </p>
            ) : null}
            {turns.map((turn) => (
              <Message chat key={turn.id} turn={turn} />
            ))}
            <Suggestions suggestions={suggestions} />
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
      <Composer compact disabled={false} />
    </>
  );
}
