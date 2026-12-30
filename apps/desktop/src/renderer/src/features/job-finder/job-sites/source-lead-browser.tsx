import { Button } from "@renderer/components/ui/button";

import { Input } from "@renderer/components/ui/input";

import { siteCount, type SourceLead as Lead } from "./source-lead-types";
import type { useSourceLeads } from "./use-source-leads";

import { SourceLeadRow } from "./source-lead-row";

export function SourceLeadBrowser({
  model,
}: {
  model: ReturnType<typeof useSourceLeads>;
}) {
  const { busy, error } = model;
  const { query, setQuery, setPages, text, rows } = model.list;
  const { onlyPicked } = model.picks;
  return (
    <>
      {!onlyPicked && (
        <Input
          type="search"
          value={query}
          aria-label="Filter employer boards"
          maxLength={300}
          placeholder="Filter by employer, role, location or website"
          disabled={busy}
          onChange={(event) => {
            setQuery(event.target.value);
            setPages([null]);
          }}
        />
      )}
      {rows && rows.length > 0 ? (
        <>
          <SourceLeadPreviewControls model={model} rows={rows} />
          <ul className="divide-y divide-(--surface-panel-border)">
            {rows.map((site) => (
              <SourceLeadRow key={site.url} site={site} model={model} />
            ))}
          </ul>
        </>
      ) : rows ? (
        <p role="status">
          {text
            ? "No matching boards. Try another employer or role."
            : "No new boards in past jobs yet. Ask the Assistant to research sites for your goals."}
        </p>
      ) : (
        !error && <p role="status">Looking through saved jobs…</p>
      )}

      <SourceLeadPager model={model} />
    </>
  );
}

function SourceLeadPreviewControls({
  model,
  rows,
}: {
  model: ReturnType<typeof useSourceLeads>;
  rows: Lead[];
}) {
  const { busy, previews, unchecked, checkedCount, setComparing } = model;
  const { onlyPicked, setPicked, setOnlyPicked, choosePastMatches } =
    model.picks;
  const { cursor } = model.list;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {onlyPicked ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || previews.waiting}
          onClick={() => {
            setPicked(new Map());
            setOnlyPicked(false);
          }}
        >
          Clear selection
        </Button>
      ) : rows.some((site) => site.goodFits > 0) || cursor ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || previews.waiting}
          onClick={() => void choosePastMatches()}
        >
          Select sites with past 65+ scores
        </Button>
      ) : (
        <span className="text-xs text-foreground-muted">
          Past jobs and scores
        </span>
      )}
      {onlyPicked && checkedCount > 0 && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => setComparing(true)}
        >
          Compare openings
        </Button>
      )}
      {previews.waiting ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-foreground-muted" role="status">
            Checked {previews.progress.done} of {previews.progress.total}
          </span>
          <Button size="sm" variant="ghost" onClick={previews.stop}>
            Stop checking
          </Button>
        </div>
      ) : (
        unchecked.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void previews.check(unchecked)}
          >
            {onlyPicked
              ? `Check selected sites (${unchecked.length})`
              : `Check this page (${unchecked.length})`}
          </Button>
        )
      )}
    </div>
  );
}

function SourceLeadPager({
  model,
}: {
  model: ReturnType<typeof useSourceLeads>;
}) {
  const { busy } = model;
  const { page, pages, cursor, setPages } = model.list;
  const { onlyPicked } = model.picks;
  if (onlyPicked || !page || page.total <= 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-xs text-foreground-muted">
        {siteCount(page.total)} · Page {pages.length}
      </span>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || !cursor}
        onClick={() => setPages(pages.slice(0, -1))}
      >
        Previous
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !page.nextCursor}
        onClick={() => setPages([...pages, page.nextCursor])}
      >
        Next
      </Button>
    </div>
  );
}
