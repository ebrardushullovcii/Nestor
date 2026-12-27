import { app } from "electron";

/** Why Nestor is out of the Dock now. Any one is enough. */
const reasons = new Set<"window closed" | "stealth call">();
let policy: "regular" | "accessory" = "regular";

/**
 * The only place that takes a Mac's Nestor out of the Dock and Command+Tab:
 * while its main window is closed, and while a call runs in stealth (a shared
 * screen shows the Dock, and Command+Tab lists the apps). Its other windows
 * and the menu-bar icon stay. Not app.dock.hide/show: show() makes Nestor the
 * active app to bring its menus back, which would take the keyboard from the
 * app in front.
 */
export function keepOutOfDock(
  reason: "window closed" | "stealth call",
  out: boolean,
) {
  if (process.platform !== "darwin") return;
  if (out) reasons.add(reason);
  else reasons.delete(reason);
  const next = reasons.size ? "accessory" : "regular";
  if (next === policy) return;
  policy = next;
  app.setActivationPolicy(next);
}

export const outOfDock = () => reasons.size > 0;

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
