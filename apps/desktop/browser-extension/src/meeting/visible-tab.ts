import { frameMessage, type FrameRequest } from "./frame-image";
import type { FromOffscreen, MeetingSession, ToDesktop } from "./types";

// Chrome allows two of these pictures a second.
const GAP_MS = 520;
/** Long enough for a busy meeting page to draw two frames. */
const DRAWN_MS = 600;
/** A shared screen that is this old may have changed since. */
const SHARED_MS = 5000;
let last = 0;
let queue: Promise<unknown> = Promise.resolve();
/** Tab switches per window, so a switch during the picture is noticed. */
const switches = new Map<number, number>();

export function countSwitches(windowId: number) {
  switches.set(windowId, (switches.get(windowId) ?? 0) + 1);
}

const inPage = (current: MeetingSession) => ({
  tabId: current.tabId,
  documentIds: [current.documentId!],
});

/**
 * Chrome stops drawing a page behind another window, on another desktop or
 * minimized, and then hands out its last picture without an error.
 */
async function drawn(current: MeetingSession) {
  const [answer] = await chrome.scripting.executeScript({
    target: inPage(current),
    args: [DRAWN_MS],
    func: (limit) =>
      document.visibilityState !== "hidden" &&
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), limit);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer);
            resolve(true);
          }),
        );
      }),
  });
  return answer?.result === true;
}

async function fromShare(current: MeetingSession, request?: FrameRequest) {
  const [answer] = await chrome.scripting.executeScript({
    target: inPage(current),
    args: [request ?? null],
    func: (request) => globalThis.nestorSharedFrame?.(request ?? undefined),
  });
  if (answer?.result) current.sharedAt = Date.now();
  return answer?.result;
}

/** Whether a picture would work now, and of what. */
export async function sight(
  current: MeetingSession,
): Promise<Extract<ToDesktop, { type: "showing" }>> {
  const { active } = await chrome.tabs.get(current.tabId);
  if (active && (await drawn(current)))
    return { type: "showing", showing: true };
  const shared =
    (await fromShare(current)) ||
    Date.now() - (current.sharedAt ?? 0) < SHARED_MS;
  if (shared) return { type: "showing", showing: true, sharedOnly: true };
  return { type: "showing", showing: false, ...(active && { covered: true }) };
}

async function photograph(
  current: MeetingSession,
  request: FrameRequest,
): Promise<FromOffscreen> {
  const { id } = request;
  const { tabId } = current;
  const { active, windowId } = await chrome.tabs.get(tabId);
  if (!active || !(await drawn(current))) {
    const shared = await fromShare(current, { ...request, crop: undefined });
    if (shared && shared !== true) return shared;
    return { type: "failed", id, reason: active ? "covered" : "not-showing" };
  }
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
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
    return { type: "failed", id, reason: "not-showing" };
  const bitmap = await createImageBitmap(await (await fetch(picture)).blob());
  try {
    return await frameMessage(bitmap, bitmap, request);
  } finally {
    bitmap.close();
  }
}

/**
 * The meeting tab while Chrome draws it, else the shared screen's own video.
 * Needs no toolbar click.
 */
export function visibleFrame(
  current: MeetingSession,
  request: FrameRequest,
): Promise<FromOffscreen> {
  const task = queue.then(() => photograph(current, request));
  queue = task.catch(() => undefined);
  return task;
}
