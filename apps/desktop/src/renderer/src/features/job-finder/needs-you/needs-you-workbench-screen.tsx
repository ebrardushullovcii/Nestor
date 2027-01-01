import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { useAiAccountNeeds } from "../shared/notices/use-ai-account-needs";
import { useSiteProfileSteps } from "../shared/notices/use-needs-you-count";
import { NeedsWorkbenchBody } from "./workbench/needs-workbench-body";
import { NeedsWorkbenchHeader } from "./workbench/needs-workbench-header";
import { workbenchCounts } from "./workbench/workbench-counts";

/**
 * The Workbench in the units it shows: its cards (an answer card covers
 * every item and application it links) and the distinct applications they
 * hold up. Parked items are neither.
 */

import type { NeedsWorkbenchProps } from "./needs-view-props";
export function NeedsYouWorkbenchScreen(props: NeedsWorkbenchProps) {
  const { triage, setTriage, error, refresh } = props.workbench;
  const accountNeeds = useAiAccountNeeds();
  // Job site setup steps count once each and hold up no application.
  const siteSteps = useSiteProfileSteps();
  const standalone = accountNeeds.length + siteSteps.length;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedGroup = searchParams.get("group");
  const known = triage && props.applicationCount !== null;
  useEffect(() => {
    if (!requestedGroup || !known || props.byApplication) return;
    const target = document.querySelector<HTMLElement>(
      `[data-needs-group="${CSS.escape(requestedGroup)}"]`,
    );
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("group");
        return next;
      },
      { replace: true },
    );
  }, [known, props.byApplication, requestedGroup, setSearchParams]);
  // All items lists every raw item, parked ones included.
  const {
    total,
    work,
    actionable,
    byApplicationKnown,
    byApplicationCount,
    applicationBreakdown,
  } = workbenchCounts({ known, triage, standalone, props });
  return (
    <LockedScreenLayout
      topContent={
        <NeedsWorkbenchHeader
          triage={triage}
          work={work}
          actionable={actionable}
          applicationBreakdown={applicationBreakdown}
          props={props}
          known={known}
          byApplicationCount={byApplicationCount}
          byApplicationKnown={byApplicationKnown}
          total={total}
        />
      }
    >
      {/* Left-aligned with the page title and as wide as the pane allows
          (capped for very wide windows), so notes read in long lines
          instead of a narrow centred column. */}
      <NeedsWorkbenchBody
        triage={triage}
        props={props}
        error={error}
        refresh={refresh}
        work={work}
        standalone={standalone}
        accountNeeds={accountNeeds}
        navigate={navigate}
        siteSteps={siteSteps}
        setTriage={setTriage}
      />
    </LockedScreenLayout>
  );
}
