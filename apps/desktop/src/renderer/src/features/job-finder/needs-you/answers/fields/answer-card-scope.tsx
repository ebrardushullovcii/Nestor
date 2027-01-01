import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import type { AnswerCardProps } from "./answer-card-props";
import { CardExits, ProfileTargetNote } from "../../workbench/cards/triage-card-exits";
import type { useAnswerCardDraft } from "./use-answer-card-draft";

export function AnswerCardScope({
  props,
  card,
}: {
  props: Pick<AnswerCardProps, "onDecline" | "onSkip">;
  card: Pick<
    ReturnType<typeof useAnswerCardDraft>,
    | "country"
    | "scope"
    | "busy"
    | "setScope"
    | "draft"
    | "value"
    | "roles"
    | "target"
    | "group"
    | "suggestedTarget"
    | "setTarget"
    | "keptWithEmployer"
  >;
}) {
  const {
    country,
    scope,
    busy,
    setScope,
    draft,
    value,
    roles,
    target,
    group,
    suggestedTarget,
    setTarget,
    keptWithEmployer,
  } = card;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-(length:--text-small)">
        <div
          aria-label="Where this answer is used"
          className="inline-flex rounded-full border border-(--surface-panel-border) p-0.5"
          role="group"
        >
          {(
            [
              [
                "global",
                country === null
                  ? "Waiting applications only"
                  : country
                    ? `Every site · ${country}`
                    : "All sites",
              ],
              ["employer", "Company or role only"],
            ] as const
          ).map(([option, label]) => (
            <HintTip
              content={
                option === "employer"
                  ? "Use this answer only for the company or roles you choose."
                  : country === null
                    ? "Use this answer for the applications waiting now."
                    : country
                      ? `Reuse this answer for matching questions on any site in ${country}.`
                      : "Reuse this answer for matching questions across job sites."
              }
              key={option}
            >
              <button
                aria-pressed={scope === option}
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-foreground-soft outline-none focus-ring",
                  scope === option &&
                    "bg-accent-tint font-medium text-foreground",
                )}
                disabled={busy}
                onClick={() => {
                  setScope(option);
                  draft.change(value, option === "global", roles.ids, target);
                }}
                type="button"
              >
                {label}
              </button>
            </HintTip>
          ))}
        </div>
        <CardExits
          disabled={busy}
          onDecline={props.onDecline}
          onSkip={props.onSkip}
          waiting={group.waiting}
        />
      </div>
      {scope === "global" && suggestedTarget ? (
        <ProfileTargetNote
          disabled={busy}
          onChange={(next) => {
            setTarget(next);
            draft.change(value, true, roles.ids, next);
          }}
          suggested={suggestedTarget}
          target={target}
        />
      ) : null}
      {scope === "employer" ? roles.picker : null}
      {scope === "employer" && keptWithEmployer && roles.ids.length ? (
        <p
          className="text-(length:--text-small) text-foreground-soft"
          data-kept-with-employer
        >
          Also kept in your Profile as asked by{" "}
          {group.applications.find((role) => roles.ids.includes(role.id))
            ?.company || "this employer"}
          . Other applications use it only where it is equally true.
        </p>
      ) : null}
    </>
  );
}
