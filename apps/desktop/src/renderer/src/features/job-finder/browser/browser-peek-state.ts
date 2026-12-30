import { useCallback, useEffect, useRef, useState } from "react";

import {
  type AddBrowserJobResult,
  type DesktopBrowserCommand,
  type DesktopBrowserState,
} from "@nestor/contracts";

import type { BrowserBridge, BrowserPeekRefs } from "./browser-peek-types";

function isCollapsedBrowserState(state: DesktopBrowserState): boolean {
  return state.presentation === "minimized" || state.phase === "closed";
}

function sameBrowserAttention(
  left: DesktopBrowserState["attention"],
  right: DesktopBrowserState["attention"],
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.kind === right.kind &&
    left.pageUnavailable === right.pageUnavailable &&
    left.title === right.title &&
    left.detail === right.detail &&
    left.handoff?.id === right.handoff?.id &&
    left.handoff?.source === right.handoff?.source &&
    left.handoff?.applicationId === right.handoff?.applicationId &&
    left.handoff?.checkingSourceId === right.handoff?.checkingSourceId
  );
}

/**
 * When the browser peek sheet is collapsed/minimized, backstage tab title,
 * URL, or loading churn does not change the visible trigger button, badge,
 * open-tab count, or toast effects. Skip re-renders for pure backstage churn
 * while still updating immediately when badge state, tab count, notices, or
 * sheet visibility change.
 */
function sameCollapsedBrowserState(
  left: DesktopBrowserState,
  right: DesktopBrowserState,
): boolean {
  if (
    left.phase !== right.phase ||
    left.presentation !== right.presentation ||
    left.activity !== right.activity ||
    left.automationPaused !== right.automationPaused ||
    left.activeTabId !== right.activeTabId ||
    left.unboundSendNotice?.id !== right.unboundSendNotice?.id ||
    left.sentNotice?.id !== right.sentNotice?.id ||
    left.sourceAccessNotice?.id !== right.sourceAccessNotice?.id ||
    !sameBrowserAttention(left.attention, right.attention)
  ) {
    return false;
  }
  if (left.tabs.length !== right.tabs.length) return false;
  for (let i = 0; i < left.tabs.length; i++) {
    const a = left.tabs[i]!;
    const b = right.tabs[i]!;
    if (
      a.id !== b.id ||
      (a.url !== "about:blank") !== (b.url !== "about:blank")
    ) {
      return false;
    }
  }
  return true;
}

const initialState: DesktopBrowserState = {
  revision: 0,
  phase: "closed",
  presentation: "minimized",
  tabs: [],
  activeTabId: null,
  activity: null,
  attention: null,
  automationPaused: false,
};

export type BrowserCommand = (input: DesktopBrowserCommand) => Promise<boolean>;
export type BrowserTab = DesktopBrowserState["tabs"][number];

export function useBrowserState({
  bridge,
  setMessage,
  setSavedJob,
}: {
  bridge: BrowserBridge | undefined;
  setMessage: (message: string | null) => void;
  setSavedJob: (job: AddBrowserJobResult | null) => void;
}) {
  const [state, setState] = useState(initialState);
  const latestRevisionRef = useRef(0);
  const accept = useCallback((next: DesktopBrowserState) => {
    if (next.revision < latestRevisionRef.current) return;
    latestRevisionRef.current = next.revision;
    setState((current) => {
      if (next.revision < current.revision) return current;
      if (
        current.revision > 0 &&
        isCollapsedBrowserState(current) &&
        isCollapsedBrowserState(next) &&
        sameCollapsedBrowserState(current, next)
      ) {
        return current;
      }
      return next;
    });
  }, []);
  const command = useCallback(
    async (input: DesktopBrowserCommand) => {
      if (!bridge) return false;
      try {
        accept(await bridge.command(input));
        setMessage(null);
        setSavedJob(null);
        return true;
      } catch {
        setMessage(
          "The browser couldn’t complete that action. Try again or close and reopen it.",
        );
        return false;
      }
    },
    [bridge, accept],
  );

  return { state, command, accept };
}

export function useBrowserBridgeSubscription({
  bridge,
  accept,
  addressRef,
  setMessage,
}: {
  bridge: BrowserBridge | undefined;
  accept: (state: DesktopBrowserState) => void;
  addressRef: BrowserPeekRefs["addressRef"];
  setMessage: (message: string | null) => void;
}) {
  useEffect(() => {
    if (!bridge) return;
    const unsubscribe = bridge.onStateChanged(accept);
    void bridge
      .getState()
      .then(accept)
      .catch(() => setMessage("Browser controls are unavailable."));
    const focus = bridge.onFocusAddress(() => {
      addressRef.current?.focus();
      addressRef.current?.select();
    });
    return () => {
      unsubscribe();
      focus();
    };
  }, [bridge, accept]);
}

export function browserStatus(
  state: DesktopBrowserState,
  hasUnresolvedAttention: boolean | undefined,
) {
  const handoff = state.attention?.handoff;
  const busy = state.phase === "working";
  const needsYou =
    state.phase === "needs_you" &&
    (!!handoff || hasUnresolvedAttention !== false);
  const paused = state.automationPaused;
  const status =
    state.phase === "closing"
      ? "Closing"
      : state.phase === "closed"
        ? "Closed"
        : state.phase === "pausing"
          ? "Pausing…"
          : busy
            ? // Every running step names itself in plain words ("Finding
              // jobs", "Preparing application"); "Agent" is an internal noun,
              // so the fallback says what is happening instead.
              (state.activity ?? "Working in this browser")
            : needsYou
              ? (state.attention?.title ?? "Needs you")
              : paused
                ? "You’re in control"
                : "Ready";
  const triggerState =
    state.phase === "closed" || state.phase === "closing"
      ? paused
        ? "paused"
        : "closed"
      : needsYou
        ? "needs-you"
        : busy
          ? "working"
          : paused
            ? "paused"
            : "open";
  return { busy, needsYou, paused, status, triggerState };
}
export type BrowserStatus = ReturnType<typeof browserStatus>;
