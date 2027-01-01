import { app, dialog, session, type Session } from "electron";
import path from "node:path";
import { alignClientHintHeaders } from "../identity/browser-identity";
import type { SiteIconCache } from "./site-icon-cache";
import { browserUserAgent } from "./page-lifecycle/browser-navigation";
import type { BrowserState } from "./embedded-browser-state";
import { requestAttention } from "./window/attention";
import { passwords } from "./password-access";

const EMBEDDED_BROWSER_PARTITION = "persist:nestor-browser";

/** Tells the app window when a site's icon lands in the cache. Once. */
export function watchSiteIcons(
  state: BrowserState,
  cache: SiteIconCache,
): void {
  if (state.siteIconsWatched) return;
  state.siteIconsWatched = true;
  cache.onChanged(() => {
    if (state.window && !state.window.isDestroyed())
      state.window.webContents.send("browser:site-icons-changed");
  });
}

export function getSession(state: BrowserState): Session {
  if (state.browserSession) return state.browserSession;
  const appName = app.getName();
  const chromeUserAgent = browserUserAgent(app.userAgentFallback, appName);
  const chromeVersion =
    process.versions.chrome ||
    /Chrome\/([\d.]+)/.exec(chromeUserAgent)?.[1] ||
    "";
  // Popups adopt Chromium-created contents whose first navigation ignores
  // per-contents overrides (Electron sets them without override_in_new_tabs),
  // so the process default presents the same Chrome identity (ADR 0017).
  app.userAgentFallback = chromeUserAgent;
  const browserSession = session.fromPartition(EMBEDDED_BROWSER_PARTITION);
  passwords(state);
  browserSession.setUserAgent(chromeUserAgent);
  // Present as the Chrome this Chromium is built from: brand headers here,
  // the in-page brand list and window.chrome shape through a bridge-free
  // page preload. Google's sign-in refuses the bare Chromium identity.
  browserSession.registerPreloadScript({
    type: "frame",
    filePath: path.join(__dirname, "../preload/browser-page.cjs"),
  });
  browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({
      requestHeaders: alignClientHintHeaders(
        details.requestHeaders,
        chromeVersion,
        {
          url: details.url,
          method: details.method,
          platform: process.platform,
          appName,
        },
      ),
    });
  });
  browserSession.setPermissionCheckHandler(() => false);
  browserSession.setPermissionRequestHandler(
    (contents, permission, callback) => {
      // Website capabilities are user-owned, independent of agent authority.
      const page = [...state.pageMap.values()].find(
        (item) => item.contents.id === contents?.id,
      );
      // A site asking during a run is declined quietly: the agent never
      // needs device access, and a prompt would stop the run for nothing.
      if (!page || !state.window || state.operations.size > 0) {
        callback(false);
        return;
      }
      if (state.presentation === "minimized") {
        callback(false);
        requestAttention(state, {
          kind: "permission",
          title: "Website permission requested",
          detail:
            "Open the browser and click into the page to review this website’s permission request.",
        });
        return;
      }
      const supported = [
        "media",
        "geolocation",
        "notifications",
        "clipboard-sanitized-write",
      ].includes(permission);
      if (!supported) {
        callback(false);
        return;
      }
      void dialog
        .showMessageBox(state.window, {
          type: "question",
          title: "Website permission",
          message: `${new URL(contents.getURL()).hostname} wants ${permission.replaceAll("-", " ")} access.`,
          detail: "Allow only if you expected this request from the website.",
          buttons: ["Don’t allow", "Allow once"],
          defaultId: 0,
          cancelId: 0,
        })
        .then(
          (result) => callback(result.response === 1),
          () => callback(false),
        );
    },
  );
  browserSession.on("will-download", (event, item, contents) => {
    const owned = [...state.pageMap.values()].some(
      (page) => page.contents.id === contents.id,
    );
    if (
      !owned ||
      state.operations.size > 0 ||
      state.presentation === "minimized"
    ) {
      event.preventDefault();
      requestAttention(state, {
        kind: "user_action",
        title: "A download needs you",
        detail:
          "Open the browser and click the download again to choose where to save it.",
      });
      return;
    }
    // Electron's native save dialog keeps filesystem selection with the user.
    item.setSaveDialogOptions({ title: "Save browser download" });
  });
  // Service workers are ordinary on modern sites. The submit guard covers
  // their requests too, so a worker starting is not a reason to stop.
  state.browserSession = browserSession;
  return browserSession;
}
