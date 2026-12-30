import { forwardRef, useId } from "react";
import {
  formatMultiChoiceAnswer,
  parseMultiChoiceAnswer,
  type NeedsYouTask,
} from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { cn } from "@renderer/lib/cn";
import { plainText } from "../shared/handoff-text";
import { eligibilityOption } from "../shared/triage-format";

/** Above this many options a choice is a menu, not a row of chips. */
const CHIP_LIMIT = 8;

// A mixed proposal cannot be represented by the form's chips alone. Keep
// every item available to remove, including ones the form doesn't offer.
function proposedItems(value: string): string[] {
  if (value.trimStart().startsWith("[")) {
    try {
      const items: unknown = JSON.parse(value);
      if (
        Array.isArray(items) &&
        items.length &&
        items.every((item) => typeof item === "string")
      )
        return items;
    } catch {
      // Show the original wording as one item.
    }
  }
  return [value];
}

/**
 * One compact answer control for a workbench card, matching the question's
 * own input: Yes/No and short choices as chips, longer choices as a menu,
 * numbers and short text as a one-line field, and long text as a box. The
 * first control takes the ref, so the card can move focus to it.
 */
export const InlineAnswer = forwardRef<
  HTMLElement,
  {
    question: Pick<NeedsYouTask, "prompt" | "input" | "options" | "eligibilityContinuation">;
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
    const options =
      question.input === "boolean" && question.options.length === 0
        ? ["Yes", "No"]
        : question.options;
    const unlisted = review && value && !options.includes(value);
    return (
      <>
        {unlisted && (
          <p id={hintId} data-answer-unlisted className="text-sm break-words">
            <strong className="whitespace-pre-wrap">{value}</strong> isn’t among
            the form’s choices. Pick a replacement or uncheck this answer.
          </p>
        )}
        {options.length > CHIP_LIMIT ? (
          <select
            aria-describedby={unlisted ? hintId : undefined}
            aria-label={label}
            className="h-8 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 text-(length:--text-small)"
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            ref={ref as React.Ref<HTMLSelectElement>}
            value={unlisted ? "" : value}
          >
            <option value="">
              {unlisted ? "Choose a replacement…" : "Choose…"}
            </option>
            {options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        ) : (
          <div
            aria-describedby={unlisted ? hintId : undefined}
            aria-label={label}
            className="flex flex-wrap gap-1.5"
            role="group"
          >
            {options.map((option, index) => (
              <button
                aria-pressed={value === option}
                className={cn(
                  FILTER_CHIP_CLASS,
                  value === option && FILTER_CHIP_ACTIVE_CLASS,
                )}
                disabled={disabled}
                key={option}
                onClick={() => onChange(option)}
                ref={
                  index === 0
                    ? (ref as React.Ref<HTMLButtonElement>)
                    : undefined
                }
                type="button"
              >
                {eligibilityOption(question, option)}
              </button>
            ))}
          </div>
        )}
      </>
    );
  }
  if (question.input === "multi_choice") {
    const chosen =
      parseMultiChoiceAnswer(value, question.options) ??
      (review && value ? proposedItems(value) : []);
    const unlisted = chosen.filter((item) => !question.options.includes(item));
    function change(next: string[]) {
      // Toggling a listed option must not silently discard unlisted items.
      onChange(
        !next.length
          ? ""
          : next.some((item) => !question.options.includes(item))
            ? JSON.stringify(next)
            : formatMultiChoiceAnswer(next, question.options),
      );
    }
    return (
      <>
        {unlisted.length > 0 && (
          <div id={hintId} data-answer-unlisted className="grid gap-1 text-sm">
            <p>
              The form doesn’t offer the following choices. Remove them or
              uncheck this answer.
            </p>
            {unlisted.map((item, index) => (
              <div
                key={index}
                className="flex items-center justify-between gap-2"
              >
                <strong className="whitespace-pre-wrap break-words">
                  {item || "“”"}
                </strong>
                <button
                  type="button"
                  disabled={disabled}
                  className="shrink-0 underline"
                  aria-label={`Remove ${item}`}
                  onClick={() =>
                    change(chosen.filter((entry) => entry !== item))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        <div
          aria-label={label}
          aria-describedby={unlisted.length ? hintId : undefined}
          className="flex flex-wrap gap-1.5"
          role="group"
        >
          {question.options.map((option, index) => {
            const on = chosen.includes(option);
            return (
              <button
                aria-pressed={on}
                className={cn(
                  FILTER_CHIP_CLASS,
                  on && FILTER_CHIP_ACTIVE_CLASS,
                )}
                disabled={disabled}
                key={option}
                onClick={() => {
                  const next = on
                    ? chosen.filter((item) => item !== option)
                    : [...chosen, option];
                  change(next);
                }}
                ref={
                  index === 0
                    ? (ref as React.Ref<HTMLButtonElement>)
                    : undefined
                }
                type="button"
              >
                {option}
              </button>
            );
          })}
        </div>
      </>
    );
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
