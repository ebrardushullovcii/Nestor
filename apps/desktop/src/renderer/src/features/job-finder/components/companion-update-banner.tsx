import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  BrowserCompanionBridge,
  CompanionPairedBrowser,
  CompanionStatus,
  ExternalBrowserFamily,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { afterFirstScreen } from "../lib/after-first-screen";
import { JOB_FINDER_ROUTE_PATHS } from "../lib/job-finder-route-hrefs";

const DISMISSED_STORAGE_KEY = "nestor.companion-update-banner-dismissed-v1";

const BROWSER_LABEL: Record<ExternalBrowserFamily, string> = {
  chrome: "Chrome",
  edge: "Edge",
  brave: "Brave",
  helium: "Helium",
  arc: "Arc",
  vivaldi: "Vivaldi",
  chromium: "Chromium",
};

/** The companion calls this build has; screens and tests may have none. */
function companionBridge(): Partial<BrowserCompanionBridge> | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Partial<Window>).nestor?.browser?.companion;
}

function needsReload(browser: CompanionPairedBrowser): boolean {
  return Boolean(browser.updateRequired) || !browser.protocolCompatible;
}

function readDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function storeDismissed(dismissed: boolean) {
  try {
    if (dismissed) window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, "1");
    else window.sessionStorage.removeItem(DISMISSED_STORAGE_KEY);
  } catch {
    // The in-memory dismissal still holds for this window.
  }
}

/**
 * Says, on every Job Finder screen, that the Nestor Companion extension in
 * a connected browser is older than this app and needs a reload. Dismissed,
 * it stays away for this session until every browser runs the current
 * version; a later mismatch shows it again.
 */
export function CompanionUpdateBanner() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<CompanionStatus | null>(null);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);

  useEffect(() => {
    const bridge = companionBridge();
    let alive = true;
    let unsubscribe: (() => void) | undefined;
    try {
      if (typeof bridge?.onStatusChanged === "function") {
        unsubscribe = bridge.onStatusChanged((next) => {
          if (alive) setStatus(next);
        });
      }
    } catch {
      // Stay hidden when the desktop bridge is unavailable.
    }
    // Reading the status can wait until the first screen is usable.
    afterFirstScreen(() => {
      if (!alive || typeof bridge?.getStatus !== "function") return;
      try {
        bridge.getStatus().then(
          (next) => {
            if (alive) setStatus(next);
          },
          () => undefined,
        );
      } catch {
        // Stay hidden when the desktop bridge is unavailable.
      }
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, []);

  const paired = status?.pairedBrowsers ?? [];
  const outdated = paired.find(
    (browser) => browser.connected && needsReload(browser),
  );
  const allCurrent = status !== null && !paired.some(needsReload);

  useEffect(() => {
    if (!allCurrent) return;
    setOpenFailed(false);
    if (!dismissed) return;
    storeDismissed(false);
    setDismissed(false);
  }, [allCurrent, dismissed]);

  if (!outdated || dismissed) return null;

  const browserLabel = outdated.browserFamily
    ? BROWSER_LABEL[outdated.browserFamily]
    : "Chrome";

  async function openExtensions(browserId: string) {
    const bridge = companionBridge();
    setOpenFailed(false);
    if (typeof bridge?.launchProfile !== "function") {
      setOpenFailed(true);
      return;
    }
    setOpening(true);
    try {
      const result = await bridge.launchProfile({
        browserId,
        openExtensionsPage: true,
      });
      if (!result.launched) setOpenFailed(true);
    } catch {
      setOpenFailed(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <div
      aria-live="polite"
      className="mb-3 flex flex-col gap-3 rounded-(--radius-panel) border border-(--warning-border) bg-(--warning-surface) px-5 py-3 text-(--warning-text) sm:flex-row sm:items-center sm:justify-between"
      data-companion-update-banner
      role="status"
    >
      <div className="grid min-w-0 gap-1">
        <p className="text-sm font-medium">
          Nestor Companion in {browserLabel} is out of date — reload it in{" "}
          {browserLabel} so handoffs and manual submits work properly.
        </p>
        {openFailed ? (
          <p className="text-xs">
            Couldn’t open {browserLabel}. Open its extensions page yourself and
            click Reload on Nestor Companion.
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <Button
          className="text-xs font-medium normal-case tracking-normal"
          disabled={opening}
          onClick={() => void openExtensions(outdated.id)}
          size="sm"
          type="button"
          variant="outline"
        >
          Open extensions
        </Button>
        <Button
          className="text-xs font-medium normal-case tracking-normal"
          onClick={() => {
            void navigate(
              `${JOB_FINDER_ROUTE_PATHS.settings}#settings-app-device`,
            );
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          Settings
        </Button>
        <Button
          aria-label="Dismiss the Nestor Companion update message"
          className="text-xs font-medium normal-case tracking-normal"
          onClick={() => {
            storeDismissed(true);
            setDismissed(true);
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
