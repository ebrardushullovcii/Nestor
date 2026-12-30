import { useEffect, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  Info,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import type { AssistantMessagePart } from "@nestor/contracts";

import { Disclosure } from "@renderer/components/ui/disclosure";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { searchSelectedSites } from "../shared/search-selected-sites";
import { sourceReviewHref } from "../shared/job-finder-route-hrefs";
import {
  describeFailure,
  TECHNICAL_DETAILS_LABEL,
  type FailureDescription,
} from "../shared/describe-failure";
import type { AssistantPartActions } from "./assistant-message-parts";

type AddedSourcesPart = Extract<
  AssistantMessagePart,
  { type: "added_sources" }
>;

const PROVIDER_FEED_LABELS: Record<string, string> = {
  greenhouse: "Greenhouse JSON",
  ashby: "Ashby JSON",
  lever: "Lever JSON",
  workday: "Workday",
  workable: "Workable",
  icims: "iCIMS",
  linkedin: "LinkedIn",
};

export function formatSourceFeedType(detectedProvider: string | null): string {
  const normalized = detectedProvider?.trim().toLowerCase() ?? "";
  if (!normalized) return "Careers page";
  const known = PROVIDER_FEED_LABELS[normalized];
  if (known) return known;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function formatSampleJobCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "job seen" : "jobs seen"}`;
}

export function AddedSourcesCard(props: {
  part: AddedSourcesPart;
  actions: AssistantPartActions;
}) {
  const { part, actions } = props;
  const [undoBusy, setUndoBusy] = useState(false);
  const [removingIds, setRemovingIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [removedIds, setRemovedIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [rowUndoIds, setRowUndoIds] = useState<ReadonlyMap<number, number>>(
    () => new Map(),
  );
  const [note, setNote] = useState<string | FailureDescription | null>(null);

  const [starting, setStarting] = useState(false);
  const [enabledIds, setEnabledIds] = useState<ReadonlySet<number> | null>(
    null,
  );
  const checkSitesRef = useRef(actions.onReadSites);
  checkSitesRef.current = actions.onReadSites;
  const addedIdsKey = part.added.map((item) => item.id).join(",");

  useEffect(() => {
    const checkSites = checkSitesRef.current;
    if (!checkSites || part.status === "undone" || part.added.length === 0) {
      return;
    }
    const siteIds = part.added.map((item) => item.id);
    let live = true;
    let revision = 0;
    const syncExistence = () => {
      const request = ++revision;
      void checkSites(siteIds)
        .then((sites) => {
          if (!live || request !== revision) return;
          setRemovedIds(new Set(siteIds.filter((id) => !sites.has(id))));
          setEnabledIds(new Set(siteIds.filter((id) => sites.get(id))));
        })
        .catch(() => {
          if (live && request === revision) {
            setEnabledIds(null);
            setNote("Could not read Job sites. Check your sites in Profile.");
          }
        });
    };
    syncExistence();
    const stop = window.nestor?.jobs?.onChange((change) => {
      if (change.cause === "sites") syncExistence();
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [addedIdsKey, part.added, part.status]);

  const undone = part.status === "undone";
  const partiallyUndone = part.status === "partially_undone";
  const searchIds = part.added
    .map((item) => item.id)
    .filter((id) => enabledIds?.has(id) && !removedIds.has(id));
  const searchAdded = async () => {
    if (undone || !searchIds.length || starting || !actions.onReadSites) return;
    setStarting(true);
    setNote(null);
    try {
      setNote(
        await searchSelectedSites(
          part.added.filter((site) => searchIds.includes(site.id)),
          actions,
        ),
      );
    } catch (error) {
      setNote(describeFailure(error, { action: "start the search" }));
    } finally {
      setStarting(false);
    }
  };
  const allIndividuallyRemoved =
    part.added.length > 0 &&
    part.added.every((item) => removedIds.has(item.id));
  // Hide Undo batch whenever the batch is no longer "applied" (once Undo runs,
  // its journal entry is consumed even on partial undo).
  const canUndoBatch =
    Boolean(part.receiptId) &&
    part.status === "applied" &&
    !allIndividuallyRemoved &&
    part.added.length > 0;

  const removeOne = async (siteId: number, label: string) => {
    setRemovingIds((current) => new Set(current).add(siteId));
    setNote(null);
    try {
      const outcome = actions.onRemoveSite
        ? await actions.onRemoveSite(siteId)
        : { status: "unavailable" as const };
      if (outcome.status === "removed") {
        setRemovedIds((current) => new Set(current).add(siteId));
        if (outcome.undoId !== null) {
          const undoId = outcome.undoId;
          setRowUndoIds((current) => new Map(current).set(siteId, undoId));
        }
        setNote(`Removed ${label}.`);
      } else if (outcome.status === "already_removed") {
        setRemovedIds((current) => new Set(current).add(siteId));
        setNote(`${label} was already removed.`);
      } else {
        setNote(`Could not remove ${label}.`);
      }
    } catch {
      setNote(`Could not remove ${label}.`);
    } finally {
      setRemovingIds((current) => {
        const next = new Set(current);
        next.delete(siteId);
        return next;
      });
    }
  };

  const restoreOne = async (siteId: number, undoId: number, label: string) => {
    if (!actions.onUndoSiteChange) return;
    setRemovingIds((current) => new Set(current).add(siteId));
    setNote(null);
    try {
      const restored = await actions.onUndoSiteChange(undoId);
      setRowUndoIds((current) => {
        const next = new Map(current);
        next.delete(siteId);
        return next;
      });
      if (restored) {
        setRemovedIds((current) => {
          const next = new Set(current);
          next.delete(siteId);
          return next;
        });
        setNote(`Restored ${label}.`);
      } else {
        setNote(`Could not restore ${label}.`);
      }
    } catch {
      setNote(`Could not restore ${label}.`);
    } finally {
      setRemovingIds((current) => {
        const next = new Set(current);
        next.delete(siteId);
        return next;
      });
    }
  };

  return (
    <div
      className="grid gap-2 rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel-raised) px-3 py-2.5"
      data-assistant-added-sources={part.batchId}
      data-assistant-added-sources-status={
        allIndividuallyRemoved && !undone ? "removed" : part.status
      }
    >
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
            <span className="text-xs text-muted-foreground">
              Partly undone.
            </span>
          ) : null}
        </div>
        {canUndoBatch && part.receiptId ? (
          <button
            className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-button) border border-(--control-border) px-2 py-1 text-xs font-medium text-foreground outline-none hover:bg-secondary focus-ring disabled:opacity-50"
            data-assistant-undo-batch
            disabled={starting || undoBusy || removingIds.size > 0}
            onClick={() => {
              const receiptId = part.receiptId;
              if (!receiptId) return;
              setUndoBusy(true);
              setNote(null);
              void actions
                .onUndo(receiptId)
                .then((message) => {
                  if (message) setNote(message);
                })
                .finally(() => setUndoBusy(false));
            }}
            type="button"
          >
            <RotateCcw aria-hidden="true" className="size-3" />
            Undo batch
          </button>
        ) : undone ? (
          <span className="shrink-0 text-xs text-muted-foreground">Undone</span>
        ) : allIndividuallyRemoved ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            Removed
          </span>
        ) : null}
      </div>

      {part.added.length > 0 ? (
        <ul className="grid overflow-hidden rounded-(--radius-field) border border-(--control-border) bg-background">
          {part.added.map((item, index) => {
            const isRemoved = undone || removedIds.has(item.id);
            const isRemoving = removingIds.has(item.id);
            const rowUndoId = rowUndoIds.get(item.id);
            const feedType = formatSourceFeedType(item.detectedProvider);
            const metaLine = [item.region, item.reason]
              .filter(Boolean)
              .join(" · ");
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
                    disabled={starting || undoBusy || isRemoving}
                    onClick={() => void removeOne(item.id, item.label)}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" className="size-3" />
                    Remove
                  </button>
                ) : !undone &&
                  rowUndoId !== undefined &&
                  actions.onUndoSiteChange ? (
                  <button
                    aria-label={`Undo removing ${item.label}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-button) px-2 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-ring disabled:opacity-50"
                    disabled={starting || undoBusy || isRemoving}
                    onClick={() =>
                      void restoreOne(item.id, rowUndoId, item.label)
                    }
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
      ) : null}

      {part.skippedDuplicates.length > 0 ? (
        part.skippedDuplicates.length <= 3 ? (
          <p className="text-xs text-muted-foreground">
            Already in Job sites:{" "}
            {part.skippedDuplicates.map((item) => item.label).join(", ")}.
          </p>
        ) : (
          <Disclosure
            className="text-xs text-muted-foreground"
            contentClassName="pt-1"
            summary={`Skipped ${part.skippedDuplicates.length} already in Job sites`}
            summaryClassName="h-5 gap-1 px-0 text-xs font-normal text-muted-foreground hover:bg-transparent [&>svg]:size-3"
          >
            <ul className="grid gap-0.5 pl-4">
              {part.skippedDuplicates.map((item, index) => (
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
      ) : null}

      {part.added.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {!undone && searchIds.length ? (
            <Button
              disabled={undoBusy || removingIds.size > 0}
              pending={starting}
              onClick={() => void searchAdded()}
              size="toolbar"
              type="button"
            >
              <Search aria-hidden="true" />
              Search{" "}
              {searchIds.length === 1
                ? "this site"
                : `these ${searchIds.length} sites`}
            </Button>
          ) : null}
          <button
            className="text-left text-xs font-medium text-(--link) hover:underline focus-ring"
            onClick={() => actions.onOpenRoute(sourceReviewHref(part.added))}
            type="button"
          >
            Review saved jobs in Found · All dates
          </button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
          onClick={() =>
            actions.onOpenRoute("/job-finder/profile?section=sources")
          }
          type="button"
        >
          <ExternalLink aria-hidden="true" className="size-3" />
          Open Job sites
        </button>
        <p
          aria-live="polite"
          className={cn("text-xs text-muted-foreground", !note && "sr-only")}
        >
          {typeof note === "string" ? note : note?.userMessage}
        </p>
        {note && typeof note !== "string" && note.technicalDetails ? (
          <details className="min-w-0 text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              {TECHNICAL_DETAILS_LABEL}
            </summary>
            <p className="whitespace-pre-wrap break-words">
              {note.technicalDetails}
            </p>
          </details>
        ) : null}
      </div>
    </div>
  );
}
