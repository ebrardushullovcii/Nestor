import type { LiveSession } from "@nestor/contracts";
import type { Draft } from "../setup/call-details";
import type { LiveTab } from "../sidebar/workspace-navigation";

/** The one call or round the page shows. On the other pages there is none. */
export function onScreen(
  tab: LiveTab,
  {
    active,
    round,
    reviewed,
  }: { active: boolean; round: string; reviewed: LiveSession | undefined },
) {
  const running = tab === "call" && active;
  const setup = tab === "prep" || (tab === "call" && !active);
  return {
    showingLive: running,
    showingSchedule: tab === "schedule",
    selectedKey: setup ? round : undefined,
    reviewId: tab === "review" ? reviewed?.id : undefined,
  };
}

/** The job whose rounds are open in the sidebar. */
export function selectedJob(
  session: LiveSession | null,
  reviewed: LiveSession | undefined,
  draft: Draft,
) {
  const current = session ?? reviewed;
  return current ? current.job?.id : draft.job?.id;
}
