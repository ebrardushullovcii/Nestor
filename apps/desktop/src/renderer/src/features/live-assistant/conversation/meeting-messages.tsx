import { LIVE_QUESTION_LIMIT } from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useLiveValue } from "../state/live-store";

export function MeetingMessages({
  draft,
  edit,
}: {
  draft: string;
  edit: (value: string) => void;
}) {
  const messages = useLiveValue((view) => view.meeting?.chat);
  if (!messages?.length) return null;
  return (
    <details className="min-w-0 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        Last messages in the meeting chat
      </summary>
      <div className="mt-1 grid max-h-32 overflow-auto">
        {messages.map(({ text, author }, index) => {
          const message = author ? author + " — " + text : text;
          const value = [draft, message].filter(Boolean).join("\n");
          const full = value.length > LIVE_QUESTION_LIMIT;
          return (
            <HintTip
              key={index}
              content={
                full ? "Shorten your question first" : "Add to the chat box"
              }
            >
              <button
                type="button"
                className="whitespace-pre-wrap rounded p-1.5 text-left hover:bg-foreground/10 disabled:opacity-50"
                disabled={full}
                onClick={() => edit(value)}
              >
                {message}
              </button>
            </HintTip>
          );
        })}
      </div>
    </details>
  );
}
