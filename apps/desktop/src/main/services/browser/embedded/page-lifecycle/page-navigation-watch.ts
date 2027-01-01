import { getSiteIconCache, refreshSiteIcon } from "../site-icon-cache";
import { isBrowserNavigationAllowed } from "./browser-navigation";
import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import { requestAttention } from "../window/attention";
import { getSession } from "../session";
import { schedulePreparedFormSyncForTab } from "../application-forms/prepared-form-saves";

/** Keeps a tab's title, icon and address right, and refuses addresses the browser may not open. */
export function watchPageNavigation(
  state: BrowserState,
  page: BrowserPage,
  update: () => void,
): void {
  page.contents.on("page-title-updated", update);
  // The site's own icon, for its tab and wherever the app lists the site:
  // only from the page's own origin, cached in main (site-icon-cache.ts).
  page.contents.on("page-favicon-updated", (_event, favicons) => {
    if (page.contents.isDestroyed()) return;
    const pageUrl = page.contents.getURL();
    const browserSession = getSession(state);
    void getSiteIconCache()
      .then((cache) =>
        refreshSiteIcon(cache, pageUrl, favicons, (url, init) =>
          browserSession.fetch(url, init),
        ),
      )
      .catch(() => undefined);
  });
  page.contents.on("did-navigate", (_event, url) => {
    state.passwordManager?.navigation(page.id, url);
    update();
  });
  page.contents.on("did-navigate-in-page", () => {
    update();
    schedulePreparedFormSyncForTab(state, page.id);
  });
  page.contents.on("will-navigate", (event, target) => {
    if (!isBrowserNavigationAllowed(target)) event.preventDefault();
  });
  page.contents.on("will-redirect", (event, target) => {
    if (!isBrowserNavigationAllowed(target)) event.preventDefault();
  });
  page.contents.on("will-frame-navigate", (event) => {
    if (
      event.url &&
      !isBrowserNavigationAllowed(event.url) &&
      event.url !== "about:srcdoc"
    )
      event.preventDefault();
  });
  page.contents.on(
    "did-fail-load",
    (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !state.closing) {
        requestAttention(
          state,
          {
            kind: "error",
            pageUnavailable: true,
            title: "This page couldn’t load",
            detail:
              "Check your connection or try reloading. You can enter another website above.",
          },
          page.id,
        );
      }
    },
  );
  page.contents.on("render-process-gone", () => {
    if (!state.closing)
      requestAttention(
        state,
        {
          kind: "error",
          pageUnavailable: true,
          title: "This browser tab stopped",
          detail:
            "Reload the page to continue. Your saved sign-ins are still kept.",
        },
        page.id,
      );
  });
}
