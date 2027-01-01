import { useEffect, useState } from "react";

import {
  type DesktopBrowserImportCounts,
  type DesktopBrowserImportResult,
  type DesktopBrowserImportSource,
} from "@nestor/contracts";

import type { BrowserBridge, BrowserPeekRefs } from "../browser-peek-types";
import type { BrowserCommand } from "../browser-peek-state";

const GOOGLE_SIGN_IN_URL = "https://accounts.google.com/";

export function isLockedImportNote(note: string | null): boolean {
  return (
    note !== null && /lock|app-bound|protects its cookies|encrypt/i.test(note)
  );
}

export type ImportPanel =
  | { step: "loading" }
  | {
      step: "pick";
      sources: DesktopBrowserImportSource[];
      note: string | null;
    }
  | { step: "importing"; source: DesktopBrowserImportSource }
  | {
      step: "done";
      ok: boolean;
      status: DesktopBrowserImportResult["status"];
      message: string;
      googleSignInNotice?: string | undefined;
      source?: DesktopBrowserImportSource;
      browserLabel?: string;
      profileLabel?: string;
      cookieCount?: number;
      siteCount?: number;
      counts?: DesktopBrowserImportCounts | undefined;
      retryMode?: "source" | "list";
    };

export function useBrowserCookieImport({
  bridge,
  blank,
  command,
  addressRef,
  setMenuOpen,
  setPasswordPanel,
}: {
  bridge: BrowserBridge | undefined;
  blank: boolean;
  command: BrowserCommand;
  addressRef: BrowserPeekRefs["addressRef"];
  setMenuOpen: (open: boolean) => void;
  setPasswordPanel: (open: boolean) => void;
}) {
  const [importPanel, setImportPanel] = useState<ImportPanel | null>(null);
  const [importSources, setImportSources] = useState<
    DesktopBrowserImportSource[] | null
  >(null);
  const [importSourcesError, setImportSourcesError] = useState(false);
  async function openImportPicker() {
    if (!bridge) return;
    setMenuOpen(false);
    setPasswordPanel(false);
    setImportPanel({ step: "loading" });
    try {
      const listed = await bridge.listImportSources();
      setImportSources(listed.sources);
      setImportSourcesError(false);
      setImportPanel({
        step: "pick",
        sources: listed.sources,
        note: listed.note,
      });
    } catch {
      setImportPanel({
        step: "done",
        ok: false,
        status: "failed",
        message: "Installed browsers couldn’t be checked right now.",
        retryMode: "list",
      });
    }
  }
  async function importFrom(source: DesktopBrowserImportSource) {
    if (!bridge) return;
    setImportPanel({ step: "importing", source });
    try {
      const result = await bridge.importFromBrowser({ sourceId: source.id });
      setImportPanel({
        step: "done",
        ok: result.status === "imported",
        status: result.status,
        message: result.message,
        googleSignInNotice: result.googleSignInNotice,
        source,
        browserLabel: source.browserLabel,
        profileLabel: source.profileLabel,
        cookieCount: result.cookieCount,
        siteCount: result.siteCount,
        counts: result.counts,
        ...(result.status === "cancelled" || result.status === "failed"
          ? { retryMode: "source" as const }
          : {}),
      });
    } catch {
      setImportPanel({
        step: "done",
        ok: false,
        status: "failed",
        source,
        browserLabel: source.browserLabel,
        profileLabel: source.profileLabel,
        message:
          "The import couldn’t finish. Your existing sign-ins are still available.",
        retryMode: "source",
      });
    }
  }

  /** Opens Google's sign-in in a tab of the person's own, here. */
  async function signInToGoogleHere() {
    setImportPanel(null);
    if (!blank) await command({ type: "new_tab" });
    await command({ type: "navigate", url: GOOGLE_SIGN_IN_URL });
  }

  async function openSiteForSignIn() {
    setImportPanel(null);
    if (!blank) await command({ type: "new_tab" });
    requestAnimationFrame(() => addressRef.current?.focus());
  }

  function openSavedPasswordsFromImport() {
    setImportPanel(null);
    setPasswordPanel(true);
  }

  return {
    importPanel,
    setImportPanel,
    importSources,
    setImportSources,
    importSourcesError,
    setImportSourcesError,
    openImportPicker,
    importFrom,
    signInToGoogleHere,
    openSiteForSignIn,
    openSavedPasswordsFromImport,
  };
}

export function useWelcomeImportSources(
  bridge: BrowserBridge | undefined,
  shown: boolean,
  blank: boolean,
  imports: ReturnType<typeof useBrowserCookieImport>,
) {
  const {
    importSources,
    setImportSources,
    importSourcesError,
    setImportSourcesError,
  } = imports;
  // The welcome screen names the browsers it can import cookies from.
  useEffect(() => {
    if (
      !bridge ||
      !shown ||
      !blank ||
      importSources !== null ||
      importSourcesError
    )
      return;
    let live = true;
    void bridge
      .listImportSources()
      .then((listed) => {
        if (live) {
          setImportSources(listed.sources);
          setImportSourcesError(false);
        }
      })
      .catch(() => {
        if (live) setImportSourcesError(true);
      });
    return () => {
      live = false;
    };
  }, [bridge, shown, blank, importSources, importSourcesError]);
}
