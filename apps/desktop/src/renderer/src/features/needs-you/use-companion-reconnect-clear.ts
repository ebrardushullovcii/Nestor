import { useEffect, type Dispatch, type SetStateAction } from "react";

/** The companion relay's own error when the pinned browser is offline. */
const BROWSER_RECONNECT_ERROR = /Reconnect your selected browser/i;

/**
 * Needs you stays mounted across tab switches. When a view shows the browser
 * reconnect error and the person reconnects Chrome (in Settings or the
 * extension), the stale error clears as soon as the pinned browser comes
 * online, in the Workbench, All items and source handoffs alike. A newer
 * message set meanwhile is left alone.
 */
export function useClearBrowserReconnectError(
  message: string | null,
  setMessage: Dispatch<SetStateAction<string | null>>,
): void {
  const stale = message !== null && BROWSER_RECONNECT_ERROR.test(message);
  useEffect(() => {
    if (!stale || message === null) return;
    const companion = window.nestor?.browser?.companion;
    if (!companion) return;
    let alive = true;
    const clearIfOnline = (next: { pinnedBrowserOnline?: boolean }) => {
      if (alive && next.pinnedBrowserOnline)
        setMessage((current) => (current === message ? null : current));
    };
    void companion.getStatus().then(clearIfOnline, () => undefined);
    const stop = companion.onStatusChanged(clearIfOnline);
    return () => {
      alive = false;
      stop();
    };
  }, [stale, message, setMessage]);
}
