import type { LiveSuggestion } from "@nestor/contracts";
import { Sparkles } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { canAnswer } from "../settings/answer-route";
import { useLiveValue } from "../state/live-store";
import { Textarea } from "@renderer/components/ui/textarea";
import { cursorGoesOn } from "./cursor";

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
export function EditSuggestion(props: {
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
