import { Check, KeyRound } from "lucide-react";
import {
  type DesktopBrowserImportCounts,
  type DesktopBrowserImportResult,
} from "@nestor/contracts";

import type { useBrowserCookieImport } from "./use-browser-cookie-import";

import type { ImportPanel } from "./use-browser-cookie-import";

type Outcome = Extract<ImportPanel, { step: "done" }>;
/**
 * The cookies an import left out, one line per reason, in the order that
 * matters to the person: what costs nothing first, then what may have been
 * a sign-in. Reasons with no cookies are not listed.
 */
function importLeftOutLines(
  counts: DesktopBrowserImportCounts,
  browser: string,
): { count: number; text: string }[] {
  const lines: [number, string, string][] = [
    [
      counts.expired,
      "had already expired, so nothing is lost",
      "had already expired, so nothing is lost",
    ],
    [
      counts.partitioned,
      "was scoped to an embedded site or a separate browser context",
      "were scoped to an embedded site or a separate browser context",
    ],
    [
      counts.invalid,
      "has a site address Nestor’s browser can’t use",
      "have a site address Nestor’s browser can’t use",
    ],
    [
      counts.lockedToBrowser,
      `is locked to ${browser} by its encryption`,
      `are locked to ${browser} by its encryption`,
    ],
    [
      counts.unsupportedEncryption,
      "uses encryption Nestor can’t read",
      "use encryption Nestor can’t read",
    ],
    [counts.couldNotDecrypt, "couldn’t be unlocked", "couldn’t be unlocked"],
    [
      counts.googleCookies,
      "is a Google cookie kept in the other browser",
      "are Google cookies kept in the other browser",
    ],
    [
      counts.existingSessions ?? 0,
      "already existed in Nestor and was kept so your current sign-ins stay intact",
      "already existed in Nestor and were kept so your current sign-ins stay intact",
    ],
    [
      counts.refused,
      "was refused by Nestor’s browser",
      "were refused by Nestor’s browser",
    ],
  ];
  return lines
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => ({ count, text: count === 1 ? one : many }));
}

function importOutcomeHeading(
  status: DesktopBrowserImportResult["status"],
  cookieCount = 0,
  existingSessions = 0,
): string {
  if (status === "imported") {
    return cookieCount > 0 || existingSessions === 0
      ? "Import succeeded"
      : "Existing sign-ins kept";
  }
  if (status === "cancelled") return "Import cancelled";
  if (status === "unsupported") return "No cookies imported";
  return "Import didn’t finish";
}

function importOutcomeSummary(
  status: DesktopBrowserImportResult["status"],
  cookieCount = 0,
  siteCount = 0,
  existingSessions = 0,
): string | null {
  if (status !== "imported") return null;
  const parts: string[] = [];
  if (cookieCount > 0) {
    parts.push(
      `Copied ${cookieCount.toLocaleString()} ${cookieCount === 1 ? "cookie" : "cookies"} across ${siteCount.toLocaleString()} ${siteCount === 1 ? "site" : "sites"}`,
    );
  } else if (existingSessions > 0) {
    parts.push("0 new cookies needed");
  }
  if (existingSessions > 0) {
    parts.push(
      `${existingSessions.toLocaleString()} existing Nestor ${existingSessions === 1 ? "cookie" : "cookies"} kept`,
    );
  }
  return parts.length ? parts.join(" · ") : null;
}

