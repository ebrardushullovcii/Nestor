import { BrowserWindow } from "electron";

/** What the setting asks for each window. One it doesn't know is not hidden. */
const chosen = new WeakMap<BrowserWindow, boolean>();
/** Pictures of a whole display being read now. Nestor must not be in them. */
let reads = 0;

function apply(window: BrowserWindow) {
  if (window.isDestroyed()) return;
  window.setContentProtection(reads > 0 || chosen.get(window) === true);
}

/** Whether a screen share may show this window. The only way to decide it. */
export function hideFromShare(window: BrowserWindow, hidden: boolean) {
  chosen.set(window, hidden);
  apply(window);
}

/**
 * Hides all of Nestor for as long as `read` runs. After the last one, each
 * window is as the setting wants it then, not as it was before. A read that
 * never ends keeps them hidden: too much is better than too little.
 */
export async function hiddenWhile<T>(read: () => Promise<T>): Promise<T> {
  reads += 1;
  BrowserWindow.getAllWindows().forEach(apply);
  try {
    return await read();
  } finally {
    reads -= 1;
    if (reads === 0) BrowserWindow.getAllWindows().forEach(apply);
  }
}
