/* eslint-disable @typescript-eslint/no-implied-eval --
   The page readers here are fixed text from this package, compiled once. */
import type { ElementHandle, Locator } from "playwright";
import { readPressability } from "../../page/element-state";
import { presentControl } from "./evaluate-present";
import {
  type Point,
  type ClickTarget,
  readClickTarget,
} from "./read-click-target";

// Fixed in-package browser reader combining pressability check and click target
// inspection into one CDP evaluation.
const readClickTargetWithPressability = (
  new Function(
    `return (target, offset) => {
    const node = target;
    if (!node.isConnected) return { error: "Stale or missing control; observe again." };
    const interaction = (${readPressability.toString()})(node);
    if (interaction.disabled) return { error: "The control is disabled.", pressabilityError: true };
    if (interaction.inert) return { error: "The control is inert.", pressabilityError: true };
    return (${readClickTarget.toString()})(node, offset);
  }`,
  ) as () => (
    target: Node,
    offset?: Point,
  ) => ClickTarget & { pressabilityError?: true }
)();

// Fixed in-package browser helper combining instant scrollIntoView,
// synchronous layout flush (avoiding rAF stalls on hidden Electron tabs),
// and click-target inspection in one CDP evaluation.
const scrollAndReadClickTarget = (
  new Function(
    `return (target, block) => {
    const node = target;
    if (!node.isConnected) return { error: "Stale or missing control; observe again." };
    node.scrollIntoView({ block, inline: block, behavior: "instant" });
    node.getBoundingClientRect();
    return (${readClickTarget.toString()})(node, undefined);
  }`,
  ) as () => (target: Node, block: ScrollLogicalPosition) => ClickTarget
)();

async function verifyFramedClickTarget(
  element: ElementHandle,
  target: ClickTarget & { pressabilityError?: true },
): Promise<ClickTarget & { pressabilityError?: true }> {
  if ("error" in target || !target.framed) return target;
  const box = await element.boundingBox();
  if (!box)
    return { error: "The control has no visible click point in the viewport." };
  const pageX = box.x + target.offset.x;
  const pageY = box.y + target.offset.y;
  // Playwright's boxes are relative to the main viewport, even across origins.
  // Check that this point can also reach each iframe in its parent document.
  for (
    let frame = await element.ownerFrame();
    frame?.parentFrame();
    frame = frame.parentFrame()
  ) {
    const host = await frame.frameElement();
    try {
      const hostBox = await host.boundingBox();
      if (!hostBox)
        return {
          error: "The frame has no visible click point in the viewport.",
        };
      const hit = await host.evaluate(readClickTarget, {
        x: pageX - hostBox.x,
        y: pageY - hostBox.y,
      });
      if ("error" in hit) {
        return {
          error: hit.error,
          ...(hit.blockerDescription
            ? { blockerDescription: hit.blockerDescription }
            : {}),
          ...(hit.covered ? { covered: true as const } : {}),
          ...(hit.noPoint ? { noPoint: true as const } : {}),
        };
      }
    } finally {
      await host.dispose();
    }
  }
  return target;
}

export async function inspectClickTarget(
  element: ElementHandle,
  checkPressability = false,
): Promise<ClickTarget & { pressabilityError?: true }> {
  const target = checkPressability
    ? await element.evaluate(readClickTargetWithPressability, undefined)
    : await element.evaluate(readClickTarget, undefined);
  return verifyFramedClickTarget(element, target);
}

export async function scrollAndInspectClickTarget(
  element: ElementHandle,
  block: ScrollLogicalPosition,
): Promise<ClickTarget & { pressabilityError?: true }> {
  const target = await element.evaluate(scrollAndReadClickTarget, block);
  return verifyFramedClickTarget(element, target);
}

/**
 * Inspect whether an observed control is currently reachable without pressing
 * it, centering it first as a person scrolling to check it would.
 */
export async function inspectPresentClickTarget(
  locator: Locator,
): Promise<
  { reachable: true } | { reachable: false; error: string; blocker?: string }
> {
  let element = await presentControl(locator);
  try {
    await element.evaluate((node) => {
      (node as Element).scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      });
    });
    await element.dispose();
    element = await presentControl(locator);
    let target = await inspectClickTarget(element);
    if ("error" in target && (target.noPoint || target.covered)) {
      const trigger = await comboboxTriggerForFailure(
        element,
        Boolean(target.noPoint),
      );
      if (trigger) {
        await element.dispose();
        element = trigger;
        await element.evaluate((node) => {
          (node as Element).scrollIntoView({
            block: "center",
            inline: "center",
            behavior: "instant",
          });
        });
        target = await inspectClickTarget(element);
      }
    }
    if (!("error" in target)) return { reachable: true };
    return {
      reachable: false,
      error: target.error,
      ...(target.blockerDescription
        ? { blocker: target.blockerDescription }
        : {}),
    };
  } finally {
    await element.dispose();
  }
}

export async function comboboxTriggerForFailure(
  element: ElementHandle,
  noPoint: boolean,
) {
  const handle = await element.evaluateHandle((node, hadNoPoint: boolean) => {
    if (
      !(node instanceof HTMLInputElement) ||
      !node.matches(
        "[role='combobox'], [aria-autocomplete='list'], [aria-autocomplete='both']",
      )
    ) {
      return null;
    }
    const trigger =
      node.parentElement?.closest(
        "[role='combobox'], [aria-haspopup='listbox'], button, [role='button'], [class*='__control'], [class*='-control'], .select-shell",
      ) ?? null;
    if (!trigger) return null;
    if (hadNoPoint) return trigger;
    // A composite combobox (e.g. react-select) can place an invisible/subpixel
    // dummy input off to the side or layer its own placeholder/value display
    // directly over a narrow search input inside the same control box.
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    if (style.opacity === "0" || box.width < 2 || box.height < 2) {
      return trigger;
    }
    const rect = Array.from(node.getClientRects()).find(
      (r) =>
        Math.max(r.left, 0) < Math.min(r.right, innerWidth) &&
        Math.max(r.top, 0) < Math.min(r.bottom, innerHeight),
    );
    if (!rect) return trigger;
    const cx = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
    const cy = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (hit && (hit === trigger || trigger.contains(hit))) {
      return trigger;
    }
    return null;
  }, noPoint);
  const trigger = handle.asElement();
  if (!trigger) await handle.dispose();
  return trigger;
}
