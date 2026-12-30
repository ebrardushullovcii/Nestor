import { globalShortcut, screen, type BrowserWindow } from "electron";
import { placeOf, putAt } from "./popup-place";

const NUMBERS = "123456789";
const ARROWS = ["Left", "Right", "Up", "Down"] as const;
type Arrow = (typeof ARROWS)[number];

// Step to the next stop in the requested direction, even after a free drag
// or a jump to the center of a grid with an even number of stops.
function step(
  offset: number,
  direction: 1 | -1,
  {
    travel,
    size,
    vertical,
  }: { travel: number; size: number; vertical: boolean },
) {
  const intervals = Math.min(
    vertical ? 4 : 6,
    Math.max(2, Math.round(travel / (vertical ? size / 2 : size))),
  );
  for (let i = 0; i <= intervals; i++) {
    const index = direction > 0 ? i : intervals - i;
    const stop = Math.round((travel * index) / intervals);
    if ((stop - offset) * direction > 0) return stop;
  }
  return direction > 0 ? travel : 0;
}

function move(window: BrowserWindow, key: number | Arrow) {
  const bounds = placeOf(window);
  const area = screen.getDisplayMatching(bounds).workArea;
  const width = Math.max(0, area.width - bounds.width);
  const height = Math.max(0, area.height - bounds.height);
  const left = bounds.x - area.x;
  const top = bounds.y - area.y;
  let x = Math.max(0, Math.min(left, width));
  let y = Math.max(0, Math.min(top, height));
  if (typeof key === "number") {
    x = Math.round((width * (key % 3)) / 2);
    y = Math.round((height * Math.floor(key / 3)) / 2);
  } else if (key === "Left" || key === "Right") {
    x = step(left, key === "Right" ? 1 : -1, {
      travel: width,
      size: bounds.width,
      vertical: false,
    });
  } else {
    y = step(top, key === "Down" ? 1 : -1, {
      travel: height,
      size: bounds.height,
      vertical: true,
    });
  }
  putAt(window, { ...bounds, x: area.x + x, y: area.y + y });
}

/** Only the explicit move shortcut borrows unmodified keys. Never focus the
 * panel or keep these keys registered for the duration of a call. */
export function popupMove(target: () => BrowserWindow | null) {
  let cancel: (() => void) | undefined;
  function toggle() {
    if (cancel) return cancel();
    const window = target();
    if (!window?.isVisible()) return;
    const held: string[] = [];
    const timer = setTimeout(stop, 2500);
    function stop() {
      if (cancel !== stop) return;
      cancel = undefined;
      clearTimeout(timer);
      window?.off("hide", stop);
      window?.off("closed", stop);
      for (const key of held) globalShortcut.unregister(key);
    }
    cancel = stop;
    window.once("hide", stop);
    window.once("closed", stop);
    function press(key: number | Arrow) {
      if (cancel !== stop) return;
      if (!window || window.isDestroyed() || !window.isVisible()) return stop();
      if (typeof key === "number") stop();
      else timer.refresh();
      move(window, key);
    }
    function bind(key: string, run: () => void) {
      if (
        globalShortcut.isRegistered(key) ||
        !globalShortcut.register(key, run)
      )
        throw new Error("A key for moving the popup is already in use.");
      held.push(key);
    }
    try {
      bind("Escape", stop);
      for (const [index, key] of [...NUMBERS].entries())
        bind(key, () => press(index));
      for (const key of ARROWS) bind(key, () => press(key));
    } catch (error) {
      stop();
      throw error;
    }
  }
  return { toggle, cancel: () => cancel?.() };
}
