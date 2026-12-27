import { Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Spinner } from "@renderer/components/ui/spinner";
import { canAnswer } from "../models/answer-route";
import { shortcutHint } from "../shared/shortcut-labels";
import { pressed } from "../shared/pressed";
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
        variant={props.second ? "soft" : "primary"}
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

/** On the button that answers now. It turns until the answer to a press is there. */
export function AnswerIcon({ className }: { className?: string }) {
  const pressed = useLiveValue((view) => !!view.currentQuestion?.pressed);
  const Icon = pressed ? Spinner : Sparkles;
  return <Icon className={className} />;
}
