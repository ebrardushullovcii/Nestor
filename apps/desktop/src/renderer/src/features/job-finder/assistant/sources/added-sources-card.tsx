import { Disclosure } from "@renderer/components/ui/disclosure";
import { cn } from "@renderer/lib/cn";
import { Check, Info, RotateCcw } from "lucide-react";
import { AddedSourcesFooter } from "./added-sources-footer";
import { AddedSourcesList } from "./added-sources-list";
import type { AssistantPartActions } from "../parts/assistant-part-actions";
import { useAddedSources, type AddedSourcesPart } from "./use-added-sources";

export function AddedSourcesCard(props: {
  part: AddedSourcesPart;
  actions: AssistantPartActions;
}) {
  const { part, actions } = props;

  const { state, rows, search, undoBatch } = useAddedSources(part, actions);
  const { allIndividuallyRemoved, undone } = state;
  return (
    <div
      className="grid gap-2 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) px-3 py-2.5"
      data-assistant-added-sources={part.batchId}
      data-assistant-added-sources-status={
        allIndividuallyRemoved && !undone ? "removed" : part.status
      }
    >
      <AddedSourcesHeading
        part={part}
        state={state}
        disabled={rows.locked || rows.removingIds.size > 0}
        undoBatch={undoBatch}
      />
      <AddedSourcesList added={part.added} rows={rows} undone={undone} />
      <SkippedSources sites={part.skippedDuplicates} />
      <AddedSourcesFooter
        part={part}
        actions={actions}
        review={{ state, rows, search, undoBatch }}
      />
    </div>
  );
}

function AddedSourcesHeading({
  part,
  state,
  disabled,
  undoBatch,
}: {
  part: AddedSourcesPart;
  state: ReturnType<typeof useAddedSources>["state"];
  disabled: boolean;
  undoBatch: () => void;
}) {
  const { undone, partiallyUndone, allIndividuallyRemoved, canUndoBatch } =
    state;
  return (
    <div className="flex items-start gap-2">
      {part.added.length === 0 ? (
        <Info
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        />
      ) : (
        <Check
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-3.5 shrink-0",
            undone || allIndividuallyRemoved
              ? "text-muted-foreground"
              : "text-(--success-text)",
          )}
        />
      )}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span
          className={cn(
            "text-(length:--text-small) font-medium text-foreground",
            (undone || allIndividuallyRemoved) && "line-through opacity-70",
          )}
        >
          {part.summary}
        </span>
        {part.requestSummary ? (
          <span className="text-xs text-muted-foreground">
            {part.requestSummary}
          </span>
        ) : null}
        {partiallyUndone ? (
          <span className="text-xs text-muted-foreground">Partly undone.</span>
        ) : null}
      </div>
      {canUndoBatch && part.receiptId ? (
        <button
          className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-button) border border-(--control-border) px-2 py-1 text-xs font-medium text-foreground outline-none hover:bg-secondary focus-ring disabled:opacity-50"
          data-assistant-undo-batch
          disabled={disabled}
          onClick={undoBatch}
          type="button"
        >
          <RotateCcw aria-hidden="true" className="size-3" />
          Undo batch
        </button>
      ) : undone ? (
        <span className="shrink-0 text-xs text-muted-foreground">Undone</span>
      ) : allIndividuallyRemoved ? (
        <span className="shrink-0 text-xs text-muted-foreground">Removed</span>
      ) : null}
    </div>
  );
}
function SkippedSources({
  sites,
}: {
  sites: AddedSourcesPart["skippedDuplicates"];
}) {
  return sites.length > 0 ? (
    sites.length <= 3 ? (
      <p className="text-xs text-muted-foreground">
        Already in Job sites: {sites.map((item) => item.label).join(", ")}.
      </p>
    ) : (
      <Disclosure
        className="text-xs text-muted-foreground"
        contentClassName="pt-1"
        summary={`Skipped ${sites.length} already in Job sites`}
        summaryClassName="h-5 gap-1 px-0 text-xs font-normal text-muted-foreground hover:bg-transparent [&>svg]:size-3"
      >
        <ul className="grid gap-0.5 pl-4">
          {sites.map((item, index) => (
            <li
              className="truncate"
              key={`${item.canonicalUrl}-${String(index)}`}
            >
              {item.label} ({item.canonicalUrl})
            </li>
          ))}
        </ul>
      </Disclosure>
    )
  ) : null;
}
