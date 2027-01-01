import type { NeedsYouTask } from "@nestor/contracts";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { cn } from "@renderer/lib/cn";
import type { ForwardedRef } from "react";
import { eligibilityOption } from "../../../shared/triage-format";
const CHIP_LIMIT = 8;

export function renderSingleChoice({
  question,
  review,
  value,
  hintId,
  label,
  disabled,
  onChange,
  ref,
}: {
  question: Pick<
    NeedsYouTask,
    "prompt" | "input" | "options" | "eligibilityContinuation"
  >;
  review: boolean | undefined;
  value: string;
  hintId: string;
  label: string;
  disabled: boolean | undefined;
  onChange: (value: string) => void;
  ref: ForwardedRef<HTMLElement>;
}) {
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
                index === 0 ? (ref as React.Ref<HTMLButtonElement>) : undefined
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
