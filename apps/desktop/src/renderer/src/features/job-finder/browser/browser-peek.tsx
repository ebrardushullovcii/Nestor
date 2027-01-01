import { useToast } from "@renderer/components/ui/toast";

import { useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import {
  JOB_FINDER_BROWSER_LABEL,
  REOPEN_JOB_FINDER_BROWSER_ACTION,
} from "../shared/navigation/job-finder-browser-handoff-copy";
import { useJobFinderOverlayOwnership } from "../shared/navigation/job-finder-overlay-ownership";
import { currentWorkItem, useWorkThrough } from "../shared/notices/work-through";
import "./browser-peek.css";

import { BrowserPasswordOffer } from "./account/browser-passwords";

import { BrowserPeekTrigger } from "./controls/browser-peek-trigger";
import { BrowserToolbar } from "./controls/browser-toolbar";
import { BrowserTabs } from "./controls/browser-tabs";
import { BrowserViewport } from "./browser-viewport";
import {
  useBrowserPeekRefs,
  type BrowserPeekProps,
} from "./browser-peek-types";
import {
  browserStatus,
  type BrowserCommand,
  type BrowserTab,
  useBrowserState,
  useBrowserBridgeSubscription,
} from "./browser-peek-state";
import { useBrowserJobCapture } from "./use-browser-job-capture";
import {
  useBrowserHandoffStatus,
  useBrowserMinimize,
  createBrowserHandoffCheck,
} from "./use-browser-handoff-check";
import {
  useBrowserSendNotices,
  useRestoredSiteNotice,
} from "./use-browser-notices";
import {
  BrowserNotice,
  BrowserRestoredNotice,
  BrowserSignInWalk,
} from "./browser-notices";
import {
  useBrowserPageLoading,
  useBrowserPageCover,
  useBrowserViewport,
} from "./use-browser-page-viewport";
import { useBrowserAddress } from "./controls/use-browser-address";
import {
  useBrowserCookieImport,
  useWelcomeImportSources,
} from "./account/use-browser-cookie-import";
import { useBrowserPeekFocus } from "./use-browser-peek-focus";

async function closeBrowserWithToast(
  command: BrowserCommand,
  tabs: readonly BrowserTab[],
  showToast: ReturnType<typeof useToast>["showToast"],
) {
  const hadOpenPages = tabs.some((tab) => tab.url !== "about:blank");
  const closed = await command({ type: "close" });
  if (!closed) return;
  showToast({
    id: "browser-closed",
    title: `${JOB_FINDER_BROWSER_LABEL} closed`,
    description: hadOpenPages
      ? "Tabs closed. Your sign-ins and saved passwords stay on this device. Use Hide next time to keep a form open."
      : "Your sign-ins and saved passwords stay on this device. Select Browser to return.",
    scope: "app",
    duration: 9_000,
    action: {
      label: REOPEN_JOB_FINDER_BROWSER_ACTION,
      onClick: () => void command({ type: "open" }),
    },
  });
}

function useBrowserPeek(props: BrowserPeekProps) {
  const bridge = window.nestor?.browser;
  const { showToast } = useToast();
  const { walk } = useWorkThrough();
  const walkItem = walk && !walk.paused ? currentWorkItem(walk) : null;
  const [message, setMessage] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordPanel, setPasswordPanel] = useState(false);
  const capture = useBrowserJobCapture(bridge, setMenuOpen, setMessage);
  const { state, command, accept } = useBrowserState({
    bridge,
    setMessage,
    setSavedJob: capture.setSavedJob,
  });
  useBrowserSendNotices(state, bridge, props);
  const handoffStatus = useBrowserHandoffStatus(state, walkItem);
  const { signingIn } = handoffStatus;
  const cover = useBrowserPageCover();
  const refs = useBrowserPeekRefs();
  const { addressRef } = refs;
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  const shown = state.presentation !== "minimized" && state.phase !== "closed";
  const blank = !active || active.url === "about:blank";
  const pageUnavailable = !blank && state.attention?.pageUnavailable === true;
  const imports = useBrowserCookieImport({
    bridge,
    blank,
    command,
    addressRef,
    setMenuOpen,
    setPasswordPanel,
  });
  const restoredNotice = useRestoredSiteNotice(state, shown);
  const activity = browserStatus(state, props.hasUnresolvedAttention);
  const loading = useBrowserPageLoading(active, blank);
  const minimize = useBrowserMinimize({
    shown,
    state,
    active,
    status: handoffStatus,
    hasUnresolvedAttention: props.hasUnresolvedAttention,
    command,
  });
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: shown,
    close: minimize,
    modal: true,
  });

  useBrowserBridgeSubscription({ bridge, accept, addressRef, setMessage });
  const addressBar = useBrowserAddress({ active, blank, addressRef, command });
  useWelcomeImportSources(bridge, shown, blank, imports);
  useBrowserViewport({
    bridge,
    shown,
    blank,
    pageUnavailable,
    firstLoad: loading.firstLoad,
    state,
    isTopmost,
    overlayRequested: menuOpen || imports.importPanel !== null || passwordPanel,
    cover,
    refs,
  });
  useBrowserPeekFocus({
    routeKey: props.routeKey,
    shown,
    state,
    blank,
    isTopmost,
    minimize,
    signingIn,
    refs,
    menuOpen,
    setMenuOpen,
    passwordPanel,
    setPasswordPanel,
    importPanel: imports.importPanel,
    setImportPanel: imports.setImportPanel,
    setImportSourcesError: imports.setImportSourcesError,
  });
  function togglePasswords() {
    setMenuOpen(false);
    imports.setImportPanel(null);
    setPasswordPanel((open) => !open);
  }
  return {
    visibility: {
      shown,
      blank,
      pageUnavailable,
      activity,
      isTopmost,
      minimize,
    },
    refs,
    bridge,
    state,
    command,
    active,
    toolbar: {
      addressBar,
      menu: {
        // Capture the native page before the menu takes ownership and hides it.
        open: menuOpen && (blank || pageUnavailable || cover.pageHidden),
        setOpen: setMenuOpen,
        containerRef: refs.dialogRef,
      },
      closeBrowser: () => closeBrowserWithToast(command, state.tabs, showToast),
      togglePasswords,
    },
    notices: {
      restoredNotice,
      walk,
      signingIn,
      handoffStatus,
      message,
      setMessage,
      capture,
      doneCheckNow: createBrowserHandoffCheck({
        state,
        status: handoffStatus,
        active,
        setMessage,
        command,
      }),
    },
    page: {
      loading,
      cover,
      imports,
      passwords: {
        open: passwordPanel,
        setOpen: setPasswordPanel,
        bridge,
        tabId: state.activeTabId,
      },
    },
  };
}

