import type { Page, Frame } from "playwright";
import { withPageConnectionLiveness } from "./browser-navigation";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A navigating page is responding. Read its new document without replaying the action. */
export async function withBrowserReadLiveness<T>(
  page: Page,
  read: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return withPageConnectionLiveness(
    page,
    async (connection) => {
      let navigated = false;
      for (;;) {
        connection.throwIfAborted();
        if (page.isClosed?.())
          throw new Error("The browser page closed during the read.");
        let changed = false;
        let navigate!: () => void, rejectClosed!: (error: Error) => void;
        const moved = new Promise<{ moved: true }>((resolve) => {
          navigate = () => resolve({ moved: true });
        });
        const closed = new Promise<never>((_, reject) => {
          rejectClosed = reject;
        });
        const onNavigation = (frame: Frame) => {
          if (!frame || frame === page.mainFrame()) {
            navigated = true;
            changed = true;
            navigate();
          }
        };
        const onClose = () =>
          rejectClosed(new Error("The browser page closed during the read."));
        page.on?.("framenavigated", onNavigation);
        page.on?.("close", onClose);
        try {
          const result = await Promise.race([
            Promise.resolve()
              .then(read)
              .then((value) => ({ value })),
            moved,
            closed,
          ]);
          if ("value" in result) {
            const value = result.value;
            return navigated && isPlainObject(value)
              ? ({
                  ...value,
                  navigationNote: `The page navigated to ${page.url()}.`,
                } as T)
              : value;
          }
        } catch (error) {
          if (
            !changed &&
            !(
              error instanceof Error &&
              /execution context was destroyed|cannot find context|frame was detached/iu.test(
                error.message,
              )
            )
          )
            throw error;
        } finally {
          page.off?.("framenavigated", onNavigation);
          page.off?.("close", onClose);
        }
        navigated = true;
        await page.waitForLoadState("domcontentloaded", { timeout: 0 });
      }
    },
    signal,
  );
}
