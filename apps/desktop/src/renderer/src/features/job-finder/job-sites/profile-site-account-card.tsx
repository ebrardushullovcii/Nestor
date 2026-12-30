import { formatDateTime } from "@renderer/lib/format-date";

import { StatusBadge } from "../shared/status-badge";

/** What searches last recorded about signing in to the site. */

import type { SiteAccountInput } from "./site-account-status";
import { SiteProfileFacts, SiteProfileGaps } from "./site-account-report";
import { SiteAccountActions, SiteAccountReview } from "./site-account-actions";
import { presentSiteAccount } from "./present-site-account";
import { useSiteAccount } from "./use-site-account";

export { siteSetupNeedsAttention } from "./site-account-status";

export function ProfileSiteAccountCard(props: SiteAccountInput) {
  const { site } = props;
  const account = useSiteAccount(props);
  const display = presentSiteAccount(props, account);
  const { state, report, reviewed, reviewedAt } = account;
  const { status, signedOutAt, remindsInNeedsYou } = display;
  const emailAtReport =
    report && state?.intendedEmail !== undefined
      ? state.intendedEmail
      : (props.accountEmail ?? null);
  const headingId = `site-${site.id}-account-heading`;
  return (
    <section
      aria-labelledby={headingId}
      className="grid min-w-0 scroll-mt-3 scroll-mb-6 gap-2.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) p-3 focus-ring"
      data-testid="site-account-card"
      // A Needs you step opens the site with this card in view and focused.
      id={`site-${site.id}-account`}
      tabIndex={-1}
      data-status={state?.status ?? "none"}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3
          className="text-(length:--text-small) font-semibold text-foreground"
          id={headingId}
        >
          Account and profile on this site
        </h3>
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </div>
      {report && (report.personStep || report.remaining.length > 0) ? (
        <SiteProfileGaps report={report} reviewed={reviewed} />
      ) : null}

      <SiteAccountReview
        account={account}
        remindsInNeedsYou={remindsInNeedsYou}
      />
      {!state ? (
        <p className="break-words text-(length:--text-small) leading-5 text-foreground-soft">
          Nestor can create an account or sign in with your saved logins
          {props.accountEmail ? (
            <>
              {" "}
              and <strong>{props.accountEmail}</strong>
            </>
          ) : null}
          , fill your profile for Easy Apply and upload your original resume. Or
          sign in yourself first. Setup never applies to a job.
        </p>
      ) : null}

      <SiteAccountActions account={account} display={display} />
      <SiteAccountProgress account={account} display={display} />
      {state && (report || props.accountEmail) ? (
        <SiteProfileFacts
          accountEmail={emailAtReport}
          currentEmail={props.accountEmail ?? null}
          creationReportedAt={state.creationReportedAt ?? null}
          fileName={state.originalFileName}
          report={report}
          reportedAt={state.reportedAt}
          reportedDuring={state.reportedDuring ?? "setup"}
          reviewedAt={reviewedAt}
          reviewed={reviewed}
          signedOutAt={signedOutAt}
        />
      ) : null}
    </section>
  );
}

function SiteAccountProgress({
  account,
  display,
}: {
  account: ReturnType<typeof useSiteAccount>;
  display: ReturnType<typeof presentSiteAccount>;
}) {
  const {
    running,
    state,
    actions: { error },
  } = account;
  const { aiConnectedSince, aiFailure, signedOutAt } = display;
  return (
    <>
      <p
        aria-atomic="true"
        aria-live="polite"
        className="text-xs text-foreground-muted empty:hidden"
        role="status"
      >
        {running && state
          ? `Working in the browser since ${formatDateTime(state.startedAt)}. Changes save on the site as it goes.`
          : aiConnectedSince
            ? "Your AI account is connected now, so Nestor can try setup again. You can also sign in yourself."
            : aiFailure === "ai_not_connected"
              ? "Setting up with AI needs a connected AI account. Connect one in Settings, then come back here to set up this site. You can also sign in yourself."
              : aiFailure === "ai_access"
                ? "Your AI account refused the last request. Restore its access in Settings, then try again. You can also sign in yourself."
                : state?.status === "stopped"
                  ? "Setup stopped. The site keeps any changes it already saved."
                  : signedOutAt
                    ? `A search on ${formatDateTime(signedOutAt)} found this site signed out. Nestor can sign in again with your saved login, or you can sign in yourself.`
                    : null}
      </p>
      {state?.status === "failed" && state.error && !aiFailure ? (
        <p role="alert" className="text-(length:--text-small) text-destructive">
          {state.error}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="text-(length:--text-small) text-(--warning-text)"
        >
          {error}
        </p>
      ) : null}
    </>
  );
}
