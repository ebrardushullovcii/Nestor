import type { HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Loader2, MailCheck, Search } from "lucide-react";
import type { useReplyCheck } from "../replies/use-reply-check";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/navigation/job-finder-route-hrefs";
import { PageHeader } from "../shared/layout/page-header";

import { describeApply } from "./progress/home-apply-status";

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
