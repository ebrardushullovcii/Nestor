import type { LiveSuggestion } from "@nestor/contracts";
import { Pencil, Sparkles, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { SightFix } from "../meeting/sight-fix";
import { TurnImages } from "../session/turn-images";
import { shortcutHint } from "../settings/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import { hasInterviewer, heardLabel } from "./asked-by";
import { EditSuggestion } from "./edit-suggestion";
import { HeardQuestion } from "./heard-question";

const bridge = () => window.nestor.liveAssistant;
const quietly = (action: Promise<unknown>) =>
  void action.catch(() => undefined);

function suggestionNote(suggestion: LiveSuggestion) {
  if (suggestion.mixed) return "two people talking, check the wording";
  if (suggestion.unclear) return "hard to hear, check the wording";
  if (suggestion.update) return "added to the last question";
  return suggestion.continued ? "updated" : undefined;
}

/** What goes with the question: its picture, or why there is none and one way to fix it. */
function SuggestionPicture({ suggestion }: { suggestion: LiveSuggestion }) {
  const { id, picture } = suggestion;
  if (!picture) return null;
  if (picture.state === "taking")
    return (
      <p role="status" className="flex min-h-11 items-center text-xs">
        Taking a picture of the meeting…
      </p>
    );
  if (picture.state === "ready")
    return (
      <TurnImages id={picture.id} label="From the meeting screen" align="start">
        <HintTip content="Send without the picture">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Remove picture"
            onClick={() =>
              quietly(bridge().suggestionPicture({ id, action: "remove" }))
            }
          >
            <X />
          </Button>
        </HintTip>
      </TurnImages>
    );
  return (
    <SightFix
      problem={picture}
      wholeTab={() => bridge().suggestionPicture({ id, action: "whole-tab" })}
      fixed={() => quietly(bridge().suggestionPicture({ id, action: "retry" }))}
    />
  );
}

type SuggestionKeys = {
  sendShortcut?: string | null | undefined;
  dismissShortcut?: string | null | undefined;
};
function SuggestionItem({
  suggestion,
  editing,
  setEditing,
  more,
  sendShortcut,
  dismissShortcut,
}: {
  suggestion: LiveSuggestion;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  /** Opens the questions behind this one, at the start of its buttons. */
  more?: ReactNode;
} & SuggestionKeys) {
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const { id, text } = suggestion;
  return (
    <li>
      <HeardQuestion
        label={
          suggestion.closing
            ? "Questions to ask them"
            : heardLabel(suggestion.speakerName, interviewer)
        }
        note={suggestionNote(suggestion)}
        at={suggestion.heardAt}
        text={editing ? "" : text}
        waiting
      >
        <SuggestionPicture suggestion={suggestion} />
        {editing ? (
          <EditSuggestion
            suggestion={suggestion}
            onDone={() => setEditing(false)}
          />
        ) : (
          <div className="flex items-center justify-end gap-1 pt-0.5">
            {more}
            <HintTip content="Edit before answering">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Edit question"
                onClick={() => setEditing(true)}
              >
                <Pencil />
              </Button>
            </HintTip>
            <HintTip content={shortcutHint("Dismiss", dismissShortcut)}>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Dismiss question"
                onClick={() => quietly(bridge().dismissSuggestion(id))}
              >
                <X />
              </Button>
            </HintTip>
            <HintTip content={shortcutHint("Answer this", sendShortcut)}>
              <Button
                size="xs"
                aria-label="Answer this question"
                onClick={() => quietly(bridge().sendSuggestion({ id }))}
              >
                <Sparkles />
                Answer
              </Button>
            </HintTip>
          </div>
        )}
      </HeardQuestion>
    </li>
  );
}

/**
 * What they asked, waiting for the person to answer, edit or dismiss. Only the
 * newest is shown, so the answer above keeps its space; one being edited stays.
 */
export function SuggestionList(
  props: SuggestionKeys & {
    suggestions: readonly LiveSuggestion[];
  },
) {
  const [all, showAll] = useState(false);
  const [editing, setEditing] = useState<string>();
  const waiting = props.suggestions.length;
  if (waiting === 0) return null;
  const more =
    waiting > 1 ? (
      <Button
        size="xs"
        variant="ghost"
        className="mr-auto -ml-2"
        aria-expanded={all}
        onClick={() => showAll(!all)}
      >
        {all ? "Show newest" : `${waiting - 1} more`}
      </Button>
    ) : null;
  return (
    <ul aria-label="Questions waiting" className="grid gap-1.5">
      {props.suggestions.map((suggestion, index) =>
        all || index === 0 || suggestion.id === editing ? (
          <SuggestionItem
            key={suggestion.id}
            suggestion={suggestion}
            editing={suggestion.id === editing}
            setEditing={(on) => setEditing(on ? suggestion.id : undefined)}
            more={index === 0 ? more : null}
            sendShortcut={index === 0 ? props.sendShortcut : null}
            dismissShortcut={index === 0 ? props.dismissShortcut : null}
          />
        ) : null,
      )}
    </ul>
  );
}
