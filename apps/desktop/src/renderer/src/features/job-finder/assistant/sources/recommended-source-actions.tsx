import { siteComparisonKey } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Search } from "lucide-react";
import { searchSelectedSites } from "../../shared/navigation/search-selected-sites";
import type { AssistantPartActions } from "../parts/assistant-part-actions";

import type { Dispatch, SetStateAction } from "react";
import type { recommendationChoices } from "./recommended-source-choices";
import { type SiteBatch } from "./recommended-sources-draft";
import type { useRecommendedMatches } from "./use-recommended-matches";

export function RecommendedSourceActions({
  matches,
  choices,
  review,
}: {
  matches: ReturnType<typeof useRecommendedMatches>;
  choices: ReturnType<typeof recommendationChoices>;
  review: {
    busy: boolean;
    compare: () => void;
    add: () => Promise<void>;
    setSelection: Dispatch<SetStateAction<Map<string, boolean>>>;
  };
}) {
  const { saved, sync, loadError } = matches;
  const { boards, checked, selected } = choices;
  const { busy, compare, add, setSelection } = review;
  return loadError ? (
    <div role="alert">
      Couldn’t check your saved sites.{" "}
      <Button variant="ghost" size="sm" onClick={() => void sync()}>
        Try again
      </Button>
    </div>
  ) : !saved ? (
    <p role="status">Checking saved sites…</p>
  ) : (
    boards.length > 0 && (
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={busy || !checked.length}
            size="sm"
            onClick={compare}
          >
            Compare openings
          </Button>
          {boards.some(({ current }) => !current) && (
            <Button
              variant="ghost"
              disabled={busy || !selected.length}
              size="sm"
              onClick={() => void add()}
            >
              {selected.length === 0
                ? "Add selected sites"
                : selected.length === 1
                  ? "Add 1 site"
                  : `Add ${selected.length} sites`}
            </Button>
          )}
          {boards.length > 1 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                setSelection(
                  new Map(
                    boards.map(({ key }) => [
                      key,
                      checked.length !== boards.length,
                    ]),
                  ),
                )
              }
            >
              {checked.length === boards.length
                ? "Clear selection"
                : "Select all"}
            </Button>
          )}
        </div>
        <p className="text-xs text-foreground-muted">
          Compare checks the selected sites. Only added sites turn on for future
          searches.
        </p>
      </div>
    )
  );
}
export function RecommendedSourceBatch({
  batch,
  matches,
  actions,
  review,
}: {
  batch: SiteBatch;
  matches: ReturnType<typeof useRecommendedMatches>;
  actions: AssistantPartActions;
  review: {
    busy: boolean;
    openRoute: (route: string) => void;
    undo: (batch: SiteBatch) => Promise<void>;
    perform: (action: string, operation: () => Promise<void>) => Promise<void>;
    setNotice: (notice: string | null) => void;
  };
}) {
  const { saved, loadError } = matches;
  const { undo, busy, perform, setNotice, openRoute } = review;
  const { added, undoId } = batch;
  const live = added.filter((site) => {
    const match = saved?.get(siteComparisonKey(site.url))?.saved;
    return match?.enabled && match.id === site.id;
  });
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-(--surface-panel-border) pt-2">
      <span className="text-xs text-foreground-soft" role="status">
        {added.length === 1
          ? `Added ${added[0]!.label}.`
          : `Added ${added.length} sites.`}
      </span>
      {undoId !== null && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void undo(batch)}
        >
          Undo
        </Button>
      )}
      {live.length > 0 && actions.onReadSites && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || loadError}
          onClick={() =>
            void perform("start a search", async () =>
              setNotice(
                await searchSelectedSites(live, {
                  ...actions,
                  onOpenRoute: openRoute,
                }),
              ),
            )
          }
        >
          <Search aria-hidden />
          {live.length === 1
            ? "Search 1 site now"
            : `Search ${live.length} sites now`}
        </Button>
      )}
    </div>
  );
}
