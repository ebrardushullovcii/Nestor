import { plural, waitingBadge } from "../../../shared/triage-format";
import type { AnswerCardProps } from "./answer-card-props";
import { PriorDecisions } from "../../profile-answers/prior-decisions";
import { QuestionVersions } from "../../profile-answers/question-versions";
import { StillNeeds } from "../../workbench/cards/triage-card-exits";
import { SelectBox } from "../../workbench/cards/triage-card-frame";
import type { useAnswerCardDraft } from "./use-answer-card-draft";

export function AnswerCardHeading({
  props,
  card,
}: {
  props: Pick<AnswerCardProps, "onSelect" | "relatedReview" | "selected">;
  card: Pick<
    ReturnType<typeof useAnswerCardDraft>,
    | "prompt"
    | "scope"
    | "group"
    | "stillNeeds"
    | "companyText"
    | "value"
    | "busy"
    | "setPrefilled"
    | "draft"
    | "roles"
    | "target"
    | "lead"
  >;
}) {
  const {
    prompt,
    scope,
    group,
    stillNeeds,
    companyText,
    value,
    busy,
    setPrefilled,
    draft,
    roles,
    target,
    lead,
  } = card;
  return (
    <div className="flex min-w-0 items-start gap-3">
      <SelectBox
        checked={props.selected}
        label={prompt}
        onChange={props.onSelect}
      />
      <div className="grid min-w-0 flex-1 gap-2">
        <h3 className="break-words font-medium [overflow-wrap:anywhere]">
          {prompt}
        </h3>
        <div className="flex flex-wrap items-center gap-2 text-(length:--text-small) text-foreground-soft">
          <span
            className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground"
            data-unlocks
            title={
              scope !== "employer" &&
              group.unlocks > 0 &&
              group.waiting > group.unlocks
                ? `${plural(group.waiting, "application waits", "applications wait")} on this answer. ${group.unlocks.toLocaleString()} can continue right away.`
                : undefined
            }
          >
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-primary"
            />
            <span>
              {scope === "employer"
                ? `${group.waiting} waiting`
                : group.linkedRechecks
                  ? `${group.unlocks} can continue · ${plural(group.linkedRechecks, "needs a recheck", "need a recheck")}`
                  : waitingBadge(group.waiting, group.unlocks, stillNeeds)}
              {companyText ? ` · ${companyText}` : ""}
            </span>
          </span>
          {group.closed ? <span>Posting closed</span> : null}
          {group.rechecking ? (
            <span data-rechecking>
              Rechecking with your saved answers before asking you
            </span>
          ) : null}
        </div>
        {group.linkedRechecks ? (
          <p className="text-(length:--text-small) text-foreground-soft">
            Some forms ask for this fact differently. Nestor checks how your
            answer fits each of those fields before filling it in.
          </p>
        ) : null}
        {!value.trim() && props.relatedReview}
        <PriorDecisions
          decisions={group.priorDecisions}
          disabled={busy}
          onUse={(answer) => {
            setPrefilled(true);
            draft.change(answer, scope === "global", roles.ids, target);
          }}
          question={lead}
        />
        <QuestionVersions
          item={group}
          task={lead}
          recipients={scope === "employer" ? roles.ids : undefined}
          answer={value}
        />
        <StillNeeds lines={stillNeeds} />
      </div>
    </div>
  );
}
