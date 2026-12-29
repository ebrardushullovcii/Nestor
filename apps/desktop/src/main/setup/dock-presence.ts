import { app } from "electron";
import { getRegisteredMainWindow } from "./finished-work-notifier-instance";

/** Why Nestor is out of the Dock now. Any one is enough. */
type Reason = "dock setting" | "hide everything" | "stealth call" | "quitting";
const reasons = new Set<Reason>();
let policy: "regular" | "accessory" = "regular";

/**
 * A Mac's Dock takes about 0.55 s to let an icon go. Nestor back sooner gets a
 * second one, and quick presses of a shortcut can leave it there for good.
 */
const LEAVING_MS = 800;
let leftAt = 0;
let back: NodeJS.Timeout | undefined;

function setPolicy(next: typeof policy) {
  if (next === policy) return;
  policy = next;
  if (next === "accessory") leftAt = Date.now();
  app.setActivationPolicy(next);
}

function comeBack() {
  if (policy === "regular") return;
  setPolicy("regular");
  // In front already, it gets its icon, but another app's menus stay on top.
  if (getRegisteredMainWindow()?.isFocused()) void app.dock?.show();
}

/**
 * The only place that takes a Mac's Nestor out of the Dock and Command+Tab:
 * by preference, while explicitly hidden, and while a call runs in stealth (a shared
 * screen shows the Dock, and Command+Tab lists the apps). Its other windows
 * and the menu-bar icon stay. Not app.dock.hide/show: show() makes Nestor the
 * active app to bring its menus back, which would take the keyboard from the
 * app in front.
 */
export function keepOutOfDock(reason: Reason, out: boolean) {
  if (process.platform !== "darwin") return;
  if (out) reasons.add(reason);
  else reasons.delete(reason);
  clearTimeout(back);
  const wait = leftAt + LEAVING_MS - Date.now();
  if (reasons.size) setPolicy("accessory");
  else if (wait > 0) back = setTimeout(comeBack, wait);
  else comeBack();
}

export const outOfDock = () => policy === "accessory";

/** Nestor quits: out of the Dock now, it doesn't come back for its last moments. */
export function stayOutOfDock() {
  if (outOfDock()) keepOutOfDock("quitting", true);
}

/** A Mac turns to the next app within a few milliseconds. After this it won't. */
const LEFT_MS = 300;

/** Runs `act` as soon as another app is in front. */
export function onceBehind(act: () => void) {
  const done = () => {
    clearTimeout(timer);
    app.off("did-resign-active", done);
    act();
  };
  const timer = setTimeout(done, LEFT_MS);
  app.on("did-resign-active", done);
}

/**
 * Out of the Dock, for a moment Nestor is an app that can't be in front. A Mac
 * then turns to the app that was in front before, and Nestor's windows stay as
 * they are. In the Dock this would show a second Nestor there for a moment.
 */
export function stepBack() {
  onceBehind(() => app.setActivationPolicy(policy));
  app.setActivationPolicy("prohibited");
}
