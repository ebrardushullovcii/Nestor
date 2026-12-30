import type { WaitingQuestion } from "@nestor/contracts";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Button } from "@renderer/components/ui/button";
import { distinctRoleLabels, plural } from "../shared/triage-format";

/** The same task can come from different forms. Show the wording and role
 * for each recipient. A new application needs its own selection. */
export function OtherRecipients({
  question,
  others,
  chosen,
  onChange,
  disabled,
}: {
  question: WaitingQuestion;
  others: WaitingQuestion[];
  chosen: WaitingQuestion[];
  onChange: (chosen: WaitingQuestion[]) => void;
  disabled: boolean;
}) {
  const selected = new Set(chosen.map((q) => q.applicationId));
  const labels = distinctRoleLabels(
    others.map((row) => ({
      id: row.applicationId,
      parts: [row.company, row.title, row.location],
    })),
  );
  const oneCompany = others.every(
    (q) => q.company === question.company && q.company.trim(),
  );
  return (
    <details className="text-sm" data-other-recipients={question.taskId}>
      <summary className="cursor-pointer text-foreground-soft">
        {chosen.length
          ? `Also answering for ${plural(chosen.length, "other role", "other roles")}`
          : `Also answer for other roles (${others.length})`}
      </summary>
      <div className="mt-2 grid gap-2 rounded-(--radius-field) border border-(--surface-panel-border) px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-xs text-foreground-soft">
            Only this answer goes to the roles you check. The choice applies to
            this save only.
          </p>
          {others.length > 1 && oneCompany ? (
            <Button
              type="button"
              disabled={disabled}
              variant="outline"
              size="toolbar"
              onClick={() =>
                onChange(selected.size === others.length ? [] : others)
              }
            >
              {selected.size === others.length
                ? "Clear all"
                : `Include all ${others.length} at ${question.company}`}
            </Button>
          ) : null}
        </div>
        {others.map((row) => {
          const label = labels.get(row.applicationId) ?? "";
          const fields = [...new Set([row.prompt, ...row.fieldPrompts])];
          return (
            <label
              key={row.applicationId}
              className="flex cursor-pointer items-start gap-2 border-t border-(--surface-panel-border) pt-2"
            >
              <Checkbox
                aria-label={label}
                className="translate-y-0.5"
                checked={selected.has(row.applicationId)}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...chosen, row]
                      : chosen.filter(
                          (q) => q.applicationId !== row.applicationId,
                        ),
                  )
                }
              />
              <span className="grid min-w-0 flex-1 gap-1 break-words">
                <span className="font-medium">{label}</span>
                {fields.map((prompt) => (
                  <span key={prompt} className="text-foreground-soft">
                    {prompt}
                  </span>
                ))}
                {row.scope.country || row.scope.siteOrigin ? (
                  <span className="text-xs text-foreground-muted">
                    {[row.scope.country, row.scope.siteOrigin]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
    </details>
  );
}
