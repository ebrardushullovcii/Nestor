import { type NeedsYouTask } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { forwardRef, useId } from "react";
import { plainText } from "../../../shared/notices/handoff-text";
import { renderMultipleChoices } from "./inline-multiple-choices";
import { renderSingleChoice } from "./inline-single-choice";

/**
 * One compact answer control for a workbench card, matching the question's
 * own input: Yes/No and short choices as chips, longer choices as a menu,
 * numbers and short text as a one-line field, and long text as a box. The
 * first control takes the ref, so the card can move focus to it.
 */
export const InlineAnswer = forwardRef<
  HTMLElement,
  {
    question: Pick<
      NeedsYouTask,
      "prompt" | "input" | "options" | "eligibilityContinuation"
    >;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    /** Assistant proposals may contain wording a native control would hide. */
    review?: boolean;
    /** A multi-line box (Write or upload); Enter then adds a line. */
    long?: boolean | "expand";
  }
>(function InlineAnswer(
  { question, value, onChange, disabled, long, review },
  ref,
) {
  const label = plainText(question.prompt);
  const hintId = useId();
  if (question.input === "boolean" || question.input === "choice") {
    return renderSingleChoice({
      question,
      review,
      value,
      hintId,
      label,
      disabled,
      onChange,
      ref,
    });
  }
  if (question.input === "multi_choice") {
    return renderMultipleChoices({
      value,
      question,
      review,
      onChange,
      hintId,
      disabled,
      label,
      ref,
    });
  }
  // A native number field erases values such as “3 years” before they're
  // visible. Review the original text, including partial edits, losslessly.
  const reviewNumber = review && question.input === "number";
  if (reviewNumber || (long && question.input === "text"))
    return (
      <>
        {reviewNumber && (
          <p className="text-sm text-foreground-muted" id={hintId}>
            This field takes a number.
          </p>
        )}
        <Textarea
          aria-describedby={reviewNumber ? hintId : undefined}
          aria-label={label}
          inputMode={reviewNumber ? "decimal" : undefined}
          placeholder={reviewNumber ? "A number" : undefined}
          rows={long === "expand" ? 1 : undefined}
          className={
            long === "expand"
              ? "min-h-10 max-h-52 [field-sizing:content]"
              : "min-h-24"
          }
          disabled={disabled}
          maxLength={20000}
          onChange={(event) => onChange(event.target.value)}
          ref={ref as React.Ref<HTMLTextAreaElement>}
          value={value}
        />
      </>
    );
  return (
    <Input
      aria-label={label}
      disabled={disabled}
      maxLength={20000}
      onChange={(event) => onChange(event.target.value)}
      placeholder={question.input === "number" ? "A number" : "Your answer"}
      ref={ref as React.Ref<HTMLInputElement>}
      size="toolbar"
      type={question.input === "number" ? "number" : "text"}
      value={value}
    />
  );
});
