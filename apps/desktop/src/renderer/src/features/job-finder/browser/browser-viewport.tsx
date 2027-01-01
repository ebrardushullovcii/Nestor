import { LoaderCircle } from "lucide-react";
import { type DesktopBrowserState } from "@nestor/contracts";

import { BrowserPasswordPanel } from "./account/browser-passwords";
import type { BrowserTab } from "./browser-peek-state";

import type { useBrowserCookieImport } from "./account/use-browser-cookie-import";

import type { BrowserBridge, BrowserPeekRefs } from "./browser-peek-types";

import { BrowserWelcome } from "./controls/browser-welcome";
import { BrowserImportPanel } from "./account/browser-import-panel";
import type {
  useBrowserPageLoading,
  useBrowserPageCover,
} from "./use-browser-page-viewport";

export function BrowserViewport({
  viewportRef,
  active,
  blank,
  pageUnavailable,
  loading,
  cover,
  passwords,
  imports,
  focusAddress,
}: {
  viewportRef: BrowserPeekRefs["viewportRef"];
  active: BrowserTab | undefined;
  blank: boolean;
  pageUnavailable: boolean;
  loading: ReturnType<typeof useBrowserPageLoading>;
  cover: Pick<
    ReturnType<typeof useBrowserPageCover>,
    "snapshot" | "pageHidden"
  >;
  passwords: {
    open: boolean;
    setOpen: (open: boolean) => void;
    bridge: BrowserBridge | undefined;
    tabId: DesktopBrowserState["activeTabId"];
  };
  imports: ReturnType<typeof useBrowserCookieImport>;
  focusAddress: () => void;
}) {
  const { pageHidden, snapshot } = cover;
  const {
    open: passwordPanel,
    setOpen: setPasswordPanel,
    bridge,
    tabId,
  } = passwords;
  return (
    <div
      ref={viewportRef}
      className={`browser-page-viewport ${blank || pageUnavailable ? "is-blank" : ""} ${pageHidden && !blank ? "is-covered" : ""}`}
    >
      {!pageUnavailable && !pageHidden && (
        <BrowserPageCue loading={loading} active={blank ? undefined : active} />
      )}
      {!pageUnavailable && pageHidden && !blank && snapshot && (
        <img
          className="browser-page-snapshot"
          src={snapshot}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
      )}
      {passwordPanel && bridge && (
        <BrowserPasswordPanel
          bridge={bridge}
          tabId={tabId}
          close={() => setPasswordPanel(false)}
        />
      )}
      {blank && !imports.importPanel && !passwordPanel && (
        <BrowserWelcome
          imports={imports}
          setPasswordPanel={setPasswordPanel}
          focusAddress={focusAddress}
        />
      )}
      {imports.importPanel && (
        <BrowserImportPanel panel={imports.importPanel} actions={imports} />
      )}
    </div>
  );
}

function BrowserPageCue({
  loading,
  active,
}: {
  loading: ReturnType<typeof useBrowserPageLoading>;
  active: BrowserTab | undefined;
}) {
  const { firstLoad, pageHost } = loading;
  return firstLoad ? (
    <div
      aria-live="polite"
      className="browser-page-loading"
      data-browser-page-loading
      role="status"
    >
      <span className="browser-page-loading-host">
        <LoaderCircle size={14} className="browser-spin" />
        Loading {pageHost || "the page"}…
      </span>
      <span aria-hidden className="skeleton w-2/5" />
      <span aria-hidden className="skeleton w-11/12" />
      <span aria-hidden className="skeleton w-4/5" />
      <span aria-hidden className="skeleton w-3/5" />
      <span aria-hidden className="skeleton mt-4 w-1/3" />
      <span aria-hidden className="skeleton w-10/12" />
      <span aria-hidden className="skeleton w-9/12" />
    </div>
  ) : active ? (
    <p className="browser-page-cue" data-browser-page-cue>
      {active.loading ? (
        <LoaderCircle size={14} className="browser-spin" />
      ) : null}
      {active.loading ? `Loading ${pageHost}…` : pageHost}
    </p>
  ) : null;
}
