import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import type { AssistantConversationState } from "../conversation/assistant-conversation-state";

function Elapsed(props: { since: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(
    0,
    Math.round((now - Date.parse(props.since)) / 1000),
  );
  return <span className="tabular-nums">{seconds}s</span>;
}

export function useAssistantAnnouncement(
  running: boolean,
  { messages, stall }: AssistantConversationState,
) {
  const [announcement, setAnnouncement] = useState("");
  // Screen readers hear status changes, not every token.
  useEffect(() => {
    if (running) setAnnouncement("The assistant is working.");
    else if (messages.at(-1)?.role === "assistant")
      setAnnouncement("The assistant replied.");
  }, [running, messages]);
  useEffect(() => {
    if (stall) setAnnouncement(stall);
  }, [stall]);

  return announcement;
}
export function AssistantActivityLine({
  state,
  running,
  backgroundWatching,
}: {
  state: AssistantConversationState;
  running: boolean;
  backgroundWatching: boolean;
}) {
  return running || backgroundWatching ? (
    <div
      className="flex shrink-0 items-center gap-2 border-t border-(--surface-panel-shell-border) px-3 py-2 text-(length:--text-small) text-muted-foreground"
      data-assistant-activity
      {...(backgroundWatching ? { "data-assistant-background-watch": "" } : {})}
    >
      <LoaderCircle
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      />
      <span className="min-w-0 flex-1 truncate">
        {state.stall ?? state.activity?.label ?? "Working"}
      </span>
      {state.activeTurn || state.activity ? (
        <Elapsed
          since={state.activity?.startedAt ?? state.activeTurn!.startedAt}
        />
      ) : null}
    </div>
  ) : null;
}
