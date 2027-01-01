import { Disclosure } from "@renderer/components/ui/disclosure";
import { useEffect, useState } from "react";
import { KeyRound, X } from "lucide-react";
import { Dialog } from "@renderer/components/ui/dialog";
import type {
  BrowserPasswordImportResult,
  BrowserPasswordPrompt,
  DesktopBrowserBridge,
  BrowserPasswordsList,
  DesktopBrowserImportSource,
} from "@nestor/contracts";

export function BrowserPasswordOffer({
  prompt,
  bridge,
  message,
}: {
  prompt: BrowserPasswordPrompt;
  bridge: DesktopBrowserBridge;
  message: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="browser-notice" role="status">
      <KeyRound size={15} />
      <span className="browser-notice-text">
        <strong>
          {prompt.update ? "Update saved password?" : "Save password?"}
        </strong>{" "}
        {prompt.username || "Login"} · {prompt.origin}
      </span>
      <button
        type="button"
        className="browser-notice-action"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void bridge.passwords
            .save({ promptId: prompt.id })
            .then(() =>
              message(
                prompt.update
                  ? "Password updated."
                  : "Password saved on this device.",
              ),
            )
            .catch(() =>
              message(
                "This login could not be saved. Enter it on the site again.",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        {prompt.update ? "Update" : "Save"}
      </button>
      <button
        type="button"
        aria-label="Dismiss password offer"
        onClick={() => {
          void bridge.passwords
            .dismiss({ promptId: prompt.id })
            .catch(() => undefined);
        }}
      >
        <X size={14} />
      </button>
    </div>
  );
}

function passwordImportOutcomeHeading(
  result: BrowserPasswordImportResult,
): string {
  if (result.status === "imported") {
    return result.added + result.updated > 0
      ? "Password import succeeded"
      : "No new passwords needed";
  }
  if (result.status === "cancelled") return "Password import cancelled";
  if (result.status === "unsupported")
    return "Direct password import unavailable";
  return "Password import didn’t finish";
}

function PasswordImportReceipt({
  result,
}: {
  result: BrowserPasswordImportResult;
}) {
  const { counts, message } = result;
  const heading = passwordImportOutcomeHeading(result);
  const ok = result.status === "imported";
  if (!counts)
    return (
      <div
        className={`browser-import-result ${ok ? "is-ok" : ""}`}
        data-browser-password-import-outcome={result.status}
        role="status"
      >
        <div className="browser-import-result-body">
          <p className="browser-import-outcome-title">
            <strong>{heading}</strong>
          </p>
          <p>{message}</p>
        </div>
      </div>
    );
  const lines = [
    [counts.added, "Added"],
    [counts.updated, "Updated"],
    ...(
      [
        [counts.alreadySaved, "Already saved"],
        [counts.upgradedToHttps, "Moved to the HTTPS version of the site"],
        [counts.locked, "Locked to the browser"],
        [counts.unsupportedEncryption, "Unsupported encryption"],
        [counts.unreadable, "Couldn’t be unlocked"],
        [counts.androidApp, "For Android apps"],
        [counts.unsupportedOrigin, "Other unsupported login addresses"],
        [counts.invalid, "Empty or damaged login records"],
        [counts.couldNotSave, "Couldn’t be saved in Nestor"],
      ] as const
    ).filter(([count]) => count > 0),
  ] as const;
  return (
    <div
      className={`browser-import-result ${ok ? "is-ok" : ""}`}
      data-browser-password-import-outcome={result.status}
      role="status"
    >
      <div className="browser-import-result-body">
        <p className="browser-import-outcome-title">
          <strong>{heading}</strong>
        </p>
        <div className="browser-import-counts browser-password-import-counts">
          <ul aria-label="Password import counts">
            {lines.map(([count, label]) => (
              <li key={label}>
                <span>{count.toLocaleString()}</span>
                <span>{label}</span>
              </li>
            ))}
          </ul>
        </div>
        {(counts.locked > 0 ||
          counts.unsupportedEncryption > 0 ||
          counts.unreadable > 0) && (
          <p>
            To bring over these logins, export passwords from your browser’s
            password manager, then choose Import password CSV.
          </p>
        )}
        <p>{message}</p>
      </div>
    </div>
  );
}

export function BrowserPasswordPanel({
  bridge,
  tabId,
  close,
}: {
  bridge: DesktopBrowserBridge;
  tabId: string | null;
  close: () => void;
}) {
  const model = useSavedPasswords(bridge, tabId);
  const { listed, message, importResult, all, setAll, busy, importCsv } = model;
  return (
    <Dialog
      open
      onClose={close}
      closeLabel="Close passwords"
      title="Saved passwords"
      description={
        tabId
          ? "Encrypted on this device and kept even if you close the Job Finder browser. Separate from cookie import. Fill a saved login here, or let the agent use it when Sign in is enabled."
          : "Encrypted on this device and kept even if you close the Job Finder browser. Separate from cookie import. Open a site in Nestor to fill a saved login."
      }
    >
      <div className="mx-1 grid min-w-0 gap-3">
        {listed?.message && (
          <p className="browser-import-empty">{listed.message}</p>
        )}
        {message && (
          <p className="browser-import-result" role="status">
            {message}
          </p>
        )}
        {importResult && <PasswordImportReceipt result={importResult} />}
        {tabId && (
          <button
            type="button"
            className="justify-self-start text-sm text-foreground underline underline-offset-2"
            onClick={() => setAll((value) => !value)}
          >
            {all ? "Show this site's logins" : "Manage all saved logins"}
          </button>
        )}
        <SavedPasswordRows model={model} tabId={tabId} close={close} />
        <div className="browser-import-foot">
          <button
            type="button"
            className="browser-import-done"
            disabled={busy || listed?.available === false}
            onClick={importCsv}
          >
            {busy ? "Working…" : "Import password CSV…"}
          </button>
        </div>
        <p className="browser-password-help">
          In Chrome, Edge or Firefox, open the password manager and export
          passwords to CSV. Choose that file here. Exported CSV files contain
          readable passwords; remove your export yourself after importing.
        </p>

        <DirectPasswordImport model={model} />
      </div>
    </Dialog>
  );
}

function useSavedPasswords(bridge: DesktopBrowserBridge, tabId: string | null) {
  const [listed, setListed] = useState<BrowserPasswordsList | null>(null);
  const [all, setAll] = useState(false);
  const [sources, setSources] = useState<DesktopBrowserImportSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [importResult, setImportResult] =
    useState<BrowserPasswordImportResult | null>(null);
  const refresh = () =>
    bridge.passwords.list(all || !tabId ? {} : { tabId }).then(setListed);
  useEffect(() => {
    let live = true;
    void bridge.passwords
      .list(all || !tabId ? {} : { tabId })
      .then((value) => {
        if (live) setListed(value);
      })
      .catch(() => {
        if (live) setMessage("Saved logins are unavailable.");
      });
    void bridge
      .listImportSources()
      .then((value) => {
        if (live) setSources(value.sources);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [bridge, tabId, all]);
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    setImportResult(null);
    void work()
      .catch(() =>
        setMessage(
          "This action could not finish. Open a matching login form to fill, or try importing again.",
        ),
      )
      .finally(() => setBusy(false));
  };

  return {
    listed,
    all,
    setAll,
    sources,
    busy,
    message,
    importResult,
    importCsv: () =>
      run(async () => {
        const result = await bridge.passwords.importCsv();
        setImportResult(result);
        await refresh();
      }),
    importFrom: (sourceId: string) =>
      run(async () => {
        const result = await bridge.passwords.importFromBrowser({ sourceId });
        setImportResult(result);
        await refresh();
      }),
    fill: (input: { tabId: string; credentialId: string }, close: () => void) =>
      run(async () => {
        await bridge.passwords.autofill(input);
        close();
      }),
    remove: (credentialId: string) =>
      run(async () => {
        await bridge.passwords.delete({ credentialId });
        await refresh();
      }),
  };
}

function SavedPasswordRows({
  model,
  tabId,
  close,
}: {
  model: ReturnType<typeof useSavedPasswords>;
  tabId: string | null;
  close: () => void;
}) {
  const { listed, all, busy, fill, remove } = model;
  return (
    <div className="browser-import-list">
      {listed?.credentials.map((credential) => (
        <div className="browser-password-row" key={credential.id}>
          <span className="browser-import-source-text">
            <span>{credential.username || "No username"}</span>
            <small>{credential.origin}</small>
          </span>
          {!all && tabId && (
            <button
              type="button"
              className="browser-notice-action"
              disabled={busy || !listed.available}
              onClick={() =>
                fill({ tabId, credentialId: credential.id }, close)
              }
            >
              Fill
            </button>
          )}
          <button
            type="button"
            className="browser-notice-action"
            disabled={busy}
            aria-label={`Delete login for ${credential.username || credential.origin}`}
            onClick={() => remove(credential.id)}
          >
            Delete
          </button>
        </div>
      ))}
      {listed?.available && !listed.credentials.length && (
        <p className="browser-import-empty">
          {all || !tabId
            ? "No saved logins yet."
            : "No saved logins for this site. Enter a login on the site and choose Save when offered."}
        </p>
      )}
    </div>
  );
}

function DirectPasswordImport({
  model,
}: {
  model: ReturnType<typeof useSavedPasswords>;
}) {
  const { sources, listed, busy, importFrom } = model;
  const passwordImportNote = sources.find(
    (source) => source.passwordImport.supported && source.passwordImport.note,
  )?.passwordImport.note;
  const allDirectPasswordImportsDisabled =
    sources.length > 0 &&
    sources.every((source) => !source.passwordImport.supported);
  if (!sources.length) return null;
  return (
    <Disclosure summary="Import directly from a browser">
      <div className="browser-import-list">
        {sources.map((source) => (
          <button
            type="button"
            className="browser-import-source"
            key={source.id}
            disabled={
              busy ||
              listed?.available === false ||
              !source.passwordImport.supported
            }
            onClick={() => importFrom(source.id)}
          >
            <span className="browser-import-source-text">
              <span>{source.browserLabel}</span>
              <small>{source.profileLabel}</small>
              {!source.passwordImport.supported && (
                <small className="browser-import-source-note">
                  {source.passwordImport.note ??
                    "Export passwords to CSV instead."}
                </small>
              )}
            </span>
          </button>
        ))}
      </div>
      {allDirectPasswordImportsDisabled && (
        <p
          className="browser-password-help"
          data-browser-password-import-unavailable
        >
          Direct password import isn’t available for these browser profiles on
          this device. Use Import password CSV above, or sign in on the site in
          Nestor’s browser and choose Save when offered.
        </p>
      )}
      {passwordImportNote && (
        <p className="browser-password-help">{passwordImportNote}</p>
      )}
    </Disclosure>
  );
}
