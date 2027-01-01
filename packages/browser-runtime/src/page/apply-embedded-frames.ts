import type {
  RawApplyAction,
  RawApplyClickable,
  RawApplyControl,
  RawApplyEmbeddedFrame,
} from "@nestor/contracts";
import type { Frame } from "playwright";

export interface VisibleFrameMetadata {
  origin: string;
  name?: string;
  width: number;
  height: number;
  crossOrigin: boolean;
}

export interface FrameReadabilitySnapshot {
  controls: readonly Pick<RawApplyControl, "visible">[];
  actions: readonly Pick<RawApplyAction, "visible">[];
  clickables: readonly Pick<RawApplyClickable, "visible">[];
}

export function safeFrameOriginOf(
  rawUrl: string | null | undefined,
): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin === "null" || parsed.username || parsed.password)
      return "null";
    return parsed.origin;
  } catch {
    return null;
  }
}

export async function readVisibleFrameMetadata(
  frame: Frame,
  rootOrigin: string | null,
): Promise<VisibleFrameMetadata | null> {
  if (frame.isDetached?.()) return null;
  let element: Awaited<ReturnType<Frame["frameElement"]>> | null = null;
  try {
    element = await frame.frameElement();
    const box = await element.evaluate((node) => {
      if (!(node instanceof Element)) return null;
      if (
        !node.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
        })
      ) {
        return null;
      }
      const rect = node.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return null;
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        name:
          node.getAttribute("name")?.trim() ||
          node.getAttribute("title")?.trim() ||
          node.getAttribute("aria-label")?.trim() ||
          "",
      };
    });
    if (!box) return null;
    const rawUrl = frame.url();
    const origin = safeFrameOriginOf(rawUrl) ?? "null";
    const crossOrigin =
      origin === "null" || (rootOrigin !== null && origin !== rootOrigin);
    if (
      (origin === "null" || rawUrl === "about:blank") &&
      (box.width < 120 || box.height < 80)
    ) {
      return null;
    }
    const name = box.name || frame.name().trim() || undefined;
    return {
      origin,
      ...(name ? { name: name.slice(0, 80) } : {}),
      width: box.width,
      height: box.height,
      crossOrigin,
    };
  } catch {
    return null;
  } finally {
    await element?.dispose().catch(() => undefined);
  }
}

export function summarizeEmbeddedFrames(
  entries: readonly {
    meta: VisibleFrameMetadata | null;
    snapshot: FrameReadabilitySnapshot | null;
  }[],
): RawApplyEmbeddedFrame[] {
  const embeddedFrames: RawApplyEmbeddedFrame[] = [];
  for (const { meta, snapshot } of entries) {
    if (!meta) continue;
    const controlCount =
      snapshot?.controls.filter((c) => c.visible).length ?? 0;
    const actionCount =
      (snapshot?.actions.filter((a) => a.visible).length ?? 0) +
      (snapshot?.clickables.filter((c) => c.visible).length ?? 0);
    const isNotable =
      meta.crossOrigin ||
      snapshot === null ||
      (meta.width >= 150 &&
        meta.height >= 100 &&
        controlCount === 0 &&
        actionCount === 0);
    if (!isNotable) continue;
    embeddedFrames.push({
      origin: meta.origin,
      ...(meta.name ? { name: meta.name } : {}),
      width: meta.width,
      height: meta.height,
      crossOrigin: meta.crossOrigin,
      readable: snapshot !== null,
      controlCount,
      actionCount,
    });
  }
  return embeddedFrames;
}
