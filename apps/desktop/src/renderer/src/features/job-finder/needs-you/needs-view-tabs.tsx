import { Button } from "@renderer/components/ui/button";
import { useNavigate } from "react-router-dom";
import { CountFigure, countText } from "../lists";
import { PageTabs } from "../shared/layout/page-tabs";
import { useNeedsYouCounts } from "../shared/notices/use-needs-you-count";

const VIEW_HINTS = {
  workbench:
    "Counts cards. Answer a shared question once for several applications.",
  application:
    "Counts each application waiting for you once, even if it has several questions.",
  list: "Lists individual prompts, forms ready to send and unconfirmed sends, including parked items.",
};

const PROFILE_ANSWERS_ROUTE = "/job-finder/profile?section=answers";

/**
 * Saved answers live in Profile › Answers; Needs you keeps a link. Every
 * Needs you view shows the same store-wide count on it, so the figure never
 * vanishes or jumps when the person switches views.
 */
export function SavedAnswersLink() {
  const navigate = useNavigate();
  const counts = useNeedsYouCounts();
  return (
    <Button
      onClick={() =>
        // Answers need no finished setup: open the tab, not the setup steps.
        void navigate(PROFILE_ANSWERS_ROUTE, {
          state: { forceFullProfile: true },
        })
      }
      size="sm"
      variant="soft"
    >
      Saved answers
      <CountFigure
        count={counts ? counts.saved + (counts.employerAnswers ?? 0) : 0}
        known={counts !== null}
        slot="needs-you:saved-link"
      />
    </Button>
  );
}

type NeedsYouView = "workbench" | "application" | "list" | "saved";

/** A tab's count, or null while it is still being read. */
type NeedsYouTabCounts = Record<
  "workbench" | "application" | "list",
  number | null
> & {
  /**
   * Saved answers live in Profile › Answers; an Assistant link to the full
   * manager still opens it here, and only then it has a tab.
   */
  saved?: number | null;
};

/** The same tabs, counts and hints beside the title of every Needs you view. */
export function NeedsYouTabs(props: {
  view: NeedsYouView;
  counts: NeedsYouTabCounts;
  onView: (view: NeedsYouView) => void;
}) {
  const { counts } = props;
  const tab = (value: NeedsYouView, label: string, count: number | null) => ({
    value,
    label,
    count: (
      <CountFigure
        count={count ?? 0}
        known={count !== null}
        slot={`needs-you:${value === "list" ? "tasks" : value}`}
      />
    ),
    ariaLabel: `${label} ${countText(count ?? 0, count !== null)}`,
    ...(value === "saved" ? {} : { title: VIEW_HINTS[value] }),
  });
  return (
    <PageTabs<NeedsYouView>
      label="Needs you view"
      onChange={props.onView}
      tabs={[
        tab("workbench", "Workbench", counts.workbench),
        tab("application", "By application", counts.application),
        tab("list", "All items", counts.list),
        ...(counts.saved === undefined
          ? []
          : [tab("saved", "Saved answers", counts.saved)]),
      ]}
      value={props.view}
    />
  );
}
