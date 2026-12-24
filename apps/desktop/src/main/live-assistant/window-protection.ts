import { BrowserWindow, type WebContents } from "electron";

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
  if (chosen.get(window) === hidden) return;
  chosen.set(window, hidden);
  apply(window);
}

export function isWorkspace(contents: WebContents) {
  if (contents.isDestroyed()) return false;
  const route = URL.parse(contents.getURL())?.hash.split("?")[0];
  return route === "#/live-assistant" || route === "#/live-assistant/";
}

/** The setting. Until it is read, the main window stays hidden on that page. */
let wanted = true;
const mainWindows = new Set<BrowserWindow>();
const followPage = (window: BrowserWindow) =>
  hideFromShare(window, wanted && isWorkspace(window.webContents));

/** The main window is hidden only while it shows Live Assistant, from the moment it opens that page. */
export function followWorkspace(window: BrowserWindow) {
  const follow = () => followPage(window);
  mainWindows.add(window);
  window.webContents.on("did-navigate", follow);
  window.webContents.on("did-navigate-in-page", follow);
  window.once("closed", () => mainWindows.delete(window));
  follow();
}
export function hideWorkspace(hidden: boolean) {
  wanted = hidden;
  mainWindows.forEach(followPage);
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
