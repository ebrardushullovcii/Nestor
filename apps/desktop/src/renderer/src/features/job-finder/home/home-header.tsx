import { TRACKER_QUIET_DAYS, type HomeSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Loader2, MailCheck } from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router-dom";
import { plural } from "../lists";
import type { useReplyCheck } from "../replies/use-reply-check";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/job-finder-route-hrefs";
import { PageHeader } from "../shared/page-header";

import { describeApply } from "./home-apply-status";
import { applicationsViewHref } from "./home-destinations";

export function homeHeaderStatus(
  summary: HomeSummary,
  hasApplications: boolean,
  needsYouBadge: number,
) {
  // Nothing in flight: no application Apply is working on, and none waiting
  // on an answer, an approval or a Send.
  const { lanes } = summary.applications;
  const showHighlights =
    hasApplications &&
    lanes.working +
      lanes.needs_you +
      lanes.parked +
      lanes.awaiting_approval +
      lanes.ready ===
      0;
  const highlights: { id: string; text: string; to: string }[] = [];
  if (showHighlights) {
    if (summary.followUpsDue)
      highlights.push({
        id: "follow-ups",
        text: `${plural(summary.followUpsDue, "follow-up")} due`,
        to: JOB_FINDER_ROUTE_PATHS.schedule,
      });
    if (summary.quietApplied)
      highlights.push({
        id: "quiet",
        text: `${plural(summary.quietApplied, "application")} with no news for ${TRACKER_QUIET_DAYS}+ days`,
        to: applicationsViewHref({
          quietForDays: TRACKER_QUIET_DAYS,
          sort: "applied",
        }),
      });
    if (summary.interviewsThisWeek)
      highlights.push({
        id: "interviews",
        text: `${plural(summary.interviewsThisWeek, "interview")} in the next 7 days`,
        to: JOB_FINDER_ROUTE_PATHS.schedule,
      });
  }

  return {
    highlights,
    description: showHighlights
      ? highlights.map(({ text }) => text).join(" · ") || "No follow-ups due"
      : describeApply(summary, needsYouBadge),
  };
}

export function HomeHeader({
  setupDone,
  hasSentApplications,
  replyCheck,
  status,
  navigate,
}: {
  setupDone: boolean;
  hasSentApplications: boolean;
  replyCheck: ReturnType<typeof useReplyCheck>;
  status: ReturnType<typeof homeHeaderStatus>;
  navigate: (to: string) => void;
}) {
  const { highlights, description } = status;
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
                  variant="outline"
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
              variant="outline"
            >
              Find jobs
            </Button>
          </>
        ) : null
      }
      description={description}
      descriptionNode={
        highlights.length ? (
          <span className="inline-flex flex-wrap items-baseline gap-x-2 tabular-nums">
            {highlights.map(({ id, text, to }, index) => (
              <Fragment key={id}>
                {index > 0 ? <span aria-hidden="true">·</span> : null}
                <Link
                  className="inline-flex min-h-6 items-center rounded-(--radius-small) underline decoration-current/35 underline-offset-2 transition-colors hover:text-foreground hover:decoration-current focus-ring"
                  to={to}
                >
                  {text}
                </Link>
              </Fragment>
            ))}
          </span>
        ) : undefined
      }
      title="Home"
    />
  );
}
