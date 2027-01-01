import type { JobSite, JobSiteProfileState } from "@nestor/contracts";

import type { BadgeTone } from "../../shared/job-finder-types";

/** What searches last recorded about signing in to the site. */

type SiteAccountFacts = Partial<Pick<JobSite, "health" | "lastSearchedAt">>;

export function reviewedReport(state: JobSiteProfileState): boolean {
  return (
    !!state.reportedAt &&
    !!state.reviewedAt &&
    state.reviewedAt >= state.reportedAt
  );
}

/** When a search after the last report found the site asking for sign-in
 * again, the saved session has lapsed even though the account exists. */
export function siteSignedOutAt(
  state: JobSiteProfileState | null | undefined,
  site: SiteAccountFacts | null | undefined,
): string | null {
  const account = state?.report?.account;
  if (
    !state?.reportedAt ||
    (account !== "created" && account !== "signed_in") ||
    site?.health !== "needs_sign_in" ||
    !site.lastSearchedAt
  )
    return null;
  const searched = Date.parse(site.lastSearchedAt);
  return searched > Date.parse(state.reportedAt) ? site.lastSearchedAt : null;
}

/**
 * The person's candidate profile on the job site itself, which Easy Apply
 * flows reuse. Separate from Nestor's local Profile.
 */
export function describeSiteProfile(
  state: JobSiteProfileState | null | undefined,
  site?: SiteAccountFacts | null,
): { label: string; tone: BadgeTone } {
  if (!state) return { label: "Not set up", tone: "muted" };
  if (state.status === "running")
    return { label: "Setting up…", tone: "active" };
  const report = state.report;
  if (state.status === "failed")
    return state.failure === "ai_not_connected"
      ? { label: "AI not connected", tone: "warning" }
      : state.failure === "ai_access"
        ? { label: "AI access needed", tone: "warning" }
        : { label: "Setup failed", tone: "critical" };
  // An interrupted update keeps the last report, which still describes the site.
  if (state.status === "stopped" && !report)
    return { label: "Stopped", tone: "neutral" };
  if (!report) return { label: "Not confirmed", tone: "neutral" };
  if (report.account === "sign_in_needed")
    return { label: "Sign-in needed", tone: "warning" };
  if (siteSignedOutAt(state, site))
    return { label: "Signed out", tone: "warning" };
  const reviewed = reviewedReport(state);
  if (report.personStep && !reviewed)
    return { label: "Your step needed", tone: "warning" };
  if (report.profile === "partial")
    return { label: "Profile incomplete", tone: "warning" };
  if (report.remaining.length > 0)
    return { label: "To review", tone: "neutral" };
  if (report.profile === "saved" || report.profile === "unchanged")
    return reviewed
      ? { label: "Profile ready", tone: "positive" }
      : { label: "Ready to review", tone: "positive" };
  if (report.profile === "unavailable")
    return { label: "No site profile", tone: "neutral" };
  return { label: "Not confirmed", tone: "neutral" };
}

/** A site whose account or profile setup is waiting on something: the same
 * states the list shows with a warning, so counts agree with the rows. */
export function siteSetupNeedsAttention(
  state: JobSiteProfileState | null | undefined,
  site?: SiteAccountFacts | null,
): boolean {
  const { tone } = describeSiteProfile(state, site);
  return tone === "warning" || tone === "critical";
}

export interface SiteAccountInput {
  accountEmail?: string | null;
  site: Pick<JobSite, "id" | "label" | "url" | "siteProfile"> &
    SiteAccountFacts;
}
