import { useState } from "react";
import type {
  JobSite,
  JobSiteProfileReport,
  JobSiteProfileState,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { formatDateTime } from "@renderer/features/job-finder/lib/format-date";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";
import { openUrlInJobFinderBrowser } from "../open-outside-links";
import { StatusBadge } from "../status-badge";
import { refreshNeedsYouCounts } from "@renderer/features/needs-you/use-needs-you-count";

/** What searches last recorded about signing in to the site. */
export type SiteAccountFacts = Partial<Pick<JobSite, "health" | "lastSearchedAt">>;

function reviewedReport(state: JobSiteProfileState): boolean {
  return (
    !!state.reportedAt && !!state.reviewedAt && state.reviewedAt >= state.reportedAt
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
    return { label: "Setup failed", tone: "critical" };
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

const ACCOUNT_LABEL: Record<JobSiteProfileReport["account"], string> = {
  created: "Account created",
  signed_in: "Signed in",
  sign_in_needed: "Sign-in needed",
  not_required: "No account needed",
  unknown: "Account not confirmed",
};

const PROFILE_LABEL: Record<JobSiteProfileReport["profile"], string> = {
  saved: "Saved",
  unchanged: "Already up to date",
  partial: "Incomplete",
  unavailable: "This site has no candidate profile",
  unknown: "Not confirmed",
};

function describeResume(
  report: JobSiteProfileReport,
  fileName: string | null,
): string {
  const file = fileName ? ` (${fileName})` : "";
  switch (report.resume) {
    case "uploaded":
      return fileName ? `Original uploaded${file}` : "Uploaded";
    case "already_present":
      return "Already on the site";
    case "not_uploaded":
      return "Not uploaded";
    case "unknown":
      return "Not confirmed";
  }
}

/** A newer locally returned state wins until the site broadcast catches up. */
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

export function ProfileSiteAccountCard(props: {
  accountEmail?: string | null;
  site: Pick<JobSite, "id" | "label" | "url" | "siteProfile"> &
    SiteAccountFacts;
}) {
  const { site } = props;
  const [local, setLocal] = useState<JobSiteProfileState | null>(null);
  const [pending, setPending] = useState<
    "setup" | "stop" | "open" | "review" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewedLocally, setReviewedLocally] = useState<string | null>(null);
  const state = latestState(site.siteProfile, local);
  const report = state?.report ?? null;
  const emailAtReport = report && state?.intendedEmail !== undefined
    ? state.intendedEmail
    : props.accountEmail ?? null;
  const running = state?.status === "running";
  const reviewed =
    !!state?.reportedAt &&
    ((!!state.reviewedAt && state.reviewedAt >= state.reportedAt) ||
      reviewedLocally === state.reportedAt);
  const status = describeSiteProfile(
    state && reviewed && !reviewedReport(state)
      ? { ...state, reviewedAt: state.reportedAt }
      : state,
    site,
  );
  const signedOutAt = running ? null : siteSignedOutAt(state, site);
  const headingId = `site-${site.id}-account-heading`;
  // Mirrors what Needs you lists: an unreviewed finished setup report that
  // left the person a step (a sign-in counts). Reports from Apply do not.
  const remindsInNeedsYou =
    !reviewed &&
    state?.status === "finished" &&
    state.reportedDuring !== "application" &&
    !!report &&
    (!!report.personStep || report.account === "sign_in_needed");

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
        setReviewedLocally(reportedAt);
        // Its Needs you reminder clears now, not on the next site change.
        void refreshNeedsYouCounts();
      }
      else setError("A newer report arrived. Review it before marking it.");
    } catch (reason) {
      setError(messageOf(reason, "Could not mark this report reviewed."));
    } finally {
      setPending(null);
    }
  };

  const setupLabel = running
    ? "Setting up…"
    : !state
      ? "Set up with AI"
      : state.status === "failed" || state.status === "stopped"
        ? "Try again"
        : report?.account === "sign_in_needed" || remindsInNeedsYou
          ? "Continue with AI"
          : signedOutAt
            ? "Sign in again with AI"
            : "Update with AI";
  const openLabel = running
    ? "Watch in browser"
    : !report || report.account === "sign_in_needed" || signedOutAt
      ? "Sign in yourself"
      : remindsInNeedsYou
        ? "Open site for your step"
        : report.profileUrl
        ? "Open site profile"
        : "Open job site";

  const reportedAt = state?.reportedAt ?? null;
  const reviewedAt = reviewed
    ? (state?.reviewedAt ?? reviewedLocally ?? null)
    : null;

  return (
    <section
      aria-labelledby={headingId}
      className="grid min-w-0 scroll-mt-3 gap-2.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) p-3 focus-ring"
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
      {report && reportedAt ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 text-xs text-foreground-muted">
            {reviewed
              ? `Reviewed${reviewedAt ? ` ${formatDateTime(reviewedAt)}` : ""}`
              : `Reported${state?.reportedDuring === "application" ? " during Apply" : ""} ${formatDateTime(reportedAt)}`}
          </span>
          {!reviewed ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              pending={pending === "review"}
              onClick={() => {
                void markReviewed(reportedAt);
              }}
            >
              Mark reviewed
            </Button>
          ) : null}
          {remindsInNeedsYou ? (
            <p
              className="basis-full text-xs text-foreground-muted"
              data-testid="site-account-reminder"
            >
              Mark reviewed clears this reminder from Needs you.
            </p>
          ) : null}
        </div>
      ) : null}
      {!state ? (
        <p className="break-words text-(length:--text-small) leading-5 text-foreground-soft">
          Nestor can create an account or sign in with your saved logins
          {props.accountEmail ? (
            <>
              {" "}
              and <strong>{props.accountEmail}</strong>
            </>
          ) : null}
          , then fill your profile for Easy Apply and upload your original
          resume. You can also sign in yourself first and let Nestor finish the
          profile. Setup never applies to a job.
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          type="button"
          size="compact"
          variant={running ? "outline" : "primary"}
          disabled={running}
          pending={pending === "setup"}
          onClick={() => {
            void setup();
          }}
        >
          {setupLabel}
        </Button>
        {running ? (
          <Button
            type="button"
            size="compact"
            variant="outline"
            pending={pending === "stop"}
            onClick={() => {
              void stop();
            }}
          >
            Stop
          </Button>
        ) : null}
        <Button
          type="button"
          size="compact"
          variant="outline"
          pending={pending === "open"}
          onClick={() => {
            void open();
          }}
        >
          {openLabel}
        </Button>
      </div>
      <p
        aria-atomic="true"
        aria-live="polite"
        className="text-xs text-foreground-muted empty:hidden"
        role="status"
      >
        {running && state
          ? `Working in the browser since ${formatDateTime(state.startedAt)}. Changes save on the site as it goes.`
          : state?.status === "stopped"
            ? "Setup stopped. The site keeps any changes it already saved."
            : signedOutAt
              ? `A search on ${formatDateTime(signedOutAt)} found this site signed out. Nestor can sign in again with your saved login, or you can sign in yourself.`
              : null}
      </p>
      {state?.status === "failed" && state.error ? (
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
      {state && (report || props.accountEmail) ? (
        <SiteProfileFacts
          accountEmail={emailAtReport}
          currentEmail={props.accountEmail ?? null}
          creationReportedAt={state.creationReportedAt ?? null}
          fileName={state.originalFileName}
          report={report}
          reportedAt={state.reportedAt}
        />
      ) : null}
    </section>
  );
}

/** Keep the next action beside the outstanding fields, above the review. */
function SiteProfileGaps({
  report,
  reviewed,
}: {
  report: JobSiteProfileReport;
  reviewed: boolean;
}) {
  // A step left for the person or a sign-in is unfinished, not a suggestion.
  const missing =
    report.profile === "partial" ||
    (!reviewed && (!!report.personStep || report.account === "sign_in_needed"));
  const quiet = reviewed && report.personStep;
  const label = quiet
    ? "font-medium text-foreground-muted"
    : "font-medium text-(--warning-text)";
  return (
    <div
      className={`grid min-w-0 gap-1.5 rounded-(--radius-small) border px-2.5 py-2 text-(length:--text-small) leading-5 ${
        quiet
          ? "border-(--surface-panel-border)"
          : "border-(--warning-border) bg-(--warning-surface)"
      }`}
    >
      {report.personStep ? (
        <p
          className="min-w-0 break-words text-foreground"
          data-testid="site-account-person-step"
        >
          <span className={`${label} mr-2`}>Your step</span>{" "}
          {report.personStep}
        </p>
      ) : null}
      {report.remaining.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-x-2">
          <p className={label}>{missing ? "Still missing" : "To review"}</p>
          <ul
            aria-label={
              missing ? "Still missing on the site" : "To review on the site"
            }
            className="grid min-w-0 flex-[1_1_12rem] list-disc gap-0.5 pl-4 text-foreground marker:text-foreground-muted"
          >
            {report.remaining.map((field, index) => (
              <li key={`${index}:${field}`} className="min-w-0 break-words">
                {field}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function SiteProfileFacts(props: {
  accountEmail: string | null;
  currentEmail: string | null;
  creationReportedAt: string | null;
  report: JobSiteProfileReport | null;
  reportedAt: string | null;
  fileName: string | null;
}) {
  const { report } = props;
  // A creation reported by an earlier run; this report's own time is shown
  // with the review line.
  const earlierCreation =
    props.creationReportedAt && props.creationReportedAt !== props.reportedAt
      ? props.creationReportedAt
      : null;
  return (
    <div
      className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) pt-2.5"
      data-testid="site-account-report"
    >
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-(length:--text-small)">
        {props.accountEmail ? (
          <>
            <dt className="text-foreground-muted">Intended email</dt>
            <dd className="min-w-0 break-words text-foreground">
              {props.accountEmail}
            </dd>
          </>
        ) : null}
        {props.currentEmail && props.accountEmail !== props.currentEmail ? (
          <>
            <dt className="text-foreground-muted">Selected now</dt>
            <dd className="min-w-0 break-words text-foreground">
              {props.currentEmail}
            </dd>
          </>
        ) : null}
        {report ? (
          <>
            <dt className="text-foreground-muted">Account</dt>
            <dd className="min-w-0 break-words text-foreground">
              {ACCOUNT_LABEL[report.account]}
              {earlierCreation &&
              (report.account === "created" ||
                report.account === "signed_in") ? (
                <span className="block text-xs text-foreground-muted">
                  Account creation reported {formatDateTime(earlierCreation)}
                </span>
              ) : null}
            </dd>
            <dt className="text-foreground-muted">Profile</dt>
            <dd className="min-w-0 break-words text-foreground">
              {PROFILE_LABEL[report.profile]}
            </dd>
            <dt className="text-foreground-muted">Resume</dt>
            <dd className="min-w-0 break-words text-foreground">
              {describeResume(report, props.fileName)}
            </dd>
          </>
        ) : null}
      </dl>
      {report ? (
        <p className="min-w-0 break-words text-(length:--text-small) leading-5 text-foreground-soft">
          {report.summary}
        </p>
      ) : null}
      {report && report.updatedFields.length > 0 ? (
        <details className="min-w-0 text-(length:--text-small)">
          <summary className="cursor-pointer rounded-(--radius-small) text-foreground-soft focus-ring">
            Fields reported as saved
          </summary>
          <ul
            aria-label="Fields reported as saved"
            className="mt-1 list-disc pl-5 text-foreground"
          >
            {report.updatedFields.map((field, index) => (
              <li className="break-words" key={`${index}:${field}`}>
                {field}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
