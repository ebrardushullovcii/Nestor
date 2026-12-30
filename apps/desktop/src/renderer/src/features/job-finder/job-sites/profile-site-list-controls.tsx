import type { JobSiteListSort } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";

import { Input } from "@renderer/components/ui/input";

import type { useProfileSiteList } from "./use-profile-site-list";
import type { useProfileSiteBulkActions } from "./use-profile-site-bulk-actions";

export function ProfileSiteFilters({
  controls,
}: {
  controls: ReturnType<typeof useProfileSiteList>;
}) {
  const {
    query: { text, filter, sort },
    setText,
    setFilter,
    setSort,
  } = controls;
  return (
    <>
      <Input
        aria-label="Find a site"
        className="min-w-20 flex-1"
        placeholder="Find a site"
        size="toolbar"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <select
        aria-label="Site filter"
        className="h-8 min-w-0 max-w-28 shrink rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
        value={filter}
        onChange={(event) => setFilter(event.target.value as typeof filter)}
      >
        <option value="all">All</option>
        <option value="enabled">Enabled</option>
        <option value="disabled">Disabled</option>
        <option value="needs_attention">Needs attention</option>
        <option value="unchecked">Unchecked</option>
      </select>
      <select
        aria-label="Site sort"
        className="h-8 min-w-0 max-w-28 shrink rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
        value={sort}
        onChange={(event) => setSort(event.target.value as JobSiteListSort)}
      >
        <option value="label">Name</option>
        <option value="spend_desc">30d spend</option>
        <option value="fit65_desc">30d matches</option>
      </select>
    </>
  );
}

export function ProfileSiteBulkButtons({
  bulk,
  selectedCount,
  canCheck,
  isSiteCheckRunning,
}: {
  bulk: ReturnType<typeof useProfileSiteBulkActions>;
  selectedCount: number;
  canCheck: boolean;
  isSiteCheckRunning: boolean | undefined;
}) {
  const { changing, readingSelection, checkSelected, setEnabled } = bulk;
  return (
    <>
      {canCheck ? (
        <Button
          aria-label={`Check ${selectedCount.toLocaleString()} selected`}
          disabled={readingSelection || isSiteCheckRunning === true}
          pending={readingSelection}
          size="toolbar"
          title={
            isSiteCheckRunning
              ? "A site check is running. Stop it or wait for it to finish."
              : "Check how to search each selected site, one after another"
          }
          variant="outline"
          onClick={() => {
            void checkSelected();
          }}
        >
          Check selected
        </Button>
      ) : null}
      <Button
        aria-label={`Turn on ${selectedCount.toLocaleString()} selected`}
        disabled={changing !== null}
        pending={changing === true}
        size="toolbar"
        onClick={() => {
          void setEnabled(true);
        }}
      >
        Turn on
      </Button>
      <Button
        aria-label={`Turn off ${selectedCount.toLocaleString()} selected`}
        disabled={changing !== null}
        pending={changing === false}
        size="toolbar"
        variant="outline"
        onClick={() => {
          void setEnabled(false);
        }}
      >
        Turn off
      </Button>
    </>
  );
}
