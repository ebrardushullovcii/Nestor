import type { useReadingLayout } from "./use-reading-layout";
import type { useDetailSheet } from "../lists";
import type { ShortlistStatus } from "@nestor/contracts";
import type { useShortlistTab } from "./use-shortlist-tab";
import type { ReactNode } from "react";
import { cn } from "@renderer/lib/cn";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { CountFigure, countText } from "../lists";
import { ShortlistStatusFilter } from "./shortlist-status-filter";
import { type Tab } from "./use-shortlist-tab";

interface ShortlistHeadingProps {
  reading: ReturnType<typeof useReadingLayout>;
  sheet: ReturnType<typeof useDetailSheet>;
  activeId: number | null;
  pageDescriptionId: string;
  pageDescription: string;
  setSheetOpen: (value: boolean) => void;
  setTab: (tab: Tab) => void;
  setShortlistStatus: (value: ShortlistStatus | undefined) => void;
  list: ReturnType<typeof useShortlistTab>["list"];
  toReview: number;
  withApply: number;
  approved: number;
  tab: Tab;
  shortlistStatus: ShortlistStatus | undefined;
  pageActions: ReactNode;
}

export function ShortlistHeading({
  reading,
  sheet,
  activeId,
  pageDescriptionId,
  pageDescription,
  setSheetOpen,
  setTab,
  setShortlistStatus,
  list,
  toReview,
  withApply,
  approved,
  tab,
  shortlistStatus,
  pageActions,
}: ShortlistHeadingProps) {
  return (
    <div
      className={cn(
        "grid gap-2",
        reading.sheet && sheet.open && activeId !== null && "hidden",
      )}
      data-page-chrome-folded={
        reading.sheet && sheet.open && activeId !== null ? "" : undefined
      }
    >
      {/* One bar: the title, the tabs, the status filter and the page's
              Apply, so the resume below keeps the height a second header
              row and its gap took. The page's sentence stays the heading's
              accessible description and its tooltip. */}
      <header
        className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
        data-page-header
        tabIndex={-1}
      >
        <h1
          aria-describedby={pageDescriptionId}
          className="shrink-0 font-display text-(length:--text-page-title-compact) font-semibold leading-none tracking-(--tracking-page-title-compact) text-(--headline-primary)"
          title={pageDescription}
        >
          Shortlisted
        </h1>
        <p className="sr-only" id={pageDescriptionId}>
          {pageDescription}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl<Tab>
            // Tabs as tall as the bar's 32px controls, so they no
            // longer set the header's height.
            className="h-8"
            label="Which shortlisted jobs"
            variant="tabs"
            onValueChange={(tab) => {
              setSheetOpen(false);
              setTab(tab);
              setShortlistStatus(undefined);
            }}
            options={[
              {
                value: "shortlisted",
                label: (
                  <span
                    className="flex items-center gap-1.5"
                    data-count={list.countsKnown ? toReview : undefined}
                    data-tab-count="to_review"
                  >
                    To review
                    <CountFigure
                      count={toReview}
                      known={list.countsKnown}
                      slot="shortlisted:to-review"
                    />
                    {list.countsKnown && withApply > 0 ? (
                      <span
                        className="text-xs font-normal text-foreground-muted"
                        data-shortlisted-with-apply
                      >
                        {`+${withApply.toLocaleString()} with Apply`}
                      </span>
                    ) : null}
                  </span>
                ),
                ariaLabel: `To review ${countText(toReview, list.countsKnown)}${
                  list.countsKnown && withApply > 0
                    ? `, plus ${withApply.toLocaleString()} Apply is handling`
                    : ""
                }`,
              },
              {
                value: "resume",
                label: (
                  <span
                    className="flex items-center gap-1.5"
                    data-count={list.countsKnown ? approved : undefined}
                    data-tab-count="approved"
                  >
                    Approved
                    <CountFigure
                      count={approved}
                      known={list.countsKnown}
                      slot="shortlisted:approved"
                    />
                  </span>
                ),
                ariaLabel: `Approved ${countText(approved, list.countsKnown)}`,
              },
            ]}
            value={tab}
          />
          <ShortlistStatusFilter
            counts={list.statusCounts}
            value={shortlistStatus}
            onChange={setShortlistStatus}
          />
        </div>
        {pageActions ? (
          <div
            className="ml-auto flex shrink-0 items-center gap-2"
            data-page-header-actions
          >
            {pageActions}
          </div>
        ) : null}
      </header>
    </div>
  );
}
