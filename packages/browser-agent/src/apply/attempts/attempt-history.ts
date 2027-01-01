import type { BrowserPageImage } from "@nestor/contracts";

/** What the two histories share: a short list of recent events, and the frames a screenshot showed. */

export type ScreenshotFrame = BrowserPageImage["frames"][number];
export type ViewportBounds = BrowserPageImage["viewport"];
export type PlacedFrame = ScreenshotFrame & {
  bounds: NonNullable<ScreenshotFrame["bounds"]>;
};

export interface RecentEvent {
  text: string;
  count: number;
}

const MAX_RECENT_EVENTS = 8;

/** Adds an event; the same event again only raises its count. */
export function pushEvent(events: RecentEvent[], text: string): void {
  const last = events.at(-1);
  if (last && last.text === text) {
    last.count += 1;
    return;
  }
  events.push({ text, count: 1 });
  if (events.length > MAX_RECENT_EVENTS) {
    events.splice(0, events.length - MAX_RECENT_EVENTS);
  }
}

export function eventTexts(events: readonly RecentEvent[]): string[] {
  return events.map((event) =>
    event.count > 1 ? `${event.text} (x${event.count})` : event.text,
  );
}

/** The host of an address, or of a bare `host:port`, in lower case. */
export function normalizeHost(hostOrOrigin: string | null | undefined): string {
  const raw = hostOrOrigin?.trim();
  if (!raw) return "";
  if (raw.includes("://")) {
    return URL.parse(raw)?.hostname.toLowerCase() ?? "";
  }
  return raw.replace(/:\d+$/u, "").toLowerCase();
}

/** Whether any part of the frame is inside the screenshot. */
export function isInView(
  bounds: PlacedFrame["bounds"],
  viewport: ViewportBounds | null,
): boolean {
  if (!viewport || viewport.width <= 0 || viewport.height <= 0) return true;
  const { x, y, width, height } = bounds;
  return !(
    x + width <= 0 ||
    y + height <= 0 ||
    x >= viewport.width ||
    y >= viewport.height
  );
}

/** The smallest of the visible frames under a point. */
export function frameAt(
  frames: readonly ScreenshotFrame[],
  viewport: ViewportBounds | null,
  point: { x: number; y: number },
  isVisible: (
    frame: ScreenshotFrame,
    viewport: ViewportBounds | null,
  ) => frame is PlacedFrame,
): ScreenshotFrame | null {
  let best: ScreenshotFrame | null = null;
  let bestArea = Infinity;
  for (const frame of frames) {
    if (!isVisible(frame, viewport)) continue;
    const { x, y, width, height } = frame.bounds;
    if (
      point.x < x ||
      point.x > x + width ||
      point.y < y ||
      point.y > y + height
    ) {
      continue;
    }
    const area = width * height;
    if (area < bestArea) {
      best = frame;
      bestArea = area;
    }
  }
  return best;
}
