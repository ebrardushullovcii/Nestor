import type { LiveSuggestion } from "@nestor/contracts";
import { Image, ImageOff, Sparkles } from "lucide-react";
import { useState, type ReactNode, type KeyboardEvent } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Button } from "@renderer/components/ui/button";
import { Textarea } from "@renderer/components/ui/textarea";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import { useAttempt } from "../shared/attempt";
import { AnswerButton } from "./answer-button";
import type { QuestionRoom } from "./question-room";
import { ADDED, hasInterviewer, heardLabel } from "../chat/asked-by";
import { CardCorner } from "./card-corner";
import { useCardWords } from "./current-question";
import { HeardQuestion } from "../chat/heard-question";
import { canAnswer } from "../models/answer-route";
import { cursorGoesOn } from "../ask/cursor";
import { SightFix } from "../meeting/sight-fix";
import { TurnImages } from "../chat/turn-images";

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

/** The words to add or mend are most often the last ones. */
const atItsEnd = (field: HTMLTextAreaElement | null) =>
  field?.setSelectionRange(field.value.length, field.value.length);

const NewWording = ({ use }: { use: () => void }) => (
  <p className="text-xs">
    They said more. Your edit is kept.{" "}
    <Button
      type="button"
      variant="link"
      size="xs"
      className="px-0"
      onClick={use}
    >
      Use the new wording
    </Button>
  </p>
);

/** A waiting question being reworded before it is answered. */
function EditSuggestion(props: {
  suggestion: Pick<LiveSuggestion, "id" | "text">;
  onDone: () => void;
}) {
  const [original, setOriginal] = useState(props.suggestion.text);
  const [draft, setDraft] = useState(props.suggestion.text);
  const [problem, setProblem] = useState("");
  const able = useLiveValue(canAnswer);
  const send = () => {
    if (!draft.trim() || !able) return;
    setProblem("");
    void window.nestor.liveAssistant
      .sendSuggestion({
        id: props.suggestion.id,
        question: draft,
        heard: original,
      })
      .then(props.onDone, () =>
        setProblem("Couldn’t send it. Your edit is still here. Try again."),
      );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      props.onDone();
    }
  };
  return (
    <div
      ref={cursorGoesOn}
      data-wide
      className="grid min-w-0 flex-1 gap-1.5 font-normal"
    >
      {original !== props.suggestion.text ? (
        <NewWording
          use={() => {
            setDraft(props.suggestion.text);
            setOriginal(props.suggestion.text);
          }}
        />
      ) : null}
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
      <Textarea
        autoFocus
        ref={atItsEnd}
        aria-label="Edit question"
        className="reading-text field-sizing-content max-h-28 min-h-14 text-sm popup-short:max-h-14"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={props.onDone}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!draft.trim() || !able}
          onClick={send}
        >
          <Sparkles />
          Answer
        </Button>
      </div>
    </div>
  );
}

/** What goes with the question: its picture, or why there is none and one way to fix it. */
function Shown({
  suggestion: { id, picture },
  attempt,
}: Parameters<typeof SuggestionPicture>[0]) {
  if (!picture) return null;
  if (picture.state === "taking")
    return (
      <p role="status" className="flex min-h-11 items-center text-xs">
        Taking a picture of the meeting…
      </p>
    );
  if (picture.state === "ready")
    return (
      <TurnImages
        brief
        id={picture.id}
        label="From the meeting screen"
        align="start"
        remove={() =>
          void attempt(() =>
            bridge().suggestionPicture({ id, action: "remove" }),
          )
        }
      />
    );
  return (
    <SightFix
      brief
      problem={picture}
      wholeTab={() => bridge().suggestionPicture({ id, action: "whole-tab" })}
      fixed={() =>
        void attempt(() => bridge().suggestionPicture({ id, action: "retry" }))
      }
    />
  );
}

/** On the row of its Answer button. In a question of one row only a sign says so. */
function SuggestionPicture(props: {
  suggestion: LiveSuggestion;
  attempt: ReturnType<typeof useAttempt>["attempt"];
}) {
  const { picture } = props.suggestion;
  if (!picture) return null;
  return (
    <div
      data-wide
      className={cn(
        "min-w-0 text-left font-normal group-data-brief/heard:hidden",
        picture.state === "missing"
          ? "basis-full popup-tight:contents"
          : "flex-1 basis-40 popup-tight:basis-0",
      )}
    >
      <Shown {...props} />
    </div>
  );
}
