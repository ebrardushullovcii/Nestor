import type { useReadingLayout } from "./resume/use-reading-layout";
import type { useDetailSheet } from "../lists";
import type { useShortlistTab } from "./list/use-shortlist-tab";
import type { ReactNode } from "react";
import { cn } from "@renderer/lib/cn";
import { PageHeader } from "../shared/layout/page-header";
import { PageTabs } from "../shared/layout/page-tabs";
import { CountFigure, countText } from "../lists";
import { type Tab } from "./list/use-shortlist-tab";

interface ShortlistHeadingProps {
  reading: ReturnType<typeof useReadingLayout>;
  sheet: ReturnType<typeof useDetailSheet>;
  activeId: number | null;
  pageDescription: string;
  setSheetOpen: (value: boolean) => void;
  setTab: (tab: Tab) => void;
  setShortlistStatus: (value: undefined) => void;
  list: ReturnType<typeof useShortlistTab>["list"];
  toReview: number;
  withApply: number;
  approved: number;
  tab: Tab;
  pageActions: ReactNode;
}

export function ShortlistHeading({
  reading,
  sheet,
  activeId,
  pageDescription,
  setSheetOpen,
  setTab,
  setShortlistStatus,
  list,
  toReview,
  withApply,
  approved,
  tab,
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
      <PageHeader
        title="Shortlisted"
        description={pageDescription}
        actions={pageActions}
        tabs={
          <PageTabs<Tab>
            label="Which shortlisted jobs"
            onChange={(next) => {
              setSheetOpen(false);
              setTab(next);
              setShortlistStatus(undefined);
            }}
            tabs={[
              {
                value: "shortlisted",
                label: "To review",
                data: {
                  "data-count": list.countsKnown ? toReview : undefined,
                  "data-tab-count": "to_review",
                },
                count: (
                  <>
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
                  </>
                ),
                ariaLabel: `To review ${countText(toReview, list.countsKnown)}${
                  list.countsKnown && withApply > 0
                    ? `, plus ${withApply.toLocaleString()} Apply is handling`
                    : ""
                }`,
              },
              {
                value: "resume",
                label: "Approved",
                data: {
                  "data-count": list.countsKnown ? approved : undefined,
                  "data-tab-count": "approved",
                },
                count: (
                  <>
                    <CountFigure
                      count={approved}
                      known={list.countsKnown}
                      slot="shortlisted:approved"
                    />
                  </>
                ),
                ariaLabel: `Approved ${countText(approved, list.countsKnown)}`,
              },
            ]}
            value={tab}
          />
        }
      />
    </div>
  );
}
