import { useState } from "react";

import type { JobSiteProfileState } from "@nestor/contracts";

import { useAiConnectionState } from "../../shared/notices/ai-connection-status";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";

import { refreshNeedsYouCounts } from "../../shared/notices/use-needs-you-count";

/** What searches last recorded about signing in to the site. */

import type { SiteAccountInput } from "./site-account-status";
function latestState(
  fromSite: JobSiteProfileState | undefined,
  local: JobSiteProfileState | null,
): JobSiteProfileState | null {
  if (!local) return fromSite ?? null;
  if (!fromSite) return local;
  return local.startedAt > fromSite.startedAt ? local : fromSite;
}

function messageOf(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

export function useSiteAccount({ site }: SiteAccountInput) {
  const [local, setLocal] = useState<JobSiteProfileState | null>(null);
  const [pending, setPending] = useState<
    "setup" | "stop" | "open" | "review" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewedLocally, setReviewedLocally] = useState<{
    reportedAt: string;
    at: string;
  } | null>(null);
  const aiConnection = useAiConnectionState();
  const state = latestState(site.siteProfile, local);
  const report = state?.report ?? null;
  const running = state?.status === "running";
  const reviewed =
    !!state?.reportedAt &&
    ((!!state.reviewedAt && state.reviewedAt >= state.reportedAt) ||
      reviewedLocally?.reportedAt === state.reportedAt);
  const setup = async () => {
    setPending("setup");
    setError(null);
    try {
      setLocal(
        await window.nestor.jobs.run("setup_site_profile", { id: site.id }),
      );
    } catch (reason) {
      setError(messageOf(reason, "Could not start the site profile setup."));
    } finally {
      setPending(null);
    }
  };
  const stop = async () => {
    setPending("stop");
    setError(null);
    try {
      const stopped = await window.nestor.jobs.run("stop_site_profile", {
        id: site.id,
      });
      if (!stopped) setError("Nothing was running to stop.");
    } catch (reason) {
      setError(messageOf(reason, "Could not stop the site profile setup."));
    } finally {
      setPending(null);
    }
  };
  const open = async () => {
    setPending("open");
    setError(null);
    try {
      const opened = await window.nestor.jobs.run("open_site_profile", {
        id: site.id,
      });
      if (!opened && !running)
        openUrlInJobFinderBrowser(report?.profileUrl ?? site.url);
    } catch (reason) {
      setError(messageOf(reason, "Could not open the site."));
    } finally {
      setPending(null);
    }
  };
  const markReviewed = async (reportedAt: string) => {
    setPending("review");
    setError(null);
    try {
      const marked = await window.nestor.jobs.run("review_site_profile", {
        id: site.id,
        reportedAt,
      });
      if (marked) {
        setReviewedLocally({ reportedAt, at: new Date().toISOString() });
        // Its Needs you reminder clears now, not on the next site change.
        void refreshNeedsYouCounts();
      } else setError("A newer report arrived. Review it before marking it.");
    } catch (reason) {
      setError(messageOf(reason, "Could not mark this report reviewed."));
    } finally {
      setPending(null);
    }
  };

  const reportedAt = state?.reportedAt ?? null;
  const reviewedAt = !reviewed
    ? null
    : reviewedLocally && reviewedLocally.reportedAt === reportedAt
      ? reviewedLocally.at
      : (state?.reviewedAt ?? null);

  return {
    state,
    report,
    running,
    reviewed,
    reportedAt,
    reviewedAt,
    actions: { pending, error, setup, stop, open, markReviewed },
    aiConnected: aiConnection?.effective.hasApiKey === true,
  };
}
