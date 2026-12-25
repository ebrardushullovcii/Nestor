import { X } from "lucide-react";
import type { LiveSuggestion } from "@nestor/contracts";
import { useAttempt } from "../shell/attempt";
import { pressed } from "../shell/pressed";
import { QuietButton } from "../shell/quiet-button";
import { PassedQuestion } from "./passed-question";

/**
 * What the AI chose to say nothing to, as a grey line above the chat box until
 * they ask something else, so a question it was wrong about can be answered.
 */
export function SkippedQuestion({ question }: { question: LiveSuggestion }) {
  const { id, text } = question;
  const { attempt } = useAttempt();
  const dismiss = () => window.nestor.liveAssistant.dismissSuggestion(id);
  return (
    <div className="min-w-0 popup-picking:hidden">
      <PassedQuestion
        question={question}
        aside={
          <QuietButton
            icon={X}
            aria-label={`Dismiss “${text}”`}
            hint="Dismiss"
            onClick={pressed(() => void attempt(dismiss))}
          />
        }
      />
    </div>
  );
}
