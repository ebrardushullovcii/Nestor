import type { AttachedPage } from "./protocol";

export const WAIT_FOR_PAINT =
  "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))";

/** Coalesce hidden-view compositor frame subscriptions across sequential input steps. */
const INPUT_PAINT_HOLD_MS = 150;

export function acquirePaintSubscription(target: AttachedPage): boolean {
  const contents = target.page.contents;
  const canSubscribe =
    !contents.isDestroyed() &&
    typeof contents.beginFrameSubscription === "function" &&
    typeof contents.endFrameSubscription === "function";
  if (!canSubscribe) return false;
  target.paintSubscriptions = (target.paintSubscriptions ?? 0) + 1;
  if (target.paintSubscriptions === 1) {
    try {
      contents.beginFrameSubscription(true, () => undefined);
    } catch {
      target.paintSubscriptions = 0;
      return false;
    }
  }
  return true;
}

export function releasePaintSubscription(target: AttachedPage): void {
  if ((target.paintSubscriptions ?? 0) <= 0) return;
  target.paintSubscriptions = (target.paintSubscriptions ?? 1) - 1;
  const contents = target.page.contents;
  if (target.paintSubscriptions === 0 && !contents.isDestroyed()) {
    try {
      contents.endFrameSubscription();
    } catch {
      /* A destroyed or detached webContents has no active subscription. */
    }
  }
}

/**
 * Keep the hidden WebContentsView compositor (and any cross-origin OOPIF
 * subframes) awake for the full duration of a pointer/keyboard burst so
 * sequential mouseMoved/mousePressed/mouseReleased steps do not fall back to
 * ~1 Hz background throttling between CDP commands.
 */
export function acquireInputPaintHold(target: AttachedPage): boolean {
  delete target.inputPaintUntil;
  if (target.inputPaintHeld) return true;
  if (!acquirePaintSubscription(target)) return false;
  target.inputPaintHeld = true;
  return true;
}

export function releaseInputPaintHold(target: AttachedPage): void {
  delete target.inputPaintUntil;
  if (target.inputPaintTimer) {
    clearTimeout(target.inputPaintTimer);
    delete target.inputPaintTimer;
  }
  if (!target.inputPaintHeld) return;
  target.inputPaintHeld = false;
  releasePaintSubscription(target);
}

export function scheduleInputPaintRelease(target: AttachedPage): void {
  if (!target.inputPaintHeld) return;
  target.inputPaintUntil = Date.now() + INPUT_PAINT_HOLD_MS;
  if (target.inputPaintTimer) return;
  const arm = (delayMs: number) => {
    target.inputPaintTimer = setTimeout(() => {
      delete target.inputPaintTimer;
      const until = target.inputPaintUntil;
      if (until === undefined) return;
      const remaining = until - Date.now();
      if (remaining > 0) {
        arm(remaining);
        return;
      }
      delete target.inputPaintUntil;
      releaseInputPaintHold(target);
    }, delayMs);
    target.inputPaintTimer.unref?.();
  };
  arm(INPUT_PAINT_HOLD_MS);
}

/**
 * Hidden WebContentsViews throttle requestAnimationFrame to ~1 Hz while no
 * capturer is attached. Subscribing briefly for the paint wait wakes the
 * compositor without showing the view, disabling background throttling, or
 * keeping the page active afterwards.
 */
export async function waitForPaintFrame(
  target: AttachedPage,
  wait: () => Promise<unknown>,
): Promise<unknown> {
  const subscribed = acquirePaintSubscription(target);
  try {
    return await wait();
  } finally {
    if (subscribed) releasePaintSubscription(target);
  }
}

/** Drops every paint request of a page that is leaving. */
export function endInputPaint(target: AttachedPage): void {
  if (target.inputPaintTimer) {
    clearTimeout(target.inputPaintTimer);
    delete target.inputPaintTimer;
  }
  target.inputPaintHeld = false;
  const { contents } = target.page;
  if (contents.isDestroyed() || (target.paintSubscriptions ?? 0) <= 0) return;
  target.paintSubscriptions = 0;
  try {
    contents.endFrameSubscription?.();
  } catch {
    /* Best-effort frame subscription cleanup on dispose. */
  }
}
