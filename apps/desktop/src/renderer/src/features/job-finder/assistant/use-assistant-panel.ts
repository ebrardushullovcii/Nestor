import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { useAssistant } from "../shared/tools/assistant-provider";
import { ASSISTANT_NARROW_CONTENT_MIN_WIDTH } from "./use-assistant-side-menu-collapse";

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function useAssistantPanel(
  assistant: ReturnType<typeof useAssistant>,
  contentWidth: number,
  closeMenus: () => void,
) {
  const open = assistant?.open ?? false;
  const width = assistant?.width ?? 400;
  const narrow = contentWidth - width < ASSISTANT_NARROW_CONTENT_MIN_WIDTH;
  const showPanel = open && (!narrow || assistant?.narrowView === "chat");
  // Undocking mirrors docking: the panel stays drawn (inert) and slides out
  // over --duration-base while the page takes its width back on the same
  // timing, instead of vanishing and leaving an empty strip.
  const [leaving, setLeaving] = useState(false);
  const [lastShown, setLastShown] = useState(showPanel);
  if (lastShown !== showPanel) {
    setLastShown(showPanel);
    // Reduced motion jumps straight to the end: no frame with the panel
    // still drawn beside the widened page.
    setLeaving(!showPanel && !narrow && !prefersReducedMotion());
  }
  useEffect(() => {
    if (!leaving) return undefined;
    // The animation's end clears it; this is the fallback.
    const timer = window.setTimeout(() => setLeaving(false), 400);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  useEffect(() => {
    if (!showPanel) closeMenus();
  }, [showPanel]);
  // Closing the panel from inside it (its ×, Escape) takes the focused
  // control away with it. The page gets the first say: a list whose detail
  // sheet goes away with the docked panel puts focus back on its open row.
  // Otherwise focus goes to the header button that opens the assistant
  // again, never to the page body.
  const asideRef = useRef<HTMLElement>(null);
  const panelShown = useRef(showPanel);
  useLayoutEffect(() => {
    const was = panelShown.current;
    panelShown.current = showPanel;
    if (!was || showPanel) return undefined;
    const focused = document.activeElement;
    const inPanel =
      focused instanceof HTMLElement && asideRef.current?.contains(focused);
    if (inPanel) focused.blur();
    if (!inPanel && focused !== null && focused !== document.body)
      return undefined;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body)
        return;
      document
        .querySelector<HTMLElement>("[data-assistant-toggle]")
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [showPanel]);

  return { open, width, narrow, showPanel, leaving, setLeaving, asideRef };
}
export function useReservedAssistantWidth({
  open,
  narrow,
  width,
}: ReturnType<typeof useAssistantPanel>) {
  // Reserve the sidebar's width so the page (and the browser beside it)
  // shrinks instead of being covered. Before paint, in the same frame the
  // panel appears or goes: after paint, one frame drew the page at full
  // width under the panel and then re-wrapped it (docking read as a snap
  // and a stepped reflow).
  useLayoutEffect(() => {
    const reserved = open && !narrow ? width : 0;
    document.documentElement.style.setProperty(
      "--assistant-sidebar-reserved",
      `${reserved}px`,
    );
    document.documentElement.dataset.assistantSidebar = open
      ? narrow
        ? "narrow"
        : "docked"
      : "closed";
    return () => {
      document.documentElement.style.setProperty(
        "--assistant-sidebar-reserved",
        "0px",
      );
      document.documentElement.dataset.assistantSidebar = "closed";
    };
  }, [open, narrow, width]);
}
