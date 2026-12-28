import type { LiveAssistantEvent, LiveImageInput } from "@nestor/contracts";
import { CaptureProblem, sightProblem } from "@nestor/live-assistant";
import {
  displayImage,
  lookedAtImage,
  meetingImage,
  MeetingUnavailable,
  meetingWindows,
  type MeetingTarget,
} from "@nestor/os-integration";
import {
  BrowserWindow,
  desktopCapturer,
  screen,
  systemPreferences,
  type Display,
  type Rectangle,
} from "electron";
import { hiddenWhile } from "../windows/window-protection";
import { meetingHelper } from "../native-helpers";
import { NoPicture } from "./meeting-words";
import { inApp, inSight, isShared, provider } from "./window-details";

const MAX_EDGE = 1920;

const picture = (name: string, bytes: Uint8Array): LiveImageInput => ({
  name: name.slice(0, 200) + ".jpg",
  mimeType: "image/jpeg",
  bytes,
});

const fullDisplay = (bytes: Uint8Array): LiveImageInput => ({
  ...picture("Full display", bytes),
  wholeDisplay: true,
});

/** The shared screen, while Teams shows it in a window beside the call's. */
export async function sharedBeside(target: MeetingTarget) {
  if (provider(target) !== "Teams" || !inApp(target)) return;
  const windows = await meetingWindows(meetingHelper(), true).catch(() => []);
  return windows.find(
    (one) => one.pid === target.pid && isShared(one) && inSight(one),
  );
}

/** A picture of the meeting's window, or why not. */
export async function windowImage(target: MeetingTarget) {
  try {
    const shared = await sharedBeside(target);
    const beside =
      shared &&
      (await meetingImage(meetingHelper(), shared).catch(() => undefined));
    return beside ?? (await meetingImage(meetingHelper(), target));
  } catch (error) {
    throw new NoPicture(
      error instanceof MeetingUnavailable ? error.problem : "unavailable",
    );
  }
}

// The helpers count the way their system does: Windows in physical pixels.
function areaOf({ bounds }: Display) {
  const { x, y, width, height } =
    process.platform === "win32"
      ? screen.dipToScreenRect(null, bounds)
      : bounds;
  return [x, y, width, height];
}

async function readDisplay({ id, size, scaleFactor }: Display) {
  const scale = Math.min(
    scaleFactor,
    MAX_EDGE / Math.max(size.width, size.height),
  );
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.round(size.width * scale),
      height: Math.round(size.height * scale),
    },
  });
  const source = sources.find((entry) => entry.display_id === String(id));
  if (!source || source.thumbnail.isEmpty()) throw new NoPicture("permission");
  return fullDisplay(new Uint8Array(source.thumbnail.toJPEG(85)));
}

/** Without the helper: the display, with Nestor's windows left out of it. */
const readWithout = (display: Display) =>
  hiddenWhile(() => readDisplay(display));

type Popup = Rectangle | undefined;
const under = (popup: Popup) => popup && screen.getDisplayMatching(popup);

/**
 * What the person is looking at: the front window on the popup's display, or
 * the focused window while the popup is hidden. Nestor stays on screen and is
 * never in the picture.
 */
async function frontWindow(display: Display | undefined) {
  const look = () => lookedAtImage(meetingHelper(), display && areaOf(display));
  const { app, bytes } = await look().catch((error: unknown) => {
    // It can close while its picture is taken. Then another one is in front.
    const why = cause(error);
    if (why === "closed" || why === "unavailable") return look();
    throw error;
  });
  return picture(app?.replace(/[\\/:]/g, " ").trim() || "Screen", bytes);
}
const cause = (error: unknown) =>
  error instanceof MeetingUnavailable ? error.problem : undefined;

/**
 * A Mac asks for the permission when a picture is first taken. From the
 * meeting, by a shortcut, its question would go over the meeting and take the
 * keyboard from it, so then Nestor only says what to allow.
 */
export const notAsking = () =>
  process.platform === "darwin" &&
  systemPreferences.getMediaAccessStatus("screen") !== "granted" &&
  !BrowserWindow.getFocusedWindow();

/** For a picture that goes out at once: that window, never all of the screen. */
export function captureWindow(popup: Popup): Promise<LiveImageInput> {
  if (notAsking()) return Promise.reject(new NoPicture("permission"));
  return frontWindow(under(popup)).catch((error: unknown) => {
    if (cause(error) === "permission") throw new NoPicture("permission");
    throw new CaptureProblem(
      cause(error) === "slow"
        ? "The picture took too long, so nothing was sent. Try again."
        : "Couldn’t find a window to take a picture of, so nothing was sent. The Screenshot button takes the whole screen and shows it to you first.",
    );
  });
}

/** For a picture they see before it goes out: that window, or else the display. */
function captureScreen(popup: Popup): Promise<LiveImageInput> {
  if (notAsking()) return Promise.reject(new NoPicture("permission"));
  const target = under(popup);
  const display =
    target ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  return frontWindow(target).catch(async (error: unknown) => {
    if (cause(error) === "permission") throw new NoPicture("permission");
    // A monitor may have disconnected while the window capture was pending.
    if (screen.getDisplayMatching(display.bounds).id !== display.id)
      throw new CaptureProblem("Display changed. Take the screenshot again.");
    // A helper that hangs isn't asked again.
    if (cause(error) === "slow") return readWithout(display);
    return displayImage(meetingHelper(), areaOf(display)).then(
      fullDisplay,
      () => readWithout(display),
    );
  });
}

const TAKEN = Promise.resolve(true);
/** Who sends this soon after a picture failed hasn't seen yet that it did. */
const UNSEEN_MS = 1_000;
let onTheWay = TAKEN;
let taking = TAKEN;
/** Once no picture is on its way to the chat box: whether the last one got there. */
export const pictureTaken = () => taking;

/** A picture into the chat box that `tell` reaches, not sent yet. More can follow. */
export async function screenshotToChat(
  ...into: Parameters<typeof takeToChat>
): Promise<void> {
  const all = Promise.all([onTheWay, takeToChat(...into)]).then((went) =>
    went.every(Boolean),
  );
  onTheWay = taking = all;
  // A failure holds back only what was sent before it could be seen.
  const over = () => {
    if (taking === all) taking = TAKEN;
  };
  const went = await all;
  if (onTheWay === all) onTheWay = TAKEN;
  if (went) over();
  else setTimeout(over, UNSEEN_MS);
}

async function takeToChat(
  bounds: () => Popup,
  asked: () => void,
  tell: (event: LiveAssistantEvent) => void,
) {
  tell({ type: "problem", message: null });
  try {
    // Only a picture the Mac may ask for counts as asked.
    if (!notAsking()) asked();
    tell({ type: "draft-image", image: await captureScreen(bounds()) });
    return true;
  } catch (error) {
    // As for any picture that failed: with its way out, and gone with its cause.
    tell({ type: "problem", ...sightProblem(error), question: "" });
    return false;
  }
}
