import type { HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Loader2, MailCheck, Search } from "lucide-react";
import type { useReplyCheck } from "../replies/use-reply-check";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";
import { PageHeader } from "../shared/layout/page-header";

import { applyWorkCounts } from "@nestor/contracts";
import { plural } from "../lists/index";

export function HomeHeader({
  setupDone,
  hasSentApplications,
  replyCheck,
  summary,
  navigate,
}: {
  setupDone: boolean;
  hasSentApplications: boolean;
  replyCheck: ReturnType<typeof useReplyCheck>;
  summary: HomeSummary;
  navigate: (to: string) => void;
}) {
  const working = describeApply(summary);
  return (
    <PageHeader
      actions={
        setupDone ? (
          <>
            {hasSentApplications ? (
              <HintTip content="Check mailbox for employer replies">
                <Button
                  aria-busy={replyCheck.isRunning || undefined}
                  data-check-replies
                  disabled={replyCheck.isRunning}
                  onClick={() => void replyCheck.checkReplies()}
                  size="toolbar"
                  variant="soft"
                >
                  {replyCheck.isRunning ? (
                    <Loader2 aria-hidden className="animate-spin" />
                  ) : (
                    <MailCheck aria-hidden />
                  )}
                  {replyCheck.isRunning ? "Checking replies…" : "Check replies"}
                </Button>
              </HintTip>
            ) : null}
            <Button
              onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.discovery)}
              size="toolbar"
              variant="soft"
            >
              <Search aria-hidden />
              Find jobs
            </Button>
          </>
        ) : null
      }
      description={working ?? "Your next step, and how your search is going."}
      descriptionHidden={working === null}
      title="Home"
    />
  );
}

/**
 * What Apply is doing right now, by real state: "Apply is working on 1
 * application · 2 waiting for their resumes", or null while it does nothing.
 * What waits for the person is in "What to do next", never repeated here.
 * "Working on" counts only what is running or what Apply's worker can take:
 * an application waiting for its resume, AI access or a restart says so.
 */
function describeApply(summary: HomeSummary): string | null {
  const { lanes } = summary.applications;
  const { underWay, waitingForResume, waitingForAi, waitingForRestart } =
    applyWorkCounts(summary.applications);
  // A count that leads the line names what it counts.
  const count = (n: number, lead: boolean) =>
    lead ? plural(n, "application") : n.toLocaleString();
  const parts = [
    underWay > 0
      ? `Apply is working on ${plural(underWay, "application")}`
      : null,
    waitingForResume > 0
      ? `${count(waitingForResume, underWay === 0)} waiting for ${waitingForResume === 1 ? "its resume" : "their resumes"}`
      : null,
    waitingForAi > 0
      ? `${count(waitingForAi, underWay + waitingForResume === 0)} waiting for AI access`
      : null,
    waitingForRestart > 0
      ? `${count(waitingForRestart, lanes.working === waitingForRestart)} waiting for a restart`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}
