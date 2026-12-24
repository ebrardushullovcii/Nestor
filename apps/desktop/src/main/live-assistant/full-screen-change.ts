import { type BrowserWindow, screen, systemPreferences } from "electron";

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
export function followFullScreenChange(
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
