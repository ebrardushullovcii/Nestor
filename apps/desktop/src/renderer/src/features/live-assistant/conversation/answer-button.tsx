import { Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { canAnswer } from "../settings/answer-route";
import { shortcutHint } from "../settings/shortcut-labels";
import { pressed } from "../shell/pressed";
import { useLiveValue } from "../state/live-store";

/** On every question that waits. Not while no AI can answer: the notice above says what is missing. */
export function AnswerButton(props: {
  shortcut: string | null | undefined;
  /** Another question has the filled one. */
  second?: boolean;
  onClick: () => void;
}) {
  const able = useLiveValue(canAnswer);
  if (!able) return null;
  return (
    // It says what it does; above it, the tip is clear of the next question.
    <HintTip
      side="top"
      content={props.shortcut ? shortcutHint("Answer", props.shortcut) : null}
    >
      <Button
        size={props.second ? "xs" : "sm"}
        variant={props.second ? "outline" : "primary"}
        className="ml-auto"
        aria-label="Answer this question"
        // The next question that waits comes to the same place.
        onClick={pressed(props.onClick)}
      >
        <Sparkles className="popup-small:group-data-brief/heard:hidden" />
        Answer
      </Button>
    </HintTip>
  );
}
