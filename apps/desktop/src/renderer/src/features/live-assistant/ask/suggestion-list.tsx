import type { LiveSuggestion } from "@nestor/contracts";
import { Pencil, Send, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/cn";

const bridge = () => window.nestor.liveAssistant;
const quietly = (action: Promise<unknown>) =>
  void action.catch(() => undefined);

function EditSuggestion(props: {
  suggestion: LiveSuggestion;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(props.suggestion.text);
  const send = () => {
    if (!draft.trim()) return;
    props.onDone();
    quietly(
      bridge().sendSuggestion({ id: props.suggestion.id, question: draft }),
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
    if (event.key === "Escape") props.onDone();
  };
  return (
    <div className="grid gap-1.5">
      <Textarea
        autoFocus
        aria-label="Edit suggestion"
        className="min-h-14 text-sm"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex gap-1.5">
        <Button size="sm" onClick={send} disabled={!draft.trim()}>
          <Send /> Send edited
        </Button>
        <Button size="sm" variant="ghost" onClick={props.onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** One suggestion: the newest is large with labelled buttons, older ones are compact rows. */
function SuggestionItem(props: {
  suggestion: LiveSuggestion;
  newest: boolean;
}) {
  const { suggestion, newest } = props;
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <li>
        <EditSuggestion
          suggestion={suggestion}
          onDone={() => setEditing(false)}
        />
      </li>
    );
  const size = newest ? "sm" : "icon-xs";
  return (
    <li
      className={cn(
        "flex items-start gap-1.5",
        newest
          ? "rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel-raised) p-2.5 max-[480px]:flex-wrap"
          : "text-muted-foreground",
      )}
    >
      <p
        className={cn(
          "min-w-0 flex-1",
          newest
            ? "text-sm text-foreground max-[480px]:flex-[1_0_100%]"
            : "truncate text-xs",
        )}
      >
        {suggestion.text}
      </p>
      <Button
        size={size}
        aria-label="Send suggestion"
        variant={newest ? "primary" : "ghost"}
        onClick={() => quietly(bridge().sendSuggestion({ id: suggestion.id }))}
      >
        <Send /> {newest ? "Send" : null}
      </Button>
      <Button
        size={newest ? "icon-sm" : "icon-xs"}
        variant="ghost"
        aria-label="Edit suggestion"
        onClick={() => setEditing(true)}
      >
        <Pencil />
      </Button>
      <Button
        size={newest ? "icon-sm" : "icon-xs"}
        variant="ghost"
        aria-label="Dismiss suggestion"
        onClick={() => quietly(bridge().dismissSuggestion(suggestion.id))}
      >
        <X />
      </Button>
    </li>
  );
}

/** What they said, waiting for the person to send, edit or dismiss; newest first. */
export function SuggestionList(props: {
  suggestions: readonly LiveSuggestion[];
}) {
  if (props.suggestions.length === 0) return null;
  return (
    <ul aria-label="Suggested questions" className="grid gap-1.5">
      {props.suggestions.map((suggestion, index) => (
        <SuggestionItem
          key={suggestion.id}
          suggestion={suggestion}
          newest={index === 0}
        />
      ))}
    </ul>
  );
}
