import type { NeedsYouTask } from "@nestor/contracts";
import {
  formatMultiChoiceAnswer,
  parseMultiChoiceAnswer,
} from "@nestor/contracts";
import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { cn } from "@renderer/lib/cn";
import type { ForwardedRef } from "react";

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

export function renderMultipleChoices({
  value,
  question,
  review,
  onChange,
  hintId,
  disabled,
  label,
  ref,
}: {
  value: string;
  question: Pick<
    NeedsYouTask,
    "prompt" | "input" | "options" | "eligibilityContinuation"
  >;
  review: boolean | undefined;
  onChange: (value: string) => void;
  hintId: string;
  disabled: boolean | undefined;
  label: string;
  ref: ForwardedRef<HTMLElement>;
}) {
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
            The form doesn’t offer the following choices. Remove them or uncheck
            this answer.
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
                onClick={() => change(chosen.filter((entry) => entry !== item))}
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
              className={cn(FILTER_CHIP_CLASS, on && FILTER_CHIP_ACTIVE_CLASS)}
              disabled={disabled}
              key={option}
              onClick={() => {
                const next = on
                  ? chosen.filter((item) => item !== option)
                  : [...chosen, option];
                change(next);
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
    </>
  );
}
