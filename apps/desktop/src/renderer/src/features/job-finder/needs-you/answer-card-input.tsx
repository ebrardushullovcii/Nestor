import { Button } from "@renderer/components/ui/button";
import { Check } from "lucide-react";
import type { AnswerCardProps } from "./answer-card-props";
import { InlineAnswer } from "./inline-answer";
import type { useAnswerCardDraft } from "./use-answer-card-draft";

export function AnswerCardInput({
  props,
  card,
}: {
  props: Pick<AnswerCardProps, "inputRef">;
  card: Pick<
    ReturnType<typeof useAnswerCardDraft>,
    | "disabled"
    | "instant"
    | "recheckOnly"
    | "save"
    | "draft"
    | "scope"
    | "roles"
    | "target"
    | "lead"
    | "value"
    | "recheck"
    | "prefilled"
  >;
}) {
  const {
    disabled,
    instant,
    recheckOnly,
    save,
    draft,
    scope,
    roles,
    target,
    lead,
    value,
    recheck,
    prefilled,
  } = card;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1 basis-64" data-inline-answer>
        <InlineAnswer
          disabled={disabled}
          onChange={(next) => {
            if (instant && !recheckOnly(next)) save(next);
            else draft.change(next, scope === "global", roles.ids, target);
          }}
          question={lead}
          ref={instant ? undefined : props.inputRef}
          value={value}
        />
      </div>
      {instant && !recheck && !prefilled ? null : (
        <Button
          aria-label={recheck ? "Save for recheck" : "Save answer"}
          disabled={disabled || !value.trim()}
          onClick={() => save(value)}
          size="sm"
          variant="primary"
        >
          <Check /> {recheck ? "Save for recheck" : "Save answer"}
        </Button>
      )}
      {recheck && (
        <p
          className="basis-full text-(length:--text-small) text-foreground-soft"
          role="status"
        >
          This choice is missing from the selected forms. Nestor can keep your
          answer and check again. The question will stay open.
        </p>
      )}
    </div>
  );
}
