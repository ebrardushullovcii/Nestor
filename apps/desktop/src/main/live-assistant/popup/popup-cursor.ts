import { macCursors, type MacCursor } from "@nestor/os-integration";
import { app, type BrowserWindow } from "electron";

/** What a drag does. At its own border the system shows these for no app. */
const OURS = /^(?:grab|grabbing|[ns]?[ew]?-resize)$/;
/** Electron calls the arrow "pointer". */
const shown = (type: string): MacCursor =>
  OURS.test(type) || type === "hand" || type === "text"
    ? (type as MacCursor)
    : "arrow";

async function show(cursor: MacCursor) {
  try {
    (await macCursors())(cursor);
  } catch (error) {
    // The edge still lights up, and dragging works without it.
    console.warn("[Popup] Couldn’t set the cursor.", error);
  }
}

/**
 * On a Mac the page's cursor shows only while Nestor is the app in front, and
 * in a call the meeting is. So main sets it then.
 */
export function showCursors(window: BrowserWindow) {
  if (process.platform !== "darwin") return;
  const { webContents } = window;
  let wanted = "default";
  let set = false;
  function put(type: string) {
    const ours = OURS.test(type);
    // With Nestor in front the rest is the system's, once ours is gone.
    if (ours || set || !app.isActive()) void show(shown(type));
    set = ours || !app.isActive();
  }
  /** What is under it can have none of its own. */
  function leave() {
    if (set) void show("arrow");
    set = false;
  }
  webContents.on("cursor-changed", (_event, type) => put((wanted = type)));
  webContents.on("input-event", (_event, { type }) => {
    // The app in front can have set its own since.
    if (type === "mouseMove") put(wanted);
    else if (type === "mouseLeave") leave();
  });
  window.on("hide", leave);
  window.once("closed", leave);
}
