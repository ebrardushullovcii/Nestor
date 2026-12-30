import { ArrowUpRight, LoaderCircle, X } from "lucide-react";
import { type DesktopBrowserImportSource } from "@nestor/contracts";

import type { useBrowserCookieImport } from "./use-browser-cookie-import";

import type { ImportPanel } from "./use-browser-cookie-import";
import { isLockedImportNote } from "./use-browser-cookie-import";
import {
  BrowserImportOutcome,
  BrowserImportOutcomeActions,
} from "./browser-import-outcome";

type ImportActions = Pick<
  ReturnType<typeof useBrowserCookieImport>,
  | "openImportPicker"
  | "importFrom"
  | "setImportPanel"
  | "openSiteForSignIn"
  | "signInToGoogleHere"
  | "openSavedPasswordsFromImport"
>;

/** Shows selectable profiles before disabled ones while keeping relative order. */
function orderImportSources(
  sources: readonly DesktopBrowserImportSource[],
): DesktopBrowserImportSource[] {
  return [
    ...sources.filter((source) => source.supported),
    ...sources.filter((source) => !source.supported),
  ];
}

function BrowserBrandMark({
  browser,
}: {
  browser: DesktopBrowserImportSource["browser"];
}) {
  const letter = {
    chrome: "C",
    chromium: "C",
    brave: "B",
    edge: "E",
    arc: "A",
    firefox: "F",
  }[browser];
  return (
    <span className={`browser-brand-mark is-${browser}`} aria-hidden="true">
      {letter}
    </span>
  );
}

/** The host a person recognises ("jobs.example.com"), or "" for odd URLs. */

function describePicker(panel: ImportPanel) {
  const sources = panel.step === "pick" ? panel.sources : [];
  const orderedPickSources = orderImportSources(sources);
  const pickSupportedSources = sources.filter((source) => source.supported);
  const pickUnsupportedSources = sources.filter((source) => !source.supported);
  const pickAllUnsupported =
    sources.length > 0 && pickSupportedSources.length === 0;
  const pickSomeUnsupported = pickUnsupportedSources.length > 0;
  const pickAllUnsupportedLocked =
    pickSomeUnsupported &&
    pickUnsupportedSources.every((source) => isLockedImportNote(source.note));
  const pickHasDirectPasswordImport = sources.some(
    (source) => source.passwordImport?.supported,
  );
  const pickSupportedNote =
    pickSupportedSources.find((source) => source.note)?.note ?? null;
  return {
    orderedPickSources,
    pickSupportedSources,
    pickAllUnsupported,
    pickSomeUnsupported,
    pickAllUnsupportedLocked,
    pickHasDirectPasswordImport,
    pickSupportedNote,
  };
}

type PickerDetails = ReturnType<typeof describePicker>;

