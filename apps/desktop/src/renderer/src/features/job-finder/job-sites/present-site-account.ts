import {
  describeSiteProfile,
  siteSignedOutAt,
  reviewedReport,
  type SiteAccountInput,
} from "./site-account-status";
import type { useSiteAccount } from "./use-site-account";

export function presentSiteAccount(
  { site }: SiteAccountInput,
  account: ReturnType<typeof useSiteAccount>,
) {
  const { state, report, reviewed, running } = account;
  // A run that could not use AI is fixed in Settings, not by retrying here.
  const aiFailure = state?.status === "failed" ? (state.failure ?? null) : null;
  // An AI account connected since that run makes the retry worth offering.
  const aiConnectedSince =
    aiFailure === "ai_not_connected" && account.aiConnected;
  const status = aiConnectedSince
    ? { label: "Ready to try again", tone: "neutral" as const }
    : describeSiteProfile(
        state && reviewed && !reviewedReport(state)
          ? { ...state, reviewedAt: state.reportedAt }
          : state,
        site,
      );
  const signedOutAt = running ? null : siteSignedOutAt(state, site);
  // A sign-in or another step only the person can take opens the site first.
  const personStepFirst =
    !reviewed &&
    state?.status === "finished" &&
    !!report &&
    (!!report.personStep || report.account === "sign_in_needed");
  // Needs you excludes reports that came from Apply.
  const remindsInNeedsYou =
    personStepFirst && state.reportedDuring !== "application";
  const labels = siteAccountLabels(account, { signedOutAt, personStepFirst });
  const needsAiSettings = !!aiFailure && !aiConnectedSince;
  return {
    status,
    signedOutAt,
    remindsInNeedsYou,
    needsAiSettings,
    personStepFirst,
    ...labels,
    aiConnectedSince,
    aiFailure,
  };
}

function siteAccountLabels(
  { running, state, report }: ReturnType<typeof useSiteAccount>,
  {
    signedOutAt,
    personStepFirst,
  }: { signedOutAt: string | null; personStepFirst: boolean },
) {
  const setupLabel = running
    ? "Setting up…"
    : !state
      ? "Set up with AI"
      : state.status === "failed" || state.status === "stopped"
        ? "Try again"
        : report?.account === "sign_in_needed" || personStepFirst
          ? "Continue with AI"
          : signedOutAt
            ? "Sign in again with AI"
            : "Update with AI";
  const openLabel = running
    ? "Watch in browser"
    : !report || report.account === "sign_in_needed" || signedOutAt
      ? "Sign in yourself"
      : personStepFirst
        ? "Open site for your step"
        : report.profileUrl
          ? "Open site profile"
          : "Open job site";

  return { setupLabel, openLabel };
}
