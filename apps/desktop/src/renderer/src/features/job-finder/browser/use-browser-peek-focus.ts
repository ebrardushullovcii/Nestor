import { useEffect, useRef } from "react";

import { type DesktopBrowserState } from "@nestor/contracts";

import { workThrough } from "../shared/work-through";

import type { BrowserPeekRefs, BrowserPeekProps } from "./browser-peek-types";

import type { ImportPanel } from "./use-browser-cookie-import";
import type { WorkItem } from "../shared/work-through";

type BrowserFocusState = {
  routeKey: BrowserPeekProps["routeKey"];
  shown: boolean;
  state: DesktopBrowserState;
  blank: boolean;
  isTopmost: () => boolean;
  minimize: () => void;
  signingIn: WorkItem | null;
  refs: BrowserPeekRefs;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  passwordPanel: boolean;
  setPasswordPanel: (open: boolean) => void;
  importPanel: ImportPanel | null;
  setImportPanel: (panel: ImportPanel | null) => void;
  setImportSourcesError: (error: boolean) => void;
};

function browserInertTargets(expanded: boolean): HTMLElement[] {
  const shellContent = !expanded
    ? document.querySelector<HTMLElement>("[data-job-finder-shell-content]")
    : null;
  const shellHeader = !expanded
    ? document.querySelector<HTMLElement>("[data-job-finder-shell-header]")
    : null;
  // In peek mode, keep the left-rail navigation interactive so clicking
  // Applications / Needs you / Find jobs navigates cleanly in one click.
  const targets: HTMLElement[] = shellContent
    ? [shellContent, ...(shellHeader ? [shellHeader] : [])]
    : (() => {
        const root = document.getElementById("root");
        return root ? [root] : [];
      })();
  return targets;
}

function keepTabInBrowser(event: KeyboardEvent, dialog: HTMLElement | null) {
  const items = [
    ...(dialog?.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), a[href]",
    ) ?? []),
  ].filter((item) => item.getClientRects().length > 0);
  const first = items[0];
  const last = items.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

export function useBrowserPeekFocus(props: BrowserFocusState) {
  const {
    shown,
    state,
    blank,
    isTopmost,
    minimize,
    signingIn,
    menuOpen,
    setMenuOpen,
    passwordPanel,
    setPasswordPanel,
    importPanel,
    setImportPanel,
    setImportSourcesError,
  } = props;
  const { addressRef, dialogRef, triggerRef, menuRef } = props.refs;
  const lastRouteKeyRef = useRef(props.routeKey);
  useEffect(() => {
    const previous = lastRouteKeyRef.current;
    lastRouteKeyRef.current = props.routeKey;
    if (
      previous !== undefined &&
      props.routeKey !== undefined &&
      previous !== props.routeKey &&
      shown
    ) {
      minimize();
    }
  }, [props.routeKey, shown, minimize]);

  useEffect(() => {
    if (!shown) return;
    const expanded = state.presentation === "expanded";
    const targets = browserInertTargets(expanded);
    const previousInert = targets.map((node) => [node, node.inert] as const);
    for (const node of targets) node.inert = true;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isTopmost()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (passwordPanel) setPasswordPanel(false);
        else if (importPanel) setImportPanel(null);
        else if (menuOpen) setMenuOpen(false);
        else minimize();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        addressRef.current?.focus();
        addressRef.current?.select();
      }
      if (event.key === "Tab") keepTabInBrowser(event, dialogRef.current);
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      for (const [node, wasInert] of previousInert) node.inert = wasInert;
      triggerRef.current?.focus();
    };
  }, [
    shown,
    state.presentation,
    blank,
    isTopmost,
    minimize,
    importPanel,
    menuOpen,
    passwordPanel,
  ]);
  // The address bar takes focus when the person opens an empty browser, not
  // whenever the page goes blank under them (a sent form's tab closing).
  const wasShown = useRef(false);
  useEffect(() => {
    if (!shown) {
      if (wasShown.current && signingIn) workThrough.pause();
      wasShown.current = false;
      return;
    }
    if (wasShown.current) return;
    wasShown.current = true;
    if (blank) addressRef.current?.focus();
  }, [shown, blank, signingIn]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);
  useEffect(() => {
    if (!shown) {
      setMenuOpen(false);
      setPasswordPanel(false);
      setImportPanel(null);
      setImportSourcesError(false);
    }
  }, [shown]);
}
