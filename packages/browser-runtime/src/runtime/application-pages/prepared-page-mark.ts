import { withBrowserReadLiveness } from "../../page/browser-read-liveness";
import type { Page } from "playwright";
import type { RuntimeState } from "../playwright-runtime-state";

// Every prepared page carries its own binding key (a window variable and
// the tab's sessionStorage, which survives same-origin navigation). A
// takeover or pause drops the automation connection, and every Page handle
// with it, while the tab itself stays open on the filled form; the key the
// tab carries finds that exact tab again. No URL is ever compared.
const PREPARED_PAGE_MARK = "__nestorPreparedApplication";

export async function markPreparedPage(
  runtime: RuntimeState,
  key: string,
  page: Page,
): Promise<void> {
  if (typeof page.evaluate !== "function") return;
  await page
    .evaluate(
      ({ mark, value }) => {
        (window as unknown as Record<string, unknown>)[mark] = value;
        try {
          window.sessionStorage.setItem(mark, value);
        } catch {
          // Storage can be unavailable on some pages; the variable stays.
        }
      },
      { mark: PREPARED_PAGE_MARK, value: key },
    )
    .catch(() => undefined);
}

export async function readPreparedPageMark(
  runtime: RuntimeState,
  page: Page,
  signal?: AbortSignal,
): Promise<string | null> {
  if (typeof page.evaluate !== "function") return null;
  return withBrowserReadLiveness(
    page,
    () =>
      page.evaluate((mark) => {
        const value = (window as unknown as Record<string, unknown>)[mark];
        if (typeof value === "string") return value;
        try {
          return window.sessionStorage.getItem(mark);
        } catch {
          return null;
        }
      }, PREPARED_PAGE_MARK),
    signal,
  ).catch(() => null);
}
