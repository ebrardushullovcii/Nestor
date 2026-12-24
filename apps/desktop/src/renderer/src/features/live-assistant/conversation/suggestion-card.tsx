import type { LiveSuggestion } from "@nestor/contracts";
import { Image, ImageOff, Pencil, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { shortcutHint } from "../settings/shortcut-labels";
import { useLiveValue } from "../state/live-store";
import { Problem, useAttempt } from "../shell/attempt";
import { pressed } from "../shell/pressed";
import { AnswerButton } from "./answer-button";
import type { QuestionRoom } from "./answer-room";
import { ADDED, hasInterviewer, heardLabel } from "./asked-by";
import { useCardWords } from "./current-question";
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

/** Not in a question of one line, until that is opened. */
const WHEN_OPEN = "group-data-brief/heard:hidden";

/** In one line, that a picture goes with it, or couldn't be taken. */
function PictureSign({ picture }: { picture: LiveSuggestion["picture"] }) {
  if (!picture || picture.state === "taking") return null;
  const ready = picture.state === "ready";
  const Icon = ready ? Image : ImageOff;
  const says = ready ? "With a picture of the meeting screen" : picture.message;
  return (
    <HintTip content={says}>
      <Icon
        role="img"
        aria-label={says}
        className="hidden size-4 shrink-0 group-data-brief/heard:block"
      />
    </HintTip>
  );
}

export type SuggestionKeys = {
  sendShortcut?: string | null | undefined;
  dismissShortcut?: string | null | undefined;
};
function CardButtons({
  id,
  attempt,
  edit,
  earlier,
  sendShortcut,
  dismissShortcut,
}: {
  id: string;
  attempt: Attempt;
  edit: () => void;
  earlier: boolean;
} & SuggestionKeys) {
  return (
    // A hurried miss beside Answer must not throw the question away.
    <div className="-ml-2 flex min-w-0 grow items-center gap-1 pt-1.5 group-data-brief/heard:ml-0 group-data-brief/heard:pt-0">
      <HintTip content={shortcutHint("Dismiss", dismissShortcut)}>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Dismiss question"
          className={WHEN_OPEN}
          onClick={pressed(
            () => void attempt(() => bridge().dismissSuggestion(id)),
          )}
        >
          <X />
        </Button>
      </HintTip>
      <HintTip content="Edit before answering">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Edit question"
          className={WHEN_OPEN}
          onClick={edit}
        >
          <Pencil />
        </Button>
      </HintTip>
      <AnswerButton
        shortcut={sendShortcut}
        second={earlier}
        onClick={() => void attempt(() => bridge().sendSuggestion({ id }))}
      />
    </div>
  );
}

/** Who asked, or that something newer waits above it. */
const labelOf = (
  card: LiveSuggestion,
  is: { earlier: boolean; interviewer: boolean; unfinished: boolean },
) => {
  if (is.earlier) return "Earlier";
  return card.closing
    ? "Questions to ask them"
    : heardLabel(card, is.interviewer, is.unfinished);
};

/** Pointed at, it keeps its size while that fits: a press must not land on something else. */
function useKept(room: QuestionRoom, pointed: boolean): QuestionRoom {
  const [kept, keep] = useState(room);
  if (kept !== room && !pointed) keep(room);
  const { opened } = room;
  return { ...kept, opened, tall: Math.min(kept.tall, opened) };
}

/** One that waits: its words, what to check, and what can be done with it. */
export function SuggestionCard(
  props: {
    suggestion: LiveSuggestion;
    /** They asked something else since: that has the filled button and the look. */
    earlier: boolean;
    editing: boolean;
    setEditing: (editing: boolean) => void;
    room: QuestionRoom;
    /** One of those that wait is. */
    pointed: boolean;
    /** Opens the questions behind this one, beside the label. */
    more?: ReactNode;
  } & SuggestionKeys,
) {
  const { suggestion, earlier, editing, setEditing, more } = props;
  const room = useKept(props.room, props.pointed);
  const interviewer = !!useLiveValue((view) => hasInterviewer(view.session));
  const { id } = suggestion;
  const { words, unfinished } = useCardWords(suggestion);
  const { attempt, problem } = useAttempt();
  return (
    <HeardQuestion
      waiting={!earlier}
      label={labelOf(suggestion, { earlier, interviewer, unfinished })}
      note={
        earlier && suggestion.update ? undefined : suggestionNote(suggestion)
      }
      at={unfinished ? undefined : suggestion.heardAt}
      {...(editing ? { text: "" } : words)}
      aside={editing ? null : more}
      // A reason it couldn't go out has to be read.
      room={editing || problem ? { ...room, form: "card" } : room}
    >
      <Problem text={problem} />
      <div className="grid min-w-0 group-data-brief/heard:flex group-data-brief/heard:shrink-0 group-data-brief/heard:items-center group-data-brief/heard:gap-2 popup-tight:flex popup-tight:flex-wrap popup-tight:items-center popup-tight:gap-1">
        <PictureSign picture={suggestion.picture} />
        <div className={cn("contents", WHEN_OPEN)}>
          <SuggestionPicture suggestion={suggestion} attempt={attempt} />
        </div>
        {editing ? (
          <EditSuggestion
            suggestion={{ id, text: words.text }}
            onDone={() => setEditing(false)}
          />
        ) : (
          <CardButtons
            id={id}
            attempt={attempt}
            edit={() => setEditing(true)}
            earlier={earlier}
            sendShortcut={props.sendShortcut}
            dismissShortcut={props.dismissShortcut}
          />
        )}
      </div>
    </HeardQuestion>
  );
}
