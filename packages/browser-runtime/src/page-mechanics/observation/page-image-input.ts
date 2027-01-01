import {
  describeBrowserError,
  type BrowserPageImage,
  type BrowserPointerInput,
  type ApplyWriteResult,
} from "@nestor/contracts";
import type { ElementHandle, Frame, Page } from "playwright";

import { isDetachedFrameError } from "../../page/visible-page-text";
import { controlRefFrame } from "../../page/page-control-refs";
import { watchPagePress } from "../../requests/page-press-facts";
import { withPageConnectionLiveness } from "../../page/browser-navigation";
import { withBrowserReadLiveness } from "../../page/browser-read-liveness";
import { captureModelPageImage } from "../../page/page-trace/masked-image";

const frameIds = new WeakMap<Page, Map<Frame, string>>();
function idsFor(page: Page): Map<Frame, string> {
  const ids = frameIds.get(page) ?? new Map<Frame, string>();
  frameIds.set(page, ids);
  for (const frame of page.frames())
    if (frame !== page.mainFrame() && !ids.has(frame))
      ids.set(frame, `frame${ids.size + 1}`);
  return ids;
}

export async function screenshotPage(
  page: Page,
  name?: string,
): Promise<BrowserPageImage> {
  return withBrowserReadLiveness(page, () => capturePageImage(page, name));
}

async function capturePageImage(
  page: Page,
  name?: string,
): Promise<BrowserPageImage> {
  const viewport = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  const ids = idsFor(page);
  const frames = await Promise.all(
    page
      .frames()
      .filter((frame) => frame !== page.mainFrame())
      .map(async (frame) => {
        // A frame that detaches while the screenshot is taken is not drawn.
        let bounds: Awaited<ReturnType<ElementHandle["boundingBox"]>> = null;
        try {
          const element = await frame.frameElement();
          bounds = await element.boundingBox();
          await element.dispose().catch(() => undefined);
        } catch (error) {
          if (!isDetachedFrameError(frame, error)) throw error;
        }
        let origin = "null";
        try {
          origin = new URL(frame.url()).origin;
        } catch {
          /* Opaque document. */
        }
        return { id: ids.get(frame)!, name: frame.name(), origin, bounds };
      }),
  );
  let bounds = { x: 0, y: 0, ...viewport };
  if (name && name !== "main") {
    const bound = controlRefFrame(page, name);
    const matches = page
      .frames()
      .filter(
        (frame) =>
          frame !== page.mainFrame() &&
          (frame === bound || ids.get(frame) === name || frame.name() === name),
      );
    if (matches.length !== 1)
      throw new Error(
        "Frame missing or ambiguous; take a whole-page screenshot again and use its frame id.",
      );
    const box = frames.find(
      (frame) => frame.id === ids.get(matches[0]!),
    )?.bounds;
    if (!box) throw new Error("Frame is no longer visible; observe again.");
    const x = Math.max(0, Math.floor(box.x)),
      y = Math.max(0, Math.floor(box.y));
    bounds = {
      x,
      y,
      width: Math.min(viewport.width, Math.ceil(box.x + box.width)) - x,
      height: Math.min(viewport.height, Math.ceil(box.y + box.height)) - y,
    };
    if (bounds.width <= 0 || bounds.height <= 0)
      throw new Error("Frame is outside the viewport; scroll and look again.");
  }
  const bytes = await captureModelPageImage(
    page,
    name && name !== "main" ? bounds : undefined,
  );
  return {
    label: name ? `Current frame ${name}` : "Current page",
    dataUrl: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
    bounds,
    viewport,
    frames,
  };
}

const pointerPositions = new WeakMap<Page, { x: number; y: number }>();

function pointerSteps(
  from: { x: number; y: number },
  to: { x: number; y: number },
  minSteps: number,
  maxSteps: number,
  pxPerStep: number,
): number {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.max(
    minSteps,
    Math.min(maxSteps, Math.round(distance / pxPerStep)),
  );
}

/** Smooth multi-step pointer motion from the page's last position to target. */
async function movePointerSmoothly(
  page: Page,
  target: { x: number; y: number },
  options: {
    minSteps: number;
    maxSteps: number;
    pxPerStep: number;
    subtleArc?: boolean;
  },
): Promise<void> {
  const from = pointerPositions.get(page) ?? { x: 0, y: 0 };
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const distance = Math.hypot(dx, dy);
  const totalSteps = pointerSteps(
    from,
    target,
    options.minSteps,
    options.maxSteps,
    options.pxPerStep,
  );
  if (options.subtleArc && distance >= 20) {
    // Gentle perpendicular offset (<= 4px) so drags interpolate smoothly without teleporting.
    const arcOffset = Math.min(4, distance * 0.025);
    const nx = -dy / distance;
    const ny = dx / distance;
    const midX = (from.x + target.x) / 2 + nx * arcOffset;
    const midY = (from.y + target.y) / 2 + ny * arcOffset;
    const firstHalf = Math.max(2, Math.ceil(totalSteps / 2));
    const secondHalf = Math.max(2, totalSteps - firstHalf);
    await withPageConnectionLiveness(page, () =>
      page.mouse.move(midX, midY, { steps: firstHalf }),
    );
    await withPageConnectionLiveness(page, () =>
      page.mouse.move(target.x, target.y, { steps: secondHalf }),
    );
  } else {
    await withPageConnectionLiveness(page, () =>
      page.mouse.move(target.x, target.y, { steps: totalSteps }),
    );
  }
  pointerPositions.set(page, { x: target.x, y: target.y });
}

/** CDP input is routed by the browser's hit testing, including OOPIFs. */
export async function pointerPage(
  page: Page,
  input: BrowserPointerInput,
): Promise<ApplyWriteResult> {
  const press = watchPagePress(page);
  try {
    await movePointerSmoothly(
      page,
      { x: input.x, y: input.y },
      { minSteps: 8, maxSteps: 14, pxPerStep: 50 },
    );
    if (input.action === "click")
      await withPageConnectionLiveness(page, () =>
        page.mouse.click(input.x, input.y, { delay: 35 }),
      );
    else {
      await withPageConnectionLiveness(page, () => page.mouse.down());
      try {
        if (input.action === "drag")
          await movePointerSmoothly(
            page,
            { x: input.endX!, y: input.endY! },
            { minSteps: 16, maxSteps: 32, pxPerStep: 15, subtleArc: true },
          );
        if (input.durationMs) await page.waitForTimeout(input.durationMs);
      } finally {
        await withPageConnectionLiveness(page, () => page.mouse.up());
      }
    }
    return {
      ok: true,
      observedValue: input.action,
      clickFacts: await press.finish(),
    };
  } catch (error) {
    const clickFacts = await press.finish().catch(() => undefined);
    return {
      ok: false,
      error: describePointerFailure(error),
      ...(clickFacts ? { clickFacts } : {}),
    };
  }
}

/**
 * Why a pointer action failed, in words the model can act on. Page and frame
 * addresses are left out: they can carry form answers in a query string.
 */
function describePointerFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/\b(?:idle|timed?\s*out|timeout|abort(?:ed)?)\b/iu.test(message))
    return "The browser pointer action timed out waiting for the page or embedded frame to respond; look at the page again.";
  const reason = describeBrowserError(error, "The browser refused the input")
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s)'"]+/giu, "[address]")
    .replace(/[.\s]+$/u, "");
  return `The browser pointer action failed: ${reason}. Look at the page again.`;
}
