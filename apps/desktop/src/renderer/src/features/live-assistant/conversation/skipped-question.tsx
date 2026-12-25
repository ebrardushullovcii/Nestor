import type { LiveSuggestion } from "@nestor/contracts";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { pressed } from "../shell/pressed";
import { QuietButton } from "../shell/quiet-button";
import type { LiveViewState } from "../state/apply-live-event";

const bridge = () => window.nestor.liveAssistant;
type Run = (action: () => Promise<unknown>) => void;

/** Until they ask something else, or its own answer is on its way. In Manual its words are offered as a question already. */
export const leftOut = ({
  suggestions,
  coming,
  ending,
  settings,
}: LiveViewState) =>
  ending || settings.questions.mode === "manual"
    ? undefined
    : suggestions?.find(
        ({ id, skipped }) =>
          skipped && !coming?.some(({ card }) => card === id),
      );

/**
 * What the AI chose to say nothing to, in case it was wrong about that. It
 * stands under the chat box, where there is a line already, so nothing of the
 * answer they read has to make room.
 */
export function SkippedQuestion(props: { question: LiveSuggestion; run: Run }) {
  const { question, run } = props;
  const { id, text } = question;
  return (
    <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
      <HintTip content={text}>
        <p className="min-w-0 truncate text-xs text-muted-foreground">
          <span className="@max-[19rem]:hidden">Not answered · </span>“{text}”
        </p>
      </HintTip>
      <Button
        type="button"
        size="xs"
        variant="ghost"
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
