import type { AssistantMessagePart } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { Check, ChevronRight, RotateCcw } from "lucide-react";
import { useState } from "react";
import type { AssistantPartActions } from "./assistant-part-actions";

const TARGET_LABELS: Record<string, string> = {
  profile: "Profile",
  search_preferences: "Preferences",
  settings: "Settings",
  resume_draft: "Resume",
  search_plan: "Search plan",
};

const RECORD_CHANGE_PATTERN = /^(?:Added|Removed) /u;

/**
 * "Changed Headline · Added Education: Example College". A record added or
 * removed names itself; only values edited in place read "Changed".
 */
function describeChangedFields(fields: readonly string[]): string {
  const shown = fields.slice(0, 6);
  const edited = shown.filter((field) => !RECORD_CHANGE_PATTERN.test(field));
  const records = shown.filter((field) => RECORD_CHANGE_PATTERN.test(field));
  return [edited.length > 0 ? `Changed ${edited.join(", ")}` : null, ...records]
    .filter((part): part is string => part !== null)
    .join(" · ")
    .concat(fields.length > 6 ? ` and ${fields.length - 6} more` : "");
}

export function ChangePart(props: {
  part: Extract<AssistantMessagePart, { type: "change" }>;
  actions: AssistantPartActions;
}) {
  const { part } = props;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const undone = part.status === "undone";
  return (
    <div
      className="grid gap-1.5 rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel-raised) px-3 py-2"
      data-assistant-change={part.receiptId}
      data-assistant-change-status={part.status}
    >
      <div className="flex items-start gap-2">
        <Check
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-3.5 shrink-0",
            undone ? "text-muted-foreground" : "text-(--success-text)",
          )}
        />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span
            className={cn(
              "text-(length:--text-small) font-medium text-foreground",
              undone && "line-through opacity-70",
            )}
          >
            {TARGET_LABELS[part.target] ?? "Saved"}: {part.summary}
          </span>
          {part.fields.length > 0 ? (
            <span className="text-xs text-muted-foreground">
              {describeChangedFields(part.fields)}
            </span>
          ) : null}
          {part.status === "partially_undone" ? (
            <span className="text-xs text-muted-foreground">
              Partly undone.
            </span>
          ) : null}
        </div>
        {part.status !== "undone" ? (
          <button
            className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-button) px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring disabled:opacity-50"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void props.actions
                .onUndo(part.receiptId)
                .then((message) => setNote(message))
                .finally(() => setBusy(false));
            }}
            type="button"
          >
            <RotateCcw aria-hidden="true" className="size-3" />
            Undo
          </button>
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground">Undone</span>
        )}
      </div>
      {part.preview.length > 0 ? (
        <button
          aria-expanded={showDiff}
          className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
          onClick={() => setShowDiff((value) => !value)}
          type="button"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3 transition-transform",
              showDiff && "rotate-90",
            )}
          />
          {showDiff ? "Hide what changed" : "Show what changed"}
        </button>
      ) : null}
      {showDiff ? (
        <dl className="grid gap-1.5 text-xs">
          {part.preview.map((entry, index) => (
            <div className="grid gap-0.5" key={`${entry.label}_${index}`}>
              <dt className="font-medium text-foreground">{entry.label}</dt>
              {entry.before ? (
                <dd className="whitespace-pre-line break-words text-muted-foreground line-through">
                  {entry.before}
                </dd>
              ) : null}
              {entry.after ? (
                <dd className="whitespace-pre-line break-words text-foreground">
                  {entry.after}
                </dd>
              ) : null}
            </div>
          ))}
        </dl>
      ) : null}
      {note ? (
        <p aria-live="polite" className="text-xs text-muted-foreground">
          {note}
        </p>
      ) : null}
    </div>
  );
}