export function BrowserPeek(props: BrowserPeekProps) {
  const {
    state,
    bridge,
    active,
    command,
    visibility,
    refs,
    toolbar,
    notices,
    page,
  } = useBrowserPeek(props);
  const { shown, blank, pageUnavailable, activity, isTopmost, minimize } =
    visibility;
  const { busy, needsYou } = activity;
  return (
    <>
      <BrowserPeekTrigger
        state={state}
        activity={activity}
        shown={shown}
        triggerRef={refs.triggerRef}
        bridge={bridge}
        command={command}
      />
      {shown &&
        createPortal(
          <div
            className="browser-peek-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && isTopmost())
                minimize();
            }}
          >
            <div
              ref={refs.dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={JOB_FINDER_BROWSER_LABEL}
              className={`browser-peek ${state.presentation === "expanded" ? "is-expanded" : ""} ${busy ? "is-working" : ""} ${needsYou ? "is-needs-you" : ""}`}
              style={
                props.chromeInsetStart
                  ? ({
                      "--browser-chrome-inset-start": props.chromeInsetStart,
                    } as CSSProperties)
                  : undefined
              }
            >
              <BrowserToolbar
                {...toolbar}
                state={state}
                active={active}
                blank={blank}
                busy={busy}
                activity={activity}
                capture={notices.capture}
                setMessage={notices.setMessage}
                command={command}
                openImportPicker={page.imports.openImportPicker}
                minimize={minimize}
              />
              <BrowserTabs state={state} active={active} command={command} />
              <BrowserRestoredNotice {...notices.restoredNotice} />
              <BrowserSignInWalk
                walk={notices.walk}
                signingIn={notices.signingIn}
              />
              <BrowserNotice
                state={state}
                activity={activity}
                blank={blank}
                handoffStatus={notices.handoffStatus}
                capture={notices.capture}
                message={notices.message}
                setMessage={notices.setMessage}
                options={props}
                command={command}
                doneCheckNow={notices.doneCheckNow}
              />
              {state.passwordPrompt && bridge && (
                <BrowserPasswordOffer
                  key={state.passwordPrompt.id}
                  prompt={state.passwordPrompt}
                  bridge={bridge}
                  message={notices.setMessage}
                />
              )}

              <BrowserViewport
                {...page}
                viewportRef={refs.viewportRef}
                active={active}
                blank={blank}
                pageUnavailable={pageUnavailable}
                focusAddress={() => refs.addressRef.current?.focus()}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
