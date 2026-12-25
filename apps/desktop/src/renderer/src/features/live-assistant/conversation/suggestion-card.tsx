import type { LiveSuggestion } from "@nestor/contracts";
import { Image, ImageOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useLiveValue } from "../state/live-store";
import { useAttempt } from "../shell/attempt";
import { AnswerButton } from "./answer-button";
import type { QuestionRoom } from "./answer-room";
import { ADDED, hasInterviewer, heardLabel } from "./asked-by";
import { CardCorner } from "./card-corner";
import { useCardWords } from "./current-question";
import { EditSuggestion } from "./edit-suggestion";
import { HeardQuestion } from "./heard-question";
import { SuggestionPicture } from "./suggestion-picture";

const bridge = () => window.nestor.liveAssistant;

function suggestionNote(suggestion: LiveSuggestion) {
  // What to do comes first: a narrow popup cuts the end of the line.
  if (suggestion.mixed) return "check it, two voices";
  if (suggestion.unclear) return "check it, hard to hear";
  if (suggestion.late) return "from a moment ago, captions were behind";
  if (suggestion.changed) return "they changed the question";
  if (suggestion.update) return ADDED;
  return suggestion.continued ? "updated" : undefined;
}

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
    /** How many wait behind this one, and what opens them, beside the label. */
    behind: number;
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
      room={editing ? { ...room, form: "card" } : room}
      problem={problem}
      behind={props.behind}
      aside={editing ? null : more}
      corner={
        editing ? null : (
          <CardCorner
            edit={() => setEditing(true)}
            dismiss={() => void attempt(() => bridge().dismissSuggestion(id))}
            dismissShortcut={props.dismissShortcut}
          />
        )
      }
      answer={
        editing ? (
          <EditSuggestion
            suggestion={{ id, text: words.text }}
            onDone={() => setEditing(false)}
          />
        ) : (
          <>
            <PictureSign picture={suggestion.picture} />
            <SuggestionPicture suggestion={suggestion} attempt={attempt} />
            <AnswerButton
              shortcut={props.sendShortcut}
              second={earlier}
              onClick={() =>
                void attempt(() => bridge().sendSuggestion({ id }))
              }
            />
          </>
        )
      }
    />
  );
}
