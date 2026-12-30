import { cn } from "@renderer/lib/cn";
import { RotateCcw, Trash2 } from "lucide-react";
import type { AddedSourcesPart, useAddedSources } from "./use-added-sources";

const PROVIDER_FEED_LABELS: Record<string, string> = {
  greenhouse: "Greenhouse JSON",
  ashby: "Ashby JSON",
  lever: "Lever JSON",
  workday: "Workday",
  workable: "Workable",
  icims: "iCIMS",
  linkedin: "LinkedIn",
};

function formatSourceFeedType(detectedProvider: string | null): string {
  const normalized = detectedProvider?.trim().toLowerCase() ?? "";
  if (!normalized) return "Careers page";
  const known = PROVIDER_FEED_LABELS[normalized];
  if (known) return known;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function formatSampleJobCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "job seen" : "jobs seen"}`;
}

export function AddedSourcesList({
  added,
  rows,
  undone,
}: {
  added: AddedSourcesPart["added"];
  rows: ReturnType<typeof useAddedSources>["rows"];
  undone: boolean;
}) {
  const {
    removedIds,
    removingIds,
    rowUndoIds,
    enabledIds,
    locked,
    removeOne,
    restoreOne,
    canRestore,
  } = rows;
  return added.length > 0 ? (
    <ul className="grid overflow-hidden rounded-(--radius-field) border border-(--control-border) bg-background">
      {added.map((item, index) => {
        const isRemoved = undone || removedIds.has(item.id);
        const isRemoving = removingIds.has(item.id);
        const rowUndoId = rowUndoIds.get(item.id);
        const feedType = formatSourceFeedType(item.detectedProvider);
        const metaLine = [item.region, item.reason].filter(Boolean).join(" · ");
        return (
          <li
            className={cn(
              "flex items-start gap-2 px-2.5 py-2",
              index > 0 && "border-t border-(--control-border)",
              isRemoved && "opacity-65",
            )}
            data-added-source-id={item.id}
            key={item.id}
          >
            <div className="grid min-w-0 flex-1 gap-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    "truncate text-(length:--text-small) font-medium text-foreground",
                    isRemoved && "line-through",
                  )}
                >
                  {item.label}
                </span>
                {!isRemoved && enabledIds && !enabledIds.has(item.id) ? (
                  <span className="text-xs text-muted-foreground">Off</span>
                ) : null}
                <span className="inline-flex shrink-0 items-center rounded-full border border-(--control-border) bg-(--surface-panel) px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                  {feedType}
                </span>
                {item.sampleJobCount !== null ? (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {formatSampleJobCount(item.sampleJobCount)}
                  </span>
                ) : null}
              </div>
              <span
                className="truncate text-xs text-muted-foreground"
                title={item.url}
              >
                {item.url}
              </span>
              {metaLine ? (
                <span className="text-xs text-muted-foreground">
                  {metaLine}
                </span>
              ) : null}
            </div>
            {!isRemoved ? (
              <button
                aria-label={`Remove ${item.label}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-button) px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring disabled:opacity-50"
                data-remove-source={item.id}
                disabled={locked || isRemoving}
                onClick={() => void removeOne(item.id, item.label)}
                type="button"
              >
                <Trash2 aria-hidden="true" className="size-3" />
                Remove
              </button>
            ) : !undone && rowUndoId !== undefined && canRestore ? (
              <button
                aria-label={`Undo removing ${item.label}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-button) px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring disabled:opacity-50"
                disabled={locked || isRemoving}
                onClick={() => void restoreOne(item.id, rowUndoId, item.label)}
                type="button"
              >
                <RotateCcw aria-hidden="true" className="size-3" />
                Undo
              </button>
            ) : !undone ? (
              <span className="shrink-0 py-1 text-xs text-muted-foreground">
                Removed
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  ) : null;
}