export function BrowserImportPanel({
  panel: importPanel,
  actions,
}: {
  panel: ImportPanel;
  actions: ImportActions;
}) {
  const picker = describePicker(importPanel);
  const {
    pickAllUnsupported,
    pickAllUnsupportedLocked,
    pickSomeUnsupported,
    pickSupportedSources,
  } = picker;
  const { setImportPanel } = actions;
  return (
    <div className="browser-import">
      <div className="browser-import-card">
        <div className="browser-import-head">
          <div>
            <h3>Import browser cookies</h3>
            {importPanel.step !== "done" && (
              <p>
                {pickAllUnsupported
                  ? pickAllUnsupportedLocked
                    ? "These browsers lock their cookies on this device, so Nestor can’t import their active sign-in sessions."
                    : "None of these browser profiles have cookies Nestor can import right now. Check each profile’s note below, or sign in directly here."
                  : pickSomeUnsupported && pickSupportedSources.length > 0
                    ? pickAllUnsupportedLocked
                      ? "Choose an available browser profile to copy its cookies into Nestor. Profiles locked by their browser can’t be imported here."
                      : "Choose an available browser profile to copy its cookies into Nestor. Unavailable profiles list why they can’t be selected."
                    : "Choose a profile to copy its cookies. Nestor keeps your existing sign-ins. Google and some sites may ask you to sign in again."}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close import"
            onClick={() => setImportPanel(null)}
          >
            <X size={16} />
          </button>
        </div>
        {importPanel.step === "loading" && (
          <div className="browser-import-empty">
            <LoaderCircle size={16} className="browser-spin" />
            Looking for browsers on this device…
          </div>
        )}
        {importPanel.step === "pick" && (
          <BrowserImportProfiles
            panel={importPanel}
            picker={picker}
            actions={actions}
          />
        )}
        {importPanel.step === "importing" && (
          <div className="browser-import-empty">
            <LoaderCircle size={16} className="browser-spin" />
            Importing cookies from {importPanel.source.browserLabel}…
          </div>
        )}
        {importPanel.step === "done" && (
          <BrowserImportOutcome
            panel={importPanel}
            signInToGoogleHere={actions.signInToGoogleHere}
          />
        )}
        <BrowserImportFooter
          panel={importPanel}
          picker={picker}
          actions={actions}
        />
      </div>
    </div>
  );
}

function BrowserImportProfiles({
  panel: importPanel,
  picker,
  actions,
}: {
  panel: Extract<ImportPanel, { step: "pick" }>;
  picker: PickerDetails;
  actions: ImportActions;
}) {
  const {
    orderedPickSources,
    pickAllUnsupported,
    pickSomeUnsupported,
    pickSupportedSources,
    pickHasDirectPasswordImport,
  } = picker;
  const {
    importFrom,
    openSiteForSignIn,
    signInToGoogleHere,
    openSavedPasswordsFromImport,
  } = actions;
  return (
    <>
      {importPanel.sources.length === 0 ? (
        <div className="browser-import-empty">
          {importPanel.note ??
            "No other browser profiles with cookies were found on this device."}
        </div>
      ) : (
        <ul className="browser-import-list">
          {orderedPickSources.map((source) => (
            // Each supported row is named by its browser and
            // profile ("Google Chrome Jamie"). The shared
            // Keychain note belongs in the footer, while
            // unavailable rows explain why they are disabled.
            <li key={source.id}>
              <button
                type="button"
                className="browser-import-source"
                disabled={!source.supported}
                onClick={() => void importFrom(source)}
              >
                <BrowserBrandMark browser={source.browser} />
                <span className="browser-import-source-text">
                  <span>{source.browserLabel}</span>
                  <small>
                    {source.profileLabel}
                    {!source.supported && " · cookies unavailable for import"}
                  </small>
                  {!source.supported && source.note && (
                    <small className="browser-import-source-note">
                      {source.note}
                    </small>
                  )}
                </span>
                {source.supported ? <ArrowUpRight size={15} /> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(importPanel.sources.length === 0 || pickSomeUnsupported) && (
        <div
          className="browser-import-unavailable"
          data-browser-import-unavailable={
            importPanel.sources.length === 0
              ? "none"
              : pickAllUnsupported
                ? "all"
                : "partial"
          }
        >
          <h4>
            {pickSomeUnsupported && pickSupportedSources.length > 0
              ? "For disabled browser profiles"
              : "How to proceed in Nestor’s browser"}
          </h4>
          <p>
            {pickSomeUnsupported && pickSupportedSources.length > 0
              ? "You can still import cookies from the enabled profiles above. For other sites, sign in here."
              : "Open a job site or sign in to Google directly in Nestor’s browser once. Nestor keeps your session for future visits."}
          </p>
          <p>
            {pickHasDirectPasswordImport
              ? "Saved passwords are still available separately, from a browser or a password CSV."
              : "You can import a password CSV in Saved passwords."}
          </p>
          <div className="browser-import-unavailable-actions">
            <button
              className={`browser-import-google ${pickAllUnsupported || importPanel.sources.length === 0 ? "is-lead" : ""}`}
              data-browser-import-open-site
              type="button"
              onClick={() => void openSiteForSignIn()}
            >
              Open a site to sign in
            </button>
            <button
              className="browser-import-google"
              data-browser-import-google-signin
              type="button"
              onClick={() => void signInToGoogleHere()}
            >
              Sign in to Google here
            </button>
            <button
              className="browser-import-google"
              data-browser-import-open-passwords
              type="button"
              onClick={openSavedPasswordsFromImport}
            >
              Saved passwords
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function BrowserImportFooter({
  panel: importPanel,
  picker,
  actions,
}: {
  panel: ImportPanel;
  picker: PickerDetails;
  actions: ImportActions;
}) {
  const { pickAllUnsupported, pickSomeUnsupported, pickSupportedNote } = picker;
  const { openSavedPasswordsFromImport } = actions;
  if (
    importPanel.step === "pick" &&
    (importPanel.sources.length === 0 || pickAllUnsupported)
  )
    return null;
  return (
    <div className="browser-import-foot">
      {importPanel.step === "done" && !importPanel.ok ? (
        <span>
          {importPanel.status === "cancelled"
            ? "Nothing was imported and your existing sign-ins weren’t changed. Try again to allow access, or sign in directly here."
            : importPanel.status === "failed"
              ? "Your existing sign-ins in Nestor are still kept. Try again (closing the other browser first if it’s open), or sign in directly here."
              : "When a browser can’t share cookies, sign in to the site here. Nestor keeps that session for your next visit."}
        </span>
      ) : importPanel.step === "pick" && pickSupportedNote ? (
        <div className="browser-import-foot-copy">
          <span>{pickSupportedNote}</span>
          <span>
            This copies cookies only — skips Google sign-ins and keeps existing
            Nestor sessions. Import logins in Saved passwords.
          </span>
        </div>
      ) : (
        <span>
          This copies cookies only. To import passwords, open Saved passwords.
        </span>
      )}
      {importPanel.step === "pick" && !pickSomeUnsupported && (
        <div className="browser-import-actions">
          <button
            type="button"
            className="browser-import-google"
            data-browser-import-open-passwords
            onClick={openSavedPasswordsFromImport}
          >
            Saved passwords
          </button>
        </div>
      )}
      {importPanel.step === "done" && (
        <BrowserImportOutcomeActions panel={importPanel} actions={actions} />
      )}
    </div>
  );
}
