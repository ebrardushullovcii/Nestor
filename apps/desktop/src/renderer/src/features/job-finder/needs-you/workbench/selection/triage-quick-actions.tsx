import {
  FILTER_CHIP_ACTIVE_CLASS,
  FILTER_CHIP_CLASS,
} from "@renderer/components/ui/chip";
import { cn } from "@renderer/lib/cn";
import { AskAssistantButton } from "../../../shared/tools/ask-assistant-button";

export function TriageQuickActions({
  quickGroups,
  questions,
  isOn,
  toggle,
  chosen,
  sectionJumps,
  jumpToSection,
}: {
  quickGroups: {
    key: "roleSpecific" | "closed" | "antiBot";
    label: "Closed" | "Site checks" | "For one employer";
    ids: number[];
  }[];
  questions: number[];
  isOn: (ids: readonly number[]) => boolean;
  toggle: (ids: readonly number[], on: boolean) => void;
  chosen: number[];
  sectionJumps: { id: string; label: string; count: number }[];
  jumpToSection: (sectionId: string) => void;
}) {
  return (
    <>
      {quickGroups.length || questions.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {quickGroups.length ? (
            <span className="text-(length:--text-small) text-foreground-muted">
              Select
            </span>
          ) : null}
          {quickGroups.map(({ key, label, ids }) => {
            const on = isOn(ids);
            return (
              <button
                aria-pressed={on}
                className={cn(
                  FILTER_CHIP_CLASS,
                  on && FILTER_CHIP_ACTIVE_CLASS,
                )}
                key={key}
                onClick={() => toggle(ids, !on)}
                type="button"
              >
                {label} {ids.length.toLocaleString()}
              </button>
            );
          })}
          {questions.length ? (
            <AskAssistantButton
              className="ml-auto"
              label={
                chosen.length
                  ? "Suggest answers for selection"
                  : "Suggest answers"
              }
              prompt={`Suggest answers for ${chosen.length ? "my selected Needs you questions (" + questions.map((id) => "#" + id).join(", ") + ")" : "my waiting Needs you questions"}. Check my profile, résumé, saved answers and the role. Let me review supported answers together and tell me what only I can answer. Keep my drafts and wait for my approval.`}
            />
          ) : null}
        </div>
      ) : null}
      {sectionJumps.length >= 2 ? (
        <nav
          aria-label="Jump to section"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground-muted"
          data-needs-workbench-jumps
        >
          <span>Jump to</span>
          {sectionJumps.map((section) => (
            <button
              className="inline-flex min-h-6 items-center gap-1 rounded-(--radius-small) text-foreground-soft underline-offset-2 transition-colors hover:text-foreground hover:underline focus-ring"
              key={section.id}
              onClick={() => jumpToSection(section.id)}
              type="button"
            >
              <span>{section.label}</span>
              <span className="tabular-nums text-foreground-muted">
                {section.count.toLocaleString()}
              </span>
            </button>
          ))}
        </nav>
      ) : null}
    </>
  );
}
