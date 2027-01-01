import { Import, KeyRound } from "lucide-react";

import type { useBrowserCookieImport } from "../account/use-browser-cookie-import";

import { BrowserGlyph } from "./browser-glyph";
import { isLockedImportNote } from "../account/use-browser-cookie-import";

export function BrowserWelcome({
  imports,
  setPasswordPanel,
  focusAddress,
}: {
  imports: ReturnType<typeof useBrowserCookieImport>;
  setPasswordPanel: (open: boolean) => void;
  focusAddress: () => void;
}) {
  const {
    importSources,
    importSourcesError,
    openImportPicker,
    signInToGoogleHere,
  } = imports;
  const importable = (importSources ?? []).filter((source) => source.supported);
  const importableBrowsers = [
    ...new Set(importable.map((source) => source.browserLabel)),
  ];
  const allWelcomeSourcesLocked =
    !!importSources?.length &&
    !importable.length &&
    importSources.every((source) => isLockedImportNote(source.note));
  return (
    <div className="browser-welcome">
      <div className="browser-welcome-icon">
        <BrowserGlyph size={24} />
      </div>
      <h2>Your browser, right here.</h2>
      <p>
        Sign in to job sites once. Nestor browses in these same tabs, and you
        can step in whenever it needs you.
      </p>
      <div className="browser-welcome-actions">
        <button
          type="button"
          className="browser-welcome-go"
          onClick={focusAddress}
        >
          Open a website
        </button>
        {importable.length > 0 && (
          <button
            type="button"
            className="browser-welcome-secondary"
            onClick={() => void openImportPicker()}
          >
            <Import size={14} />
            Import cookies from{" "}
            {importableBrowsers.length === 1
              ? importableBrowsers[0]
              : importableBrowsers.length === 2
                ? importableBrowsers.join(" or ")
                : "another browser"}
          </button>
        )}
        <button
          type="button"
          className="browser-welcome-secondary"
          onClick={() => void signInToGoogleHere()}
        >
          Sign in to Google here
        </button>
        {importSources && importSources.length > 0 && !importable.length && (
          <>
            <button
              type="button"
              className="browser-welcome-secondary"
              onClick={() => void openImportPicker()}
            >
              View browser profiles
            </button>
            <button
              type="button"
              className="browser-welcome-secondary"
              onClick={() => setPasswordPanel(true)}
            >
              <KeyRound size={14} />
              Saved passwords
            </button>
          </>
        )}
      </div>
      {importSources?.length && !importable.length ? (
        <p data-browser-welcome-import-note>
          {allWelcomeSourcesLocked
            ? "Your other browser profiles lock their cookies on this device, so sessions can’t be imported automatically. Open a job site or sign in to Google here once — Nestor keeps your session — or open Saved passwords to import a password CSV."
            : "None of your other browser profiles have cookies ready to import right now. Open a job site or sign in to Google here once — Nestor keeps your session — or open Saved passwords to import a password CSV."}
        </p>
      ) : importSources !== null && importSources.length === 0 ? (
        <p data-browser-welcome-import-note>
          No other browser profiles with cookies were found on this device. Open
          a job site or sign in to Google here once — Nestor keeps your session
          on this device.
        </p>
      ) : importSourcesError ? (
        <p data-browser-welcome-import-note>
          Installed browser profiles couldn’t be checked right now. You can
          still sign in directly here or check profiles from the browser menu.
        </p>
      ) : (
        <p>Cookie import skips Google sign-ins.</p>
      )}
      <div className="browser-welcome-summary" data-browser-setup-summary>
        <div>
          <strong>Kept on this device</strong>
          <span>
            Nestor keeps cookies and saved passwords on this device when you
            close the browser or restart the app.
          </span>
        </div>
        <div>
          <strong>May need a fresh sign-in</strong>
          <span>
            Sign in to Google here. Other sites may ask you to sign in again if
            cookies expire or they need to verify your identity.
          </span>
        </div>
        <div>
          <strong>Hide without losing a form</strong>
          <span>
            Choose Hide or press Esc to keep your tabs open. Select Browser to
            return. Close browser discards unsaved forms.
          </span>
        </div>
      </div>
    </div>
  );
}
