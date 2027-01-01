import { randomUUID } from "node:crypto";
import { nativeImage } from "electron";
import type { Page } from "playwright";
import type { BrowserState } from "../embedded-browser-state";
import { getOpenBrowser } from "../connection";

/** Which tab an automation page is, told by the connection itself. */
export async function identifyAutomationPage(
  state: BrowserState,
  page: {
    evaluate: (
      fn: (token: string) => string,
      token: string,
    ) => Promise<unknown>;
  },
): Promise<string | null> {
  const bridge = state.bridge;
  if (!bridge) return null;
  const token = `nestor-identify-${randomUUID()}`;
  const landed = bridge.waitForToken(token, 3_000);
  void page.evaluate((value) => value, token).catch(() => undefined);
  return landed;
}

function lookupAutomationPageTabId(
  state: BrowserState,
  page: Page,
): Promise<string | null> {
  let identity = state.automationPageTabIds.get(page);
  if (!identity) {
    const lookup = identifyAutomationPage(state, page)
      .catch(() => null)
      .then((id) => {
        if (id === null && state.automationPageTabIds.get(page) === lookup)
          state.automationPageTabIds.delete(page);
        return id;
      });
    identity = lookup;
    state.automationPageTabIds.set(page, lookup);
  }
  return identity;
}

/** Read-only native capture of the exact Playwright-owned tab. No animation-frame or focus wait. */
export async function capturePageForTrace(
  state: BrowserState,
  automationPage: Page,
  input: {
    masks: { x: number; y: number; width: number; height: number }[];
    viewport: { width: number; height: number };
    clip?: { x: number; y: number; width: number; height: number };
  },
): Promise<Uint8Array> {
  const id = await lookupAutomationPageTabId(state, automationPage);
  const page = id ? state.pageMap.get(id) : null;
  if (!page || page.contents.isDestroyed())
    throw new Error("The traced application tab is unavailable.");
  let image = await page.contents.capturePage(undefined, {
    stayHidden: true,
  });
  if (image.isEmpty())
    throw new Error("The traced application tab produced no image.");
  if (input.masks.length) {
    const size = image.getSize();
    const bitmap = image.toBitmap();
    const sx = size.width / input.viewport.width,
      sy = size.height / input.viewport.height;
    for (const box of input.masks) {
      for (
        let y = Math.max(0, Math.floor(box.y * sy));
        y < Math.min(size.height, Math.ceil((box.y + box.height) * sy));
        y++
      ) {
        const left = Math.max(0, Math.min(size.width, Math.floor(box.x * sx)));
        const right = Math.max(
          left,
          Math.min(size.width, Math.ceil((box.x + box.width) * sx)),
        );
        bitmap.fill(
          0,
          (y * size.width + left) * 4,
          (y * size.width + right) * 4,
        );
      }
    }
    image = nativeImage.createFromBitmap(bitmap, size);
  }
  // Return one image pixel per viewport CSS pixel, independent of display DPI.
  image = image.resize(input.viewport);
  if (input.clip) image = image.crop(input.clip);
  return image.toPNG();
}

export async function ownedApplicationPage(
  state: BrowserState,
  owner: string,
): Promise<{ page: Page | null } | null> {
  const live = [...(state.ownedTabs.get(owner) ?? [])].flatMap((id) => {
    const page = state.pageMap.get(id);
    return page && !page.contents.isDestroyed() ? [page] : [];
  });
  if (!live.length) return null;
  const ownIds = new Set(live.map((page) => page.id));
  const roots = live.filter(
    (page) => !page.openerId || !ownIds.has(page.openerId),
  );
  const root = roots.length === 1 ? roots[0] : undefined;
  if (
    !root ||
    (!state.lentTabs.has(root.id) &&
      (state.heldTabs.has(root.id) ||
        state.parkedTabs.has(root.id) ||
        state.personTabs.has(root.id)))
  )
    return { page: null };
  const deadline = Date.now() + 5_000;
  const withinDeadline = async <T>(work: Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<null>((resolve) => {
          timer = setTimeout(
            () => resolve(null),
            Math.max(0, deadline - Date.now()),
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const browser = await withinDeadline(getOpenBrowser(state));
  if (!browser) return { page: null };
  do {
    if (
      !state.ownedTabs.get(owner)?.has(root.id) ||
      root.contents.isDestroyed()
    )
      return { page: null };
    if (
      !state.lentTabs.has(root.id) &&
      (state.heldTabs.has(root.id) ||
        state.parkedTabs.has(root.id) ||
        state.personTabs.has(root.id))
    )
      return { page: null };
    const candidates = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter((page) => !page.isClosed());
    const page = await withinDeadline(
      new Promise<Page | null>((resolve) => {
        if (!candidates.length) {
          resolve(null);
          return;
        }
        let remaining = candidates.length;
        let settled = false;
        for (const candidate of candidates) {
          void lookupAutomationPageTabId(state, candidate).then((id) => {
            if (settled) return;
            if (id === root.id) {
              settled = true;
              resolve(candidate);
              return;
            }
            remaining -= 1;
            if (remaining === 0) {
              settled = true;
              resolve(null);
            }
          });
        }
      }),
    );
    if (page && !page.isClosed()) return { page };
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))),
    );
  } while (Date.now() < deadline);
  return { page: null };
}
