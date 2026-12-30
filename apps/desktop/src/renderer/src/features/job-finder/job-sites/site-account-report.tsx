import type { JobSiteProfileReport } from "@nestor/contracts";

import { formatDateTime } from "@renderer/lib/format-date";

/** What searches last recorded about signing in to the site. */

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
export function SiteProfileGaps({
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
          <span className={`${label} mr-2`}>Your step</span> {report.personStep}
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

function SavedFields({ fields }: { fields: readonly string[] }) {
  return (
    <ul
      aria-label="Fields reported as saved"
      className="mt-1 list-disc pl-5 text-foreground"
    >
      {fields.map((field, index) => (
        <li className="break-words" key={`${index}:${field}`}>
          {field}
        </li>
      ))}
    </ul>
  );
}

/**
 * What the site is like now (only a later search can add to that: signed
 * out), then the last report as history under its own dated heading.
 */
export function SiteProfileFacts(props: {
  accountEmail: string | null;
  currentEmail: string | null;
  creationReportedAt: string | null;
  report: JobSiteProfileReport | null;
  reportedAt: string | null;
  reportedDuring: "setup" | "application";
  reviewed: boolean;
  reviewedAt: string | null;
  signedOutAt: string | null;
  fileName: string | null;
}) {
  const { report } = props;
  // A creation reported by an earlier run; this report's own time is in
  // the heading.
  const earlierCreation =
    props.creationReportedAt && props.creationReportedAt !== props.reportedAt
      ? props.creationReportedAt
      : null;
  const reportName =
    props.reportedDuring === "application"
      ? "Last report during Apply"
      : "Last setup report";
  const rowLabel = "text-foreground-muted";
  const rowValue = "min-w-0 break-words text-foreground";
  // One label column width for the current and report lists, so their
  // values line up.
  const list =
    "grid min-w-0 grid-cols-[minmax(6.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1 text-(length:--text-small)";
  return (
    <div
      className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) pt-2.5"
      data-testid="site-account-report"
    >
      {props.signedOutAt ? (
        <dl className={list} data-testid="site-account-now">
          <dt className={rowLabel}>Account</dt>
          <dd className={rowValue}>
            Signed out
            <span className="block text-xs text-foreground-muted">
              Found by a search {formatDateTime(props.signedOutAt)}
            </span>
          </dd>
        </dl>
      ) : null}
      {report ? (
        <h4
          className="flex min-w-0 flex-wrap gap-x-1 text-xs font-medium text-foreground-muted"
          data-testid="site-account-report-heading"
        >
          <span>
            {reportName}
            {props.reportedAt ? ` · ${formatDateTime(props.reportedAt)}` : ""}
          </span>{" "}
          {props.reviewed ? (
            <span>
              {props.reviewedAt
                ? `· Reviewed ${formatDateTime(props.reviewedAt)}`
                : "· Reviewed"}
            </span>
          ) : null}
        </h4>
      ) : null}
      <dl className={list}>
        {props.accountEmail ? (
          <>
            <dt className={rowLabel}>Intended email</dt>
            <dd className={rowValue}>{props.accountEmail}</dd>
          </>
        ) : null}
        {props.currentEmail && props.accountEmail !== props.currentEmail ? (
          <>
            <dt className={rowLabel}>Selected now</dt>
            <dd className={rowValue}>{props.currentEmail}</dd>
          </>
        ) : null}
        {report ? (
          <>
            {/* Signed out above is the account's state now. */}
            {props.signedOutAt ? null : (
              <>
                <dt className={rowLabel}>Account</dt>
                <dd className={rowValue}>
                  {ACCOUNT_LABEL[report.account]}
                  {earlierCreation &&
                  (report.account === "created" ||
                    report.account === "signed_in") ? (
                    <span className="block text-xs text-foreground-muted">
                      Account creation reported{" "}
                      {formatDateTime(earlierCreation)}
                    </span>
                  ) : null}
                </dd>
              </>
            )}
            <dt className={rowLabel}>Profile</dt>
            <dd className={rowValue}>{PROFILE_LABEL[report.profile]}</dd>
            <dt className={rowLabel}>Resume</dt>
            <dd className={rowValue}>
              {describeResume(report, props.fileName)}
            </dd>
          </>
        ) : null}
      </dl>
      {report ? (
        <SiteReportSummary report={report} reviewed={props.reviewed} />
      ) : null}
    </div>
  );
}

function SiteReportSummary({
  report,
  reviewed,
}: {
  report: JobSiteProfileReport;
  reviewed: boolean;
}) {
  return (
    <>
      {/* A reviewed report is history: its summary, written for the review,
          stays one click away instead of reading as a current request. */}
      {reviewed ? (
        <details
          className="min-w-0 text-(length:--text-small)"
          data-testid="site-account-report-summary"
        >
          <summary className="cursor-pointer rounded-(--radius-small) text-foreground-soft focus-ring">
            Report summary
          </summary>
          <p className="mt-1 min-w-0 break-words leading-5 text-foreground-soft">
            {report.summary}
          </p>
          {report.updatedFields.length > 0 ? (
            <>
              <p className="mt-1.5 text-foreground-soft">
                Fields reported as saved
              </p>
              <SavedFields fields={report.updatedFields} />
            </>
          ) : null}
        </details>
      ) : null}
      {!reviewed ? (
        <p className="min-w-0 break-words text-(length:--text-small) leading-5 text-foreground-soft">
          {report.summary}
        </p>
      ) : null}
      {!reviewed && report.updatedFields.length > 0 ? (
        <details className="min-w-0 text-(length:--text-small)">
          <summary className="cursor-pointer rounded-(--radius-small) text-foreground-soft focus-ring">
            Fields reported as saved
          </summary>
          <SavedFields fields={report.updatedFields} />
        </details>
      ) : null}
    </>
  );
}
