import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { pressed } from "../shell/pressed";
import { QuietButton } from "../shell/quiet-button";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { cursorGoesOn } from "./cursor";

const bridge = () => window.nestor.liveAssistant;
type Run = (action: () => Promise<unknown>) => void;

/** Until they ask something else, or its own answer is on its way. In Manual its words are offered as a question already. */
const leftOut = ({ suggestions, coming, ending, settings }: LiveViewState) =>
  ending || settings.questions.mode === "manual"
    ? undefined
    : suggestions?.find(
        ({ id, skipped }) =>
          skipped && !coming?.some(({ card }) => card === id),
      );

/**
 * What the AI chose to say nothing to, in case it was wrong about that: one bar,
 * so its words and buttons are seen as one thing.
 */
export function SkippedQuestion({ run }: { run: Run }) {
  const question = useLiveValue(leftOut);
  if (!question) return null;
  const { id, text } = question;
  return (
    <div
      key={id}
      ref={cursorGoesOn}
      className="popup-picking:hidden popup-short:mb-0.5 flex h-6 min-w-0 items-center rounded-(--radius-button) bg-muted pl-2 dark:bg-accent"
    >
      <HintTip content={text}>
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          Not answered: “{text}”
        </p>
      </HintTip>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="font-medium hover:bg-foreground/10"
        aria-label={`Answer “${text}”`}
        onClick={pressed(() => run(() => bridge().sendSuggestion({ id })))}
      >
        Answer
      </Button>
      <QuietButton
        icon={X}
        aria-label={`Dismiss “${text}”`}
        hint="Dismiss"
        onClick={pressed(() => run(() => bridge().dismissSuggestion(id)))}
      />
    </div>
  );
}
