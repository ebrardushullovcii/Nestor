import type { LiveImageInput } from "@nestor/contracts";
import { CaptureProblem } from "@nestor/live-assistant";
import {
  lookedAtImage,
  meetingImage,
  MeetingUnavailable,
  type MeetingTarget,
} from "@nestor/os-integration";
import {
  BrowserWindow,
  desktopCapturer,
  screen,
  type Display,
  type Rectangle,
} from "electron";
import { meetingHelper } from "./meeting-helper";
import { NoPicture, SCREEN_ACCESS } from "./meeting-words";

const MAX_EDGE = 1920;

const picture = (name: string, bytes: Uint8Array): LiveImageInput => ({
  name: name.slice(0, 200) + ".jpg",
  mimeType: "image/jpeg",
  bytes,
});

/** A picture of the meeting's window, or why not. */
export function windowImage(target: MeetingTarget) {
  return meetingImage(meetingHelper(), target).catch((error: unknown) => {
    throw new NoPicture(
      error instanceof MeetingUnavailable ? error.problem : "unavailable",
    );
  });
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
  if (!source || source.thumbnail.isEmpty())
    throw new CaptureProblem(SCREEN_ACCESS);
  return picture("Screen", new Uint8Array(source.thumbnail.toJPEG(85)));
}

/** Without the helper: the whole display, with Nestor's windows left out of it. */
function wholeDisplay(display: Display) {
  // One after the other: each shows Nestor's windows again when it is done.
  const read = reading.then(() => hiddenRead(display));
  reading = read.catch(() => undefined);
  return read;
}
let reading: Promise<unknown> = Promise.resolve();

async function hiddenRead(display: Display) {
  const exposed = BrowserWindow.getAllWindows().filter(
    (window) => window.isVisible() && !window.isContentProtected(),
  );
  for (const window of exposed) window.setContentProtection(true);
  try {
    return await readDisplay(display);
  } finally {
    for (const window of exposed)
      if (!window.isDestroyed()) window.setContentProtection(false);
  }
}

/**
 * What the person is looking at: the front window on the popup's display, or
 * the focused window while the popup is hidden. Nestor stays on screen and is
 * never in the picture.
 */
export async function captureScreen(
  popup: Rectangle | undefined,
): Promise<LiveImageInput> {
  const display = popup && screen.getDisplayMatching(popup);
  try {
    const { app, bytes } = await lookedAtImage(
      meetingHelper(),
      display && areaOf(display),
    );
    return picture(app?.replace(/[\\/:]/g, " ").trim() || "Screen", bytes);
  } catch (error) {
    if (error instanceof MeetingUnavailable && error.problem === "permission")
      throw new CaptureProblem(SCREEN_ACCESS);
    return wholeDisplay(
      display ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
    );
  }
}
