import {
  parseMultiChoiceAnswer,
  type NeedsYouPriorDecision,
  type NeedsYouTask,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";

/** The date an earlier answer was given, with the year when it differs. */
function answeredOn(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== new Date().getFullYear()
      ? { year: "numeric" }
      : {}),
  });
}

/** Whether this question's control can show the earlier answer as given. */
function fitsControl(
  question: Pick<NeedsYouTask, "input" | "options">,
  answer: string,
): boolean {
  if (question.input === "file") return false;
  if (question.input === "boolean" || question.input === "choice") {
    const options =
      question.input === "boolean" && question.options.length === 0
        ? ["Yes", "No"]
        : question.options;
    return options.includes(answer);
  }
  if (question.input === "multi_choice")
    return parseMultiChoiceAnswer(answer, question.options) !== null;
  return true;
}

/** "Namecheap — Full Stack Engineer", one entry per earlier role. */
function rolesLine(roles: NeedsYouPriorDecision["roles"]): string {
  return roles
    .map((role) => [role.company, role.title].filter(Boolean).join(" — "))
    .join("; ");
}

/**
 * The person's earlier answers to this question, each for one role only.
 * "Use this answer" only fills the answer in. Saving stays the person's
 * own click, with this card's scope.
 */
export function PriorDecisions(props: {
  decisions?: readonly NeedsYouPriorDecision[] | undefined;
  question: Pick<NeedsYouTask, "prompt" | "input" | "options">;
  disabled: boolean;
  onUse: (answer: string) => void;
}) {
  if (!props.decisions?.length) return null;
  return (
    <ul
      aria-label="Your earlier answers"
      className="grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) p-3 text-(length:--text-small)"
      data-prior-decisions
    >
      {props.decisions.map((decision) => (
        <li
          className="grid gap-1 break-words [overflow-wrap:anywhere]"
          data-prior-decision={decision.taskId}
          key={decision.taskId}
        >
          <p className="text-foreground-soft">
            Previously answered for {rolesLine(decision.roles)} on{" "}
            {answeredOn(decision.resolvedAt)} (
            {decision.roles.length > 1 ? "those roles only" : "one role only"}):
          </p>
          {decision.prompt !== props.question.prompt ? (
            <p
              className="line-clamp-2 text-foreground-muted"
              title={decision.prompt}
            >
              Asked: {decision.prompt}
            </p>
          ) : null}
          <p className="whitespace-pre-wrap font-medium text-foreground">
            {decision.answer}
          </p>
          {fitsControl(props.question, decision.answer) ? (
            <Button
              className="w-fit"
              disabled={props.disabled}
              onClick={() => props.onUse(decision.answer)}
              size="sm"
              variant="outline"
            >
              Use this answer
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
