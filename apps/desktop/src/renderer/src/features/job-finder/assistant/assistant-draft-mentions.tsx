import type { AssistantEntityRef } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { X } from "lucide-react";

export function DraftMentions({
  items,
  onChange,
}: {
  items: AssistantEntityRef[];
  onChange: (next: AssistantEntityRef[]) => void;
}) {
  const grouped = items.length > 3;
  const chips = items.map((mention) => {
    const label = mention.label ?? mention.id;
    return (
      <span
        className={cn(
          "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-(--surface-panel-raised) px-2 py-0.5 text-xs",
          grouped && "w-full justify-between",
        )}
        key={`${mention.kind}_${mention.id}`}
      >
        <span className="truncate" title={label}>
          @{label}
        </span>
        <button
          aria-label={`Remove ${label}`}
          className="focus-ring shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => onChange(items.filter((entry) => entry !== mention))}
          type="button"
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      </span>
    );
  });
  if (!grouped) return <>{chips}</>;
  return (
    <details className="w-full min-w-0 text-xs" data-draft-mentions>
      <summary className="focus-ring w-fit cursor-pointer rounded-(--radius-small) py-1 font-medium">
        {items.length.toLocaleString()}{" "}
        {items.every((item) => item.kind === "job")
          ? "jobs attached"
          : "mentions"}{" "}
        · Review
      </summary>
      <div className="grid max-h-36 gap-1 overflow-y-auto pr-1">{chips}</div>
    </details>
  );
}
