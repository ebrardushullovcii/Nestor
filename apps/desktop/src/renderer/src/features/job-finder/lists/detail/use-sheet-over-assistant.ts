import {
  useContext,
  useLayoutEffect,
  useState,
  type CSSProperties,
} from "react";
import { KeptRouteVisibilityContext } from "../../shared/layout/kept-route-visibility";
import { isInHiddenKeptRoute } from "../list-route-visibility";

/** The sheet's distance from the window's right edge when it spans the chat. */
const SHEET_OVER_ASSISTANT_GUTTER = 16;

/**
 * While `enabled` and the assistant is docked, the sheet's box: the layout's
 * own top, left and height, reaching across the chat to the window's right
 * gutter. `<html data-reading-over-assistant>` hides the chat panel under it
 * (styles/globals.css), so nothing behind the sheet takes Tab or a click.
 * The person docking, undocking or reopening the assistant while the sheet
 * is open is a request to see it: the sheet goes back to the main column.
 */
export function useSheetOverAssistant(props: {
  enabled: boolean;
  panelRef: { current: HTMLDivElement | null };
}): CSSProperties | null {
  const { enabled, panelRef } = props;
  const visibility = useContext(KeptRouteVisibilityContext);
  const [box, setBox] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    const html = document.documentElement;
    const root = panelRef.current?.parentElement;
    if (!enabled || !root) {
      setBox(null);
      return undefined;
    }
    let cleanupShown: (() => void) | null = null;
    const stop = () => {
      cleanupShown?.();
      cleanupShown = null;
    };
    const start = () => {
      const docked = () =>
        html.getAttribute("data-assistant-sidebar") === "docked";
      if (!docked()) {
        setBox(null);
        return;
      }
      const measure = () => {
        const rect = root.getBoundingClientRect();
        setBox({
          position: "fixed",
          left: rect.left,
          top: rect.top,
          height: rect.height,
          width: Math.max(
            rect.width,
            window.innerWidth - rect.left - SHEET_OVER_ASSISTANT_GUTTER,
          ),
          zIndex: 30,
        });
      };
      measure();
      html.setAttribute("data-reading-over-assistant", "");
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        html.removeAttribute("data-reading-over-assistant");
        setBox(null);
      };
      const changes = new MutationObserver(release);
      changes.observe(html, {
        attributeFilter: ["data-assistant-sidebar"],
        attributes: true,
      });
      const resize =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => {
              if (!released) measure();
            });
      resize?.observe(root);
      const onResize = () => {
        if (!released) measure();
      };
      window.addEventListener("resize", onResize);
      cleanupShown = () => {
        changes.disconnect();
        resize?.disconnect();
        window.removeEventListener("resize", onResize);
        html.removeAttribute("data-reading-over-assistant");
        setBox(null);
      };
    };
    const syncVisibility = () => {
      if (visibility.isHidden() || isInHiddenKeptRoute(root)) stop();
      else if (!cleanupShown) start();
    };
    syncVisibility();
    const unsubscribe = visibility.subscribe(syncVisibility);
    return () => {
      unsubscribe();
      stop();
    };
  }, [enabled, panelRef, visibility]);
  return box;
}
