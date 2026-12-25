import type { ReactNode } from "react";
import type { LiveSuggestion, LiveTurn } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Problem, useAttempt } from "../shell/attempt";
import { pressed } from "../shell/pressed";
import { useAddedWords } from "./current-question";
import { OneLine } from "./cut-text";

type Entry = { turn: LiveTurn } | { passed: LiveSuggestion };

/** The conversation in order, with the questions that went by unanswered. */
export function withPassed(
  turns: readonly LiveTurn[],
  passed: readonly LiveSuggestion[],
): Entry[] {
  const rest = [...passed].sort((a, b) => a.heardAt.localeCompare(b.heardAt));
  const entries: Entry[] = [];
  for (const turn of turns) {
    while (rest[0] && rest[0].heardAt < turn.createdAt)
      entries.push({ passed: rest.shift()! });
    entries.push({ turn });
  }
  return [...entries, ...rest.map((question) => ({ passed: question }))];
}

/** One quiet line for a question the call moved past. It can still be answered. */
export function PassedQuestion(props: {
  question: LiveSuggestion;
  aside?: ReactNode;
}) {
  const { question, aside } = props;
  const { attempt, problem } = useAttempt();
  const { id, text } = question;
  const added = useAddedWords(question, question.heardAt);
  return (
    <div className="min-w-0" data-asked-by="passed">
      <div className="flex min-w-0 items-center gap-1">
        <HintTip content={text}>
          <p className="flex min-w-0 flex-1 px-1 text-xs text-muted-foreground">
            <OneLine text={`Not answered · “${added ? "… " + added : text}”`} />
          </p>
        </HintTip>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Answer “${text}”`}
          onClick={pressed(
            () =>
              void attempt(() =>
                window.nestor.liveAssistant.sendSuggestion({ id }),
              ),
          )}
        >
          Answer
        </Button>
        {aside}
      </div>
      <Problem text={problem} />
    </div>
  );
}
