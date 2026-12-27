import type { LiveSuggestion, LiveTurn } from "@nestor/contracts";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Problem, useAttempt } from "../shared/attempt";
import { pressed } from "../shared/pressed";
import { useAddedWords } from "./current-question";
import { cursorGoesOn } from "../ask/cursor";
import { QuietButton } from "../shared/quiet-button";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";

type Entry = { turn: LiveTurn } | { passed: LiveSuggestion[] };

/** The conversation in order, with the questions that went by unanswered. */
export function withPassed(
  turns: readonly LiveTurn[],
  passed: readonly LiveSuggestion[],
): Entry[] {
  const rest = [...passed].sort((a, b) => a.heardAt.localeCompare(b.heardAt));
  const entries: Entry[] = [];
  for (const turn of turns) {
    const until = rest.findIndex(({ heardAt }) => heardAt >= turn.createdAt);
    const passed = rest.splice(0, until < 0 ? rest.length : until);
    if (passed.length) entries.push({ passed });
    entries.push({ turn });
  }
  return rest.length ? [...entries, { passed: rest }] : entries;
}

/** What the call moved past, one after the other. Each can still be answered. */
export function PassedQuestions(props: {
  questions: readonly LiveSuggestion[];
}) {
  return (
    <section aria-label="Not answered" className="grid min-w-0 gap-1">
      <h3 className="text-xs leading-4 font-semibold text-muted-foreground">
        Not answered
      </h3>
      {props.questions.map((question) => (
        <PassedQuestion key={question.id} question={question} />
      ))}
    </section>
  );
}

/** Its words and what can be done with it, in one shape as in the bar below. */
function PassedQuestion({ question }: { question: LiveSuggestion }) {
  const { attempt, problem } = useAttempt();
  const { id, text } = question;
  const added = useAddedWords(question, question.heardAt);
  return (
    <div ref={cursorGoesOn} className="min-w-0" data-asked-by="passed">
      <div className="flex min-w-0 items-center gap-1 rounded-(--radius-button) bg-muted p-1 pl-2 dark:bg-accent">
        <HintTip content={text}>
          <p className="line-clamp-2 min-w-0 flex-1 text-xs leading-4 [overflow-wrap:anywhere] text-foreground-soft">
            {added ? "… " + added : text}
          </p>
        </HintTip>
        <Button
          size="xs"
          variant="soft"
          aria-label={`Answer “${text}”`}
          onClick={pressed(
            () => void attempt(() => bridge().sendSuggestion({ id })),
          )}
        >
          Answer
        </Button>
        <QuietButton
          icon={X}
          aria-label={`Dismiss “${text}”`}
          hint="Dismiss"
          onClick={pressed(
            () => void attempt(() => bridge().dismissSuggestion(id)),
          )}
        />
      </div>
      <Problem text={problem} />
    </div>
  );
}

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
