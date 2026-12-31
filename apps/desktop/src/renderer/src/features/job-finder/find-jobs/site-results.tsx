import type { JobSearchSourceState } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Popover } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/cn";
import { ChevronDown, ListChecks } from "lucide-react";
import { AskAssistantButton } from "../shared/ask-assistant-button";
import {
  renderSiteResultOverview,
  renderSiteResultPagination,
} from "./site-result-overview";
import { renderSiteResultRows } from "./site-result-rows";
import type { SiteResultsProps } from "./use-site-results";
import {
  useSiteResultFilters,
  useSiteResultPages,
  useSiteResultsDismissal,
  useSiteResultsPopup,
} from "./use-site-results";

export { useKeepReading } from "./use-keep-reading";
export function SiteResults(props: SiteResultsProps) {
  const popup = useSiteResultsPopup();
  const filters = useSiteResultFilters({ props });
  useSiteResultsDismissal({ popup });
  const results = useSiteResultPages({ props, popup, filters });
  const { open, placement, setPlacement, trigger, surface } = popup;
  const { text, setText, state, setState } = filters;
  const { page, error, more } = results;
  return (
    <>
      <Button
        aria-expanded={open}
        aria-label="See what each site found"
        title="See what each site found"
        aria-haspopup="dialog"
        className={cn(
          "shrink-0 gap-1.5 px-0 @max-[36rem]/search-status:px-2",
          props.compact && "px-2",
        )}
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = trigger.current!.getBoundingClientRect();
          const width = Math.min(560, window.innerWidth - 16);
          setPlacement({
            top: rect.bottom + 6,
            left: Math.max(
              8,
              Math.min(rect.right - width, window.innerWidth - width - 8),
            ),
            width,
            maxHeight: Math.max(280, window.innerHeight - rect.bottom - 24),
          });
        }}
        ref={trigger}
        size="toolbar"
        type="button"
        variant="link"
      >
        {/* The status line beside it carries the one warning dot for failed
            sites (C3: one dot per bar, never a second on its button). */}
        <span className="@max-[36rem]/search-status:sr-only">
          See what each site found
        </span>
        <ListChecks
          aria-hidden="true"
          className="hidden @max-[36rem]/search-status:block"
        />
        <ChevronDown
          aria-hidden="true"
          className="@max-[36rem]/search-status:hidden"
        />
      </Button>
      <Popover
        className="grid content-start gap-3 p-3 text-sm text-foreground-soft"
        label="See what each site found"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surface}
      >
        <div
          className="grid min-w-0 gap-3"
          aria-label="Per-site search results"
        >
          <AskAssistantButton
            className="w-fit max-w-full"
            label="Explain my search results"
            mention={{
              kind: "run",
              id: props.searchId,
              label: "This job search",
            }}
            onOpen={() => setPlacement(null)}
            prompt="Explain what limited this search and how I can find more good matches. Check which sites were fully read, what was new or already saved, and where the strong matches and applications came from over the last 30 days. Distinguish unclear eligibility from an actual conflict. Recommend concrete next steps without changing anything."
          />
          <div className="flex gap-2">
            <Input
              aria-label="Find a searched site"
              className="min-w-0 flex-1"
              placeholder="Find a site"
              size="toolbar"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <select
              className="h-8 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
              aria-label="Site result filter"
              value={state ?? "all"}
              onChange={(event) =>
                setState(
                  event.target.value === "all"
                    ? null
                    : (event.target.value as JobSearchSourceState["state"]),
                )
              }
            >
              <option value="all">All sites</option>
              <option value="needs_you">Needs you</option>
              <option value="failed">Could not read</option>
              <option value="partial">More to read</option>
              <option value="stopped">Stopped</option>
              <option value="waiting">Waiting</option>
              <option value="done">Done</option>
              <option value="searching">Working</option>
            </select>
          </div>
          {renderSiteResultOverview({ filters, results })}
          {error || more.error ? (
            <p role="alert">{error ?? more.error}</p>
          ) : null}
          {renderSiteResultRows({ popup, results })}
          {!page.rows.length && !error ? (
            <p>No sites match this filter.</p>
          ) : null}
          {renderSiteResultPagination({ results })}
        </div>
      </Popover>
    </>
  );
}
