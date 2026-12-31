import { type Params, type SessionBinding, record } from "./protocol";
import type { BridgeState } from "./bridge-state";
import { WAIT_FOR_PAINT, waitForPaintFrame } from "./input-paint";
import { forwardToPage } from "./forward";

export async function captureScreenshot(
  bridge: BridgeState,
  binding: SessionBinding,
  params: Params,
): Promise<Params> {
  const pageId = binding.target.page.id;
  try {
    await bridge.host.onAutomationCommand?.(pageId, true, true);
    return await captureAwakeScreenshot(bridge, binding, params);
  } finally {
    await bridge.host.onAutomationCommand?.(pageId, false, true);
  }
}

export async function captureAwakeScreenshot(
  bridge: BridgeState,
  binding: SessionBinding,
  params: Params,
): Promise<Params> {
  const metrics = await forwardToPage(
    bridge,
    binding,
    "Page.getLayoutMetrics",
    {},
  );
  const viewport = record(metrics.cssLayoutViewport)
    ? metrics.cssLayoutViewport
    : metrics.layoutViewport;
  if (!record(viewport))
    throw new Error("The browser viewport is unavailable.");
  const width = Number(viewport.clientWidth);
  const height = Number(viewport.clientHeight);
  const clip = record(params.clip)
    ? params.clip
    : { x: viewport.pageX, y: viewport.pageY, width, height, scale: 1 };
  const x = Number(clip.x) - Number(viewport.pageX ?? 0);
  const y = Number(clip.y) - Number(viewport.pageY ?? 0);
  const captureWidth = Number(clip.width);
  const captureHeight = Number(clip.height);
  if (
    ![x, y, captureWidth, captureHeight].every(Number.isFinite) ||
    captureWidth <= 0 ||
    captureHeight <= 0
  ) {
    throw new Error("The screenshot bounds are invalid.");
  }
  // Full-document captures remain Chromium-owned. Agent snapshots use the
  // viewport; Electron explicitly wakes its compositor without showing it.
  if (
    x < 0 ||
    y < 0 ||
    x + captureWidth > width + 1 ||
    y + captureHeight > height + 1
  ) {
    return forwardToPage(bridge, binding, "Page.captureScreenshot", params);
  }
  const contents = binding.target.page.contents;
  // Focus is scoped to this screenshot by captureScreenshot. Wait for a
  // current frame on this page without unthrottling the whole host window.
  await waitForPaintFrame(binding.target, () =>
    forwardToPage(bridge, binding, "Runtime.evaluate", {
      expression: WAIT_FOR_PAINT,
      awaitPromise: true,
    }),
  );
  const snapshot = await contents.capturePage(
    {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(captureWidth),
      height: Math.round(captureHeight),
    },
    { stayHidden: true },
  );
  if (snapshot.isEmpty())
    throw new Error("The browser page did not produce an image.");
  const scale =
    typeof clip.scale === "number" && clip.scale > 0 ? clip.scale : 1;
  const output =
    scale === 1
      ? snapshot
      : snapshot.resize({
          width: Math.round(snapshot.getSize().width * scale),
          height: Math.round(snapshot.getSize().height * scale),
        });
  const bytes =
    params.format === "jpeg"
      ? output.toJPEG(typeof params.quality === "number" ? params.quality : 80)
      : output.toPNG();
  return { data: bytes.toString("base64") };
}
