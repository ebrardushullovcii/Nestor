import { ArrowLeft } from "lucide-react";

import { Button } from "@renderer/components/ui/button";

import { Input } from "@renderer/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { HintTip } from "@renderer/components/ui/tooltip";

import { OPENINGS_PAGER_BUTTON_CLASS } from "./source-openings";

import type {
  CheckedOpeningsProps as Props,
  OpeningFilter as Filter,
} from "./checked-opening-types";
import type { useCheckedOpenings } from "./use-checked-openings";

export function CheckedOpeningFilters({
  filters,
  selected,
  busy,
  setPage,
}: {
  filters: ReturnType<typeof useCheckedOpenings>["filters"];
  selected: number;
  busy: boolean;
  setPage: (page: number) => void;
}) {
  const { focus, setFocus, query, setQuery, filter, period, setPeriod, show } =
    filters;
  return (
    <>
      <div className="col-span-full flex min-w-0 items-center gap-1">
        {focus && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="All titles"
            title="All titles"
            disabled={busy}
            onClick={() => {
              setPage(focus.page);
              setFocus(null);
            }}
          >
            <ArrowLeft aria-hidden />
          </Button>
        )}
        <Input
          className="min-w-0 flex-1"
          size="toolbar"
          type="search"
          aria-label="Filter checked openings"
          placeholder="Filter…"
          value={query}
          disabled={busy}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
          }}
        />
        <Select
          disabled={busy}
          value={filter}
          onValueChange={(next) => show(next as Filter)}
        >
          <SelectTrigger
            aria-label="Show openings"
            className="w-fit gap-1 data-[size=toolbar]:px-2"
            size="toolbar"
          >
            <SelectValue>
              {filter === "selected" ? "Selected" : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="unsaved">Unsaved</SelectItem>
            <SelectItem value="saved">Saved</SelectItem>
            <SelectItem disabled={!selected} value="selected">
              {`Selected (${selected})`}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select
          disabled={busy}
          value={period}
          onValueChange={(next) => {
            setPeriod(next);
            setPage(0);
          }}
        >
          <SelectTrigger
            aria-label="Date posted"
            className="w-fit gap-1 data-[size=toolbar]:px-2"
            size="toolbar"
          >
            <SelectValue>
              {period === "any"
                ? "All dates"
                : period === "day"
                  ? "24 hours"
                  : period === "week"
                    ? "7 days"
                    : "Undated"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">All dates</SelectItem>
            <SelectItem value="day">Past 24 hours</SelectItem>
            <SelectItem value="week">Past 7 days</SelectItem>
            <SelectItem value="unknown">Date unknown</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {focus && (
        <p className="col-span-full wrap-anywhere text-xs text-foreground-muted">
          {focus.name}
        </p>
      )}
    </>
  );
}

export function CheckedOpeningActions({
  model,
  actions,
  save,
}: {
  model: ReturnType<typeof useCheckedOpenings>;
  actions: { onAsk: Props["onAsk"]; busy: boolean; checking: boolean };
  save: () => void;
}) {
  const {
    selection: { selected, retry, boards },
    saving: { progressMessage: progress },
  } = model;
  const { onAsk, busy, checking } = actions;
  const saveLabel =
    progress ||
    (selected && retry
      ? `Retry ${selected} selected`
      : selected
        ? `Save ${selected} to Found`
        : "Save to Found");

  return (
    // At the smallest sidebar width the selection actions share the
    // footer instead of wrapping either toolbar above the openings.
    <div className="order-last col-span-full flex items-center gap-1 @min-[21rem]/openings:order-none @min-[21rem]/openings:col-span-1">
      <HintTip content="Save jobs to Found without adding sites to future searches.">
        <Button
          aria-label={saveLabel}
          className="px-1.5 tabular-nums @min-[22rem]/openings:px-2"
          size="xs"
          pending={!!progress}
          disabled={busy || checking || !selected}
          onClick={save}
        >
          {progress
            ? "Saving…"
            : selected
              ? `${retry ? "Retry" : "Save"} ${selected}`
              : "Save"}
        </Button>
      </HintTip>
      {selected > 0 && onAsk && (
        <Button
          aria-label="Ask about selected"
          title="Ask about selected"
          className="px-1.5 @min-[22rem]/openings:px-2"
          size="xs"
          variant="outline"
          disabled={busy || checking}
          onClick={() => onAsk(boards)}
        >
          Ask
        </Button>
      )}
    </div>
  );
}

export function CheckedOpeningFooter({
  model,
  busy,
}: {
  model: ReturnType<typeof useCheckedOpenings>;
  busy: boolean;
}) {
  const {
    page: {
      list,
      start,
      end,
      grouped,
      matches,
      current,
      pager,
      setPage,
      hasMore,
    },
    inventory: { notes, siteStatus },
    saving: { progressMessage: progress },
  } = model;
  return (
    <footer className="col-span-full flex min-w-0 items-start justify-between gap-2 text-xs text-foreground-muted tabular-nums">
      <div className="grid min-w-0 gap-1">
        {list.length > 0 && (
          <span role="status">
            <span className="whitespace-nowrap">
              {start + 1}–{end} of {list.length.toLocaleString()}
            </span>
            {grouped
              ? ` ${list.length === 1 ? "title" : "titles"} · ${matches.toLocaleString()} postings`
              : ""}
          </span>
        )}
        {progress && <span role="status">{progress}</span>}
        {notes.length ? (
          <details className="min-w-0">
            <summary className="min-h-6 cursor-pointer py-1">
              {siteStatus} · Site details
            </summary>
            <ul className="mt-1 grid gap-1 wrap-anywhere">
              {notes.map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          </details>
        ) : (
          <span>{siteStatus}</span>
        )}
      </div>
      {hasMore && (
        // Never split: Previous and Next stay put from page to page.
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            className={OPENINGS_PAGER_BUTTON_CLASS}
            disabled={busy || !current}
            onClick={(event) => {
              pager.hold(event.currentTarget);
              setPage(current - 1);
            }}
          >
            Previous<span className="sr-only"> openings</span>
          </Button>
          <Button
            size="xs"
            variant="outline"
            className={OPENINGS_PAGER_BUTTON_CLASS}
            disabled={busy || end === list.length}
            onClick={(event) => {
              pager.hold(event.currentTarget);
              setPage(current + 1);
            }}
          >
            Next<span className="sr-only"> openings</span>
          </Button>
        </div>
      )}
    </footer>
  );
}
