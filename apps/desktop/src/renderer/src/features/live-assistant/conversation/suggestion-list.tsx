import type { LiveSuggestion } from "@nestor/contracts";
import { Pencil, Sparkles, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { shortcutHint } from "../settings/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import { Problem, useAttempt } from "../shell/attempt";
import { ADDED, hasInterviewer, heardLabel } from "./asked-by";
import { EditSuggestion } from "./edit-suggestion";
import { HeardQuestion } from "./heard-question";
import { SuggestionPicture } from "./suggestion-picture";

const bridge = () => window.nestor.liveAssistant;
type Attempt = ReturnType<typeof useAttempt>["attempt"];

function suggestionNote(suggestion: LiveSuggestion) {
  // What to do comes first: a narrow popup cuts the end of the line.
  if (suggestion.mixed) return "check it, two voices";
  if (suggestion.unclear) return "check it, hard to hear";
  if (suggestion.late) return "from a moment ago, captions were behind";
  if (suggestion.typing) return "not sent, you were typing";
  if (suggestion.changed) return "they changed the question";
  if (suggestion.update) return ADDED;
  return suggestion.continued ? "updated" : undefined;
}

const inUseProps = (hold: (on: boolean) => void) => ({
  onPointerEnter: () => hold(true),
  onPointerLeave: () => hold(false),
  onFocus: () => hold(true),
  onBlur: () => hold(false),
});

type SuggestionKeys = {
  sendShortcut?: string | null | undefined;
  dismissShortcut?: string | null | undefined;
};
function CardButtons({
  id,
  attempt,
  edit,
  sendShortcut,
  dismissShortcut,
}: { id: string; attempt: Attempt; edit: () => void } & SuggestionKeys) {
  return (
    // A hurried miss beside Answer must not throw the question away.
    <div className="-ml-2 flex min-w-0 grow items-center gap-1 pt-0.5 popup-tight:pt-0">
      <HintTip content={shortcutHint("Dismiss", dismissShortcut)}>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Dismiss question"
          onClick={() => void attempt(() => bridge().dismissSuggestion(id))}
        >
          <X />
        </Button>
      </HintTip>
      <HintTip content="Edit before answering">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Edit question"
          onClick={edit}
        >
          <Pencil />
        </Button>
      </HintTip>
      <HintTip content={shortcutHint("Answer this question", sendShortcut)}>
        <Button
          size="sm"
          className="ml-auto"
          aria-label="Answer this question"
          onClick={() => void attempt(() => bridge().sendSuggestion({ id }))}
        >
          <Sparkles />
          Answer
        </Button>
      </HintTip>
    </div>
  );
}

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
  /** Opens the questions behind this one, beside the label. */
  more?: ReactNode;
} & SuggestionKeys) {
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const { id } = suggestion;
  const text = useCardText(suggestion);
  const { attempt, problem } = useAttempt();
  return (
    <HeardQuestion
      waiting
      label={
        suggestion.closing
          ? "Questions to ask them"
          : heardLabel(suggestion.speakerName, interviewer)
      }
      note={suggestionNote(suggestion)}
      at={suggestion.heardAt}
      text={editing ? "" : text}
      aside={editing ? null : more}
    >
      <Problem text={problem} />
      <div className="grid min-w-0 popup-tight:flex popup-tight:flex-wrap popup-tight:items-center popup-tight:gap-1">
        <SuggestionPicture suggestion={suggestion} attempt={attempt} />
        {editing ? (
          <EditSuggestion
            suggestion={{ id, text }}
            onDone={() => setEditing(false)}
          />
        ) : (
          <CardButtons
            id={id}
            attempt={attempt}
            edit={() => setEditing(true)}
            sendShortcut={sendShortcut}
            dismissShortcut={dismissShortcut}
          />
        )}
      </div>
    </HeardQuestion>
  );
}

/** With the words they are adding at this moment: what Answer sends. */
const useCardText = ({ id, text }: LiveSuggestion) =>
  useLiveValue(({ currentQuestion }) =>
    currentQuestion?.card === id ? currentQuestion.text : text,
  ) ?? text;

/** The question being edited or pointed at. It never moves from under the person. */
export function useQuestionInUse() {
  const [editing, setEditing] = useState<string>();
  const [held, hold] = useState<string>();
  return useMemo(() => ({ editing, setEditing, held, hold }), [editing, held]);
}
type InUse = ReturnType<typeof useQuestionInUse>;

/**
 * What they asked, waiting for the person to answer, edit or dismiss. Only the
 * newest is shown, so the answer above keeps its space; one being edited stays.
 */
export function SuggestionList(
  props: SuggestionKeys & {
    suggestions: readonly LiveSuggestion[];
    inUse: InUse;
  },
) {
  const [all, showAll] = useState(false);
  const { editing, setEditing, hold } = props.inUse;
  const waiting = props.suggestions.length;
  if (waiting === 0) return null;
  const tip = all ? "Show only the newest" : "Read or answer the earlier ones";
  const more =
    waiting > 1 ? (
      <HintTip content={tip}>
        <Button
          size="xs"
          variant="ghost"
          className="shrink-0"
          aria-expanded={all}
          onClick={() => showAll(!all)}
        >
          {all ? "Show newest" : `${waiting - 1} earlier`}
        </Button>
      </HintTip>
    ) : null;
  return (
    <ul
      aria-label="Questions waiting"
      data-popup-area="waiting"
      className="grid gap-1.5"
    >
      {props.suggestions.map((suggestion, index) =>
        all || index === 0 || suggestion.id === editing ? (
          <li
            key={suggestion.id}
            {...inUseProps((on) => hold(on ? suggestion.id : undefined))}
          >
            <SuggestionItem
              suggestion={suggestion}
              editing={suggestion.id === editing}
              setEditing={(on) => setEditing(on ? suggestion.id : undefined)}
              more={index === 0 ? more : null}
              sendShortcut={index === 0 ? props.sendShortcut : null}
              dismissShortcut={index === 0 ? props.dismissShortcut : null}
            />
          </li>
        ) : null,
      )}
    </ul>
  );
}
