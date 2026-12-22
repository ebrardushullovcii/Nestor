import { frameMessage, type FrameRequest } from "./frame-image";
import type { FromOffscreen } from "./types";

// Chrome allows two of these pictures a second.
const GAP_MS = 520;
let last = 0;
let queue: Promise<unknown> = Promise.resolve();
/** Tab switches per window, so a switch during the picture is noticed. */
const switches = new Map<number, number>();

export function countSwitches(windowId: number) {
  switches.set(windowId, (switches.get(windowId) ?? 0) + 1);
}

async function photograph(
  tabId: number,
  request: FrameRequest,
): Promise<FromOffscreen> {
  const { id } = request;
  const away = { type: "failed", id, reason: "not-showing" } as const;
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  const { active, windowId } = await chrome.tabs.get(tabId);
  if (!active) return away;
  const before = switches.get(windowId);
  last = Date.now();
  const picture = await chrome.tabs.captureVisibleTab(windowId, {
    format: "jpeg",
    quality: 92,
  });
  // Never the tab that took its place.
  const after = await chrome.tabs.get(tabId);
  if (
    !after.active ||
    after.windowId !== windowId ||
    switches.get(windowId) !== before
  )
    return away;
  const bitmap = await createImageBitmap(await (await fetch(picture)).blob());
  try {
    return await frameMessage(bitmap, bitmap, request);
  } finally {
    bitmap.close();
  }
}

/**
 * The meeting tab while it is the one showing in its window. Works with
 * Chrome covered, minimized or on another desktop, and needs no toolbar click.
 */
export function visibleFrame(
  tabId: number,
  request: FrameRequest,
): Promise<FromOffscreen> {
  const task = queue.then(() => photograph(tabId, request));
  queue = task.catch(() => undefined);
  return task;
}
