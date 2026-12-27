import {
  BrowserWindow,
  type WebContents,
  screen,
  systemPreferences,
} from "electron";

/** What the setting asks for each window. One it doesn't know is not hidden. */
const chosen = new WeakMap<BrowserWindow, boolean>();
/** Pictures of a whole display being read now. Nestor must not be in them. */
let reads = 0;
/** Hidden windows that must be seen now, on their way to or from full screen. */
const inView = new WeakSet<BrowserWindow>();

function apply(window: BrowserWindow) {
  if (window.isDestroyed()) return;
  const hidden = chosen.get(window) === true && !inView.has(window);
  window.setContentProtection(reads > 0 || hidden);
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

/** Never during a call: then the window vanishes for a moment rather than being seen. */
function showForChange(window: BrowserWindow, on: boolean) {
  if (inView.has(window) === on) return;
  if (on) inView.add(window);
  else inView.delete(window);
  apply(window);
}

/** A call began: what was in view for a change isn't any more. */
export function hideChanges() {
  mainWindows.forEach((window) => showForChange(window, false));
}

/** The main window is hidden only while it shows Live Assistant, from the moment it opens that page. */
export function followWorkspace(window: BrowserWindow, inCall: () => boolean) {
  const follow = () => followPage(window);
  mainWindows.add(window);
  window.webContents.on("did-navigate", follow);
  window.webContents.on("did-navigate-in-page", follow);
  window.once("closed", () => mainWindows.delete(window));
  if (process.platform === "darwin")
    followFullScreenChange(window, (on) =>
      showForChange(window, on && !inCall()),
    );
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

/** The red, yellow and green buttons, with the room around them. */
const BUTTONS = { width: 88, height: 48 };
/** A pointer that stays there doesn't keep the window in view. */
const POINTER_MS = 3_000;
/** macOS says nothing when the change fails. */
const CHANGE_MS = 2_000;

function pointerOnButtons(window: BrowserWindow) {
  const pointer = screen.getCursorScreenPoint();
  const { x, y } = window.getBounds();
  // In full screen the buttons come down from the edge of the screen.
  const top = window.isFullScreen()
    ? screen.getDisplayNearestPoint(pointer).bounds.y
    : y;
  return (
    pointer.x >= x &&
    pointer.x < x + BUTTONS.width &&
    pointer.y >= top &&
    pointer.y < y + BUTTONS.height
  );
}

/**
 * macOS animates the way to and from full screen with pictures of the window,
 * and gets none of one hidden from screen shares: it vanished, and came back on
 * another desktop. So `show(true)` asks for it to be seen during the change.
 * The first picture is taken before macOS says that a change begins, so the
 * window is shown once the pointer is at its buttons. A change by menu or
 * keyboard comes without that notice: it lacks the first picture only.
 */
function followFullScreenChange(
  window: BrowserWindow,
  show: (on: boolean) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changing = false;
  let near = false;
  const showFor = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => show(false), ms);
    show(true);
  };
  const hide = () => {
    clearTimeout(timer);
    show(false);
  };
  const begins = () => {
    changing = true;
    showFor(CHANGE_MS);
  };
  const ended = () => {
    changing = false;
    hide();
  };
  const pointerMoved = () => {
    if (changing || window.isDestroyed()) return;
    const was = near;
    near = pointerOnButtons(window);
    if (near && !was) showFor(POINTER_MS);
    if (was && !near) hide();
  };
  const ids = Object.entries({
    WillEnterFullScreen: begins,
    WillExitFullScreen: begins,
    DidEnterFullScreen: ended,
    DidExitFullScreen: ended,
    // After every event the app gets, a moved pointer among them.
    DidUpdate: pointerMoved,
  }).map(([name, react]) =>
    systemPreferences.subscribeLocalNotification(
      `NSWindow${name}Notification`,
      react,
    ),
  );
  window.once("closed", () => {
    clearTimeout(timer);
    for (const id of ids) systemPreferences.unsubscribeLocalNotification(id);
  });
}
