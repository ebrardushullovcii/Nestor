import { forwardRef } from "react";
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

/** Above this many options a choice is a menu, not a row of chips. */
const CHIP_LIMIT = 8;

/**
 * One compact answer control for a workbench card, matching the question's
 * own input: Yes/No and short choices as chips, longer choices as a menu,
 * numbers and short text as a one-line field, and long text as a box. The
 * first control takes the ref, so the card can move focus to it.
 */
export const InlineAnswer = forwardRef<
  HTMLElement,
  {
    question: Pick<NeedsYouTask, "prompt" | "input" | "options">;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    /** A multi-line box (Write or upload); Enter then adds a line. */
    long?: boolean;
  }
>(function InlineAnswer({ question, value, onChange, disabled, long }, ref) {
  const label = question.prompt;
  if (question.input === "boolean" || question.input === "choice") {
    const options =
      question.input === "boolean" && question.options.length === 0
        ? ["Yes", "No"]
        : question.options;
    if (options.length > CHIP_LIMIT)
      return (
        <select
          aria-label={label}
          className="h-9 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 text-(length:--text-small)"
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          ref={ref as React.Ref<HTMLSelectElement>}
          value={value}
        >
          <option value="">Choose…</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    return (
      <div aria-label={label} className="flex flex-wrap gap-1.5" role="group">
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
              index === 0 ? (ref as React.Ref<HTMLButtonElement>) : undefined
            }
            type="button"
          >
            {option}
          </button>
        ))}
      </div>
    );
  }
  if (question.input === "multi_choice") {
    const chosen = parseMultiChoiceAnswer(value, question.options) ?? [];
    return (
      <div aria-label={label} className="flex flex-wrap gap-1.5" role="group">
        {question.options.map((option, index) => {
          const on = chosen.includes(option);
          return (
            <button
              aria-pressed={on}
              className={cn(FILTER_CHIP_CLASS, on && FILTER_CHIP_ACTIVE_CLASS)}
              disabled={disabled}
              key={option}
              onClick={() => {
                const next = on
                  ? chosen.filter((item) => item !== option)
                  : [...chosen, option];
                onChange(
                  next.length
                    ? formatMultiChoiceAnswer(next, question.options)
                    : "",
                );
              }}
              ref={
                index === 0 ? (ref as React.Ref<HTMLButtonElement>) : undefined
              }
              type="button"
            >
              {option}
            </button>
          );
        })}
      </div>
    );
  }
  if (long && question.input === "text")
    return (
      <Textarea
        aria-label={label}
        className="min-h-24"
        disabled={disabled}
        maxLength={20000}
        onChange={(event) => onChange(event.target.value)}
        ref={ref as React.Ref<HTMLTextAreaElement>}
        value={value}
      />
    );
  return (
    <Input
      aria-label={label}
      className="h-9"
      disabled={disabled}
      maxLength={20000}
      onChange={(event) => onChange(event.target.value)}
      placeholder={question.input === "number" ? "A number" : "Your answer"}
      ref={ref as React.Ref<HTMLInputElement>}
      type={question.input === "number" ? "number" : "text"}
      value={value}
    />
  );
});
