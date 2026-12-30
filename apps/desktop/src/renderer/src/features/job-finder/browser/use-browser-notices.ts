import { useToast } from "@renderer/components/ui/toast";

import { useEffect, useRef, useState } from "react";

import { type DesktopBrowserState } from "@nestor/contracts";

import type { BrowserBridge, BrowserPeekProps } from "./browser-peek-types";

export function useBrowserSendNotices(
  state: DesktopBrowserState,
  bridge: BrowserBridge | undefined,
  props: Pick<BrowserPeekProps, "onRecordSend" | "onOpenApplication">,
) {
  const { showToast } = useToast();
  const lastSendNotice = useRef<string | null>(null);
  const lastSentNotice = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const notice = state.unboundSendNotice;
    if (!notice || lastSendNotice.current === notice.id) return;
    lastSendNotice.current = notice.id;
    showToast({
      id: "unbound-application-send",
      title: "This page is not linked to an application",
      description:
        "After the site confirms receipt, record which application you sent.",
      duration: 15_000,
      ...(props.onRecordSend
        ? {
            action: {
              label: "Record it in Applications",
              onClick: () => {
                void bridge?.command({ type: "minimize" });
                props.onRecordSend?.();
              },
            },
          }
        : {}),
    });
  }, [state.unboundSendNotice, showToast, props.onRecordSend, bridge]);
  // Main closes the sent form's tab and hides the peek when it was the last.
  useEffect(() => {
    if (state.revision === 0) return;
    const notice = state.sentNotice ?? null;
    // A notice already standing in the first state this window reads is old news.
    if (lastSentNotice.current === undefined) {
      lastSentNotice.current = notice?.id ?? null;
      return;
    }
    if (!notice || lastSentNotice.current === notice.id) return;
    lastSentNotice.current = notice.id;
    showToast({
      id: "application-sent",
      title: `Sent: ${notice.title}${notice.company ? ` at ${notice.company}` : ""}`,
      description: "Moved to Applied.",
      tone: "success",
      duration: 10_000,
      ...(props.onOpenApplication
        ? {
            action: {
              label: "Open in Applications",
              onClick: () => {
                void bridge?.command({ type: "minimize" });
                props.onOpenApplication?.(notice.jobId);
              },
            },
          }
        : {}),
    });
  }, [
    state.sentNotice,
    state.revision,
    showToast,
    props.onOpenApplication,
    bridge,
  ]);
}

export function useRestoredSiteNotice(
  state: DesktopBrowserState,
  shown: boolean,
) {
  const { showToast } = useToast();
  const lastSourceAccess = useRef<string | null | undefined>(undefined);
  // App toasts wait behind a modal. A person working in another tab
  // should see the result here without losing that tab's own controls.
  const [restored, setRestored] =
    useState<DesktopBrowserState["sourceAccessNotice"]>(null);
  useEffect(() => {
    if (state.revision === 0) return;
    const notice = state.sourceAccessNotice;
    const previous = lastSourceAccess.current;
    lastSourceAccess.current = notice?.id ?? null;
    if (notice && previous !== undefined && previous !== notice.id)
      setRestored(notice);
  }, [state.sourceAccessNotice, state.revision]);
  useEffect(() => {
    if (!restored) return;
    if (shown) {
      const timer = setTimeout(() => setRestored(null), 6000);
      return () => clearTimeout(timer);
    }
    showToast({
      id: "source-access-restored",
      title: `Nestor can read ${restored.site} again`,
      description: "Sign-in cleared from Needs you.",
      tone: "success",
    });
    setRestored(null);
  }, [restored, shown, showToast]);
  return { restored, setRestored };
}