export function BrowserImportOutcome({
  panel: importPanel,
  signInToGoogleHere,
}: {
  panel: Outcome;
  signInToGoogleHere: () => Promise<void>;
}) {
  const outcomeSummary = importOutcomeSummary(
    importPanel.status,
    importPanel.cookieCount,
    importPanel.siteCount,
    importPanel.counts?.existingSessions,
  );
  return (
    <>
      {importPanel.googleSignInNotice && (
        <div className="browser-import-google-step">
          <div>
            <h4>Google sign-in in Nestor</h4>
            <p>{importPanel.googleSignInNotice}</p>
          </div>
          <button
            type="button"
            className="browser-import-google is-lead"
            onClick={() => void signInToGoogleHere()}
          >
            Sign in to Google here
          </button>
        </div>
      )}
      <div
        role="status"
        data-browser-import-outcome={importPanel.status}
        className={`browser-import-result ${importPanel.ok ? "is-ok" : ""}`}
      >
        {importPanel.ok ? <Check size={16} /> : <KeyRound size={16} />}
        <div className="browser-import-result-body">
          <p className="browser-import-outcome-title">
            <strong>
              {importOutcomeHeading(
                importPanel.status,
                importPanel.cookieCount,
                importPanel.counts?.existingSessions,
              )}
            </strong>
            {importPanel.browserLabel
              ? ` · ${importPanel.browserLabel}${importPanel.profileLabel ? ` (${importPanel.profileLabel})` : ""}`
              : null}
          </p>
          {outcomeSummary ? (
            <p className="browser-import-summary" data-browser-import-summary>
              {outcomeSummary}
            </p>
          ) : (
            <p>{importPanel.message}</p>
          )}
          {importPanel.status === "imported" && (
            <p className="browser-import-verify-note">
              Open a job site (or reload its sign-in page) to confirm you’re
              signed in. Some sites ask you to sign in again.
            </p>
          )}
          {importPanel.counts &&
            importPanel.counts.found > (importPanel.cookieCount ?? 0) && (
              <div className="browser-import-counts">
                <p>
                  Not copied:{" "}
                  {(
                    importPanel.counts.found - (importPanel.cookieCount ?? 0)
                  ).toLocaleString()}{" "}
                  of {importPanel.counts.found.toLocaleString()}
                </p>
                <ul>
                  {importLeftOutLines(
                    importPanel.counts,
                    importPanel.browserLabel ?? "the other browser",
                  ).map((line) => (
                    <li key={line.text}>
                      <span>{line.count.toLocaleString()}</span>
                      <span>{line.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
        </div>
      </div>
    </>
  );
}

export function BrowserImportOutcomeActions({
  panel: importPanel,
  actions,
}: {
  panel: Outcome;
  actions: Pick<
    ReturnType<typeof useBrowserCookieImport>,
    | "importFrom"
    | "openImportPicker"
    | "openSiteForSignIn"
    | "openSavedPasswordsFromImport"
    | "signInToGoogleHere"
    | "setImportPanel"
  >;
}) {
  const {
    importFrom,
    openImportPicker,
    openSiteForSignIn,
    openSavedPasswordsFromImport,
    signInToGoogleHere,
    setImportPanel,
  } = actions;
  return (
    <div className="browser-import-actions">
      {!importPanel.ok &&
        importPanel.retryMode === "source" &&
        importPanel.source && (
          <button
            className="browser-import-google is-lead"
            type="button"
            onClick={() => void importFrom(importPanel.source!)}
          >
            Try again
          </button>
        )}
      {!importPanel.ok && importPanel.retryMode === "list" && (
        <button
          className="browser-import-google is-lead"
          type="button"
          onClick={() => void openImportPicker()}
        >
          Try again
        </button>
      )}
      {!importPanel.ok && importPanel.retryMode !== "list" && (
        <button
          className="browser-import-google"
          type="button"
          onClick={() => void openImportPicker()}
        >
          Choose another profile
        </button>
      )}
      <button
        type="button"
        className="browser-import-google"
        data-browser-import-open-site
        onClick={() => void openSiteForSignIn()}
      >
        {importPanel.ok ? "Open a site" : "Open a site to sign in"}
      </button>
      {(importPanel.ok || importPanel.status === "unsupported") && (
        <button
          type="button"
          className="browser-import-google"
          data-browser-import-open-passwords
          onClick={openSavedPasswordsFromImport}
        >
          Saved passwords
        </button>
      )}
      {!importPanel.googleSignInNotice && (
        <button
          type="button"
          className="browser-import-google"
          onClick={() => void signInToGoogleHere()}
        >
          Sign in to Google here
        </button>
      )}
      <button
        type="button"
        className={`browser-import-done ${importPanel.googleSignInNotice || importPanel.retryMode ? "is-quiet" : ""}`}
        onClick={() => setImportPanel(null)}
      >
        Done
      </button>
    </div>
  );
}
