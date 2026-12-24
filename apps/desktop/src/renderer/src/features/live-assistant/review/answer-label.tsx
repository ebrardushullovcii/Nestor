import {
  LIVE_ANSWER_LABELS,
  type LiveAnswerLabel,
  type LiveReviewedAnswer,
} from "@nestor/contracts";
import { ArrowUp, Check, CircleHelp, Minus } from "lucide-react";
import { cn } from "@renderer/lib/utils";

const LOOK = {
  strong: { icon: Check, tone: "text-(--success-text)" },
  could_be_stronger: { icon: ArrowUp, tone: "text-(--info-text)" },
  missed: { icon: Minus, tone: "text-(--warning-text)" },
  unclear: { icon: CircleHelp, tone: "text-muted-foreground" },
};

/** Its sign in its colour. The words stay in the colour of text: a page after an interview is no traffic light. */
export function AnswerLabel(props: {
  label: LiveAnswerLabel;
  className?: string;
}) {
  const { icon: Icon, tone } = LOOK[props.label];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-foreground-soft",
        props.className,
      )}
    >
      <Icon aria-hidden strokeWidth={2.5} className={cn("size-3.5", tone)} />
      {LIVE_ANSWER_LABELS[props.label]}
    </span>
  );
}

/** How many answers have each label, best first, without those nobody got. */
export function countLabels(answers: readonly LiveReviewedAnswer[]) {
  return (Object.keys(LIVE_ANSWER_LABELS) as LiveAnswerLabel[])
    .map((label) => ({
      label,
      count: answers.filter((answer) => answer.label === label).length,
    }))
    .filter(({ count }) => count);
}
