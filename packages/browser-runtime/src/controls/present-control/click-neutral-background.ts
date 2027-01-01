import type { ElementHandle } from "playwright";
import type { Point } from "./read-click-target";

export async function blurAndEscapeActive(
  element: ElementHandle,
): Promise<void> {
  await element.evaluate(async (node) => {
    const target = node as Element;
    const roots: Array<Document | ShadowRoot> = [document];
    const ownRoot = target.getRootNode();
    if (ownRoot instanceof ShadowRoot) roots.push(ownRoot);
    let acted = false;
    for (const root of roots) {
      const active = root.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== target &&
        !target.contains(active) &&
        active !== document.body &&
        active !== document.documentElement
      ) {
        active.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        active.blur();
        acted = true;
      }
    }
    if (!acted) {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export async function findNeutralBackgroundPoint(
  element: ElementHandle,
): Promise<Point | null> {
  return element.evaluate((node) => {
    const target = node as Element;
    const rect = Array.from(target.getClientRects()).find(
      (r) =>
        Math.max(r.left, 0) < Math.min(r.right, innerWidth) &&
        Math.max(r.top, 0) < Math.min(r.bottom, innerHeight),
    );
    if (!rect) return null;
    const cx = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
    const cy = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || hit === target || target.contains(hit)) return null;

    const isFullViewport = (r: DOMRect) =>
      r.width >= innerWidth * 0.85 && r.height >= innerHeight * 0.85;
    let popupRoot: Element = hit;
    for (
      let at: Element | null = hit;
      at && at !== document.body && at !== document.documentElement;
      at = at.parentElement
    ) {
      const style = getComputedStyle(at);
      if (style.pointerEvents === "none") continue;
      const r = at.getBoundingClientRect();
      if (isFullViewport(r)) break;
      if (
        style.position === "fixed" ||
        style.position === "absolute" ||
        at.matches(
          "[role='listbox'], [role='menu'], [role='tree'], [role='tooltip'], [role='dialog']",
        )
      ) {
        popupRoot = at;
      }
    }
    const popupRect = popupRoot.getBoundingClientRect();
    const insidePopup = (x: number, y: number) =>
      x >= popupRect.left - 2 &&
      x <= popupRect.right + 2 &&
      y >= popupRect.top - 2 &&
      y <= popupRect.bottom + 2;
    const interactiveSelector =
      "a, button, input, select, textarea, label, summary, details, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='switch'], [role='tab'], [role='menuitem'], [role='option'], [role='combobox'], [role='listbox'], [role='dialog'], [role='alertdialog'], dialog, aside, [contenteditable='true'], [onclick], [tabindex]";
    const candidates: Array<{ x: number; y: number }> = [
      { x: popupRect.left - 16, y: popupRect.top + 8 },
      { x: popupRect.right + 16, y: popupRect.top + 8 },
      { x: popupRect.left + 8, y: popupRect.top - 16 },
      { x: popupRect.left + 8, y: popupRect.bottom + 16 },
      { x: 8, y: 8 },
      { x: innerWidth - 8, y: 8 },
      { x: 8, y: innerHeight / 2 },
      { x: innerWidth - 8, y: innerHeight / 2 },
      { x: innerWidth / 2, y: 8 },
      { x: 8, y: innerHeight - 8 },
      { x: innerWidth - 8, y: innerHeight - 8 },
    ];
    for (const point of candidates) {
      if (
        point.x < 4 ||
        point.x > innerWidth - 4 ||
        point.y < 4 ||
        point.y > innerHeight - 4 ||
        insidePopup(point.x, point.y)
      ) {
        continue;
      }
      const bg = document.elementFromPoint(point.x, point.y);
      if (!bg) continue;
      if (
        bg === popupRoot ||
        popupRoot.contains(bg) ||
        bg === target ||
        target.contains(bg)
      ) {
        continue;
      }
      if (bg.closest(interactiveSelector)) continue;
      if (getComputedStyle(bg).cursor === "pointer") continue;
      return point;
    }
    return null;
  });
}

export async function clickNeutralBackground(
  element: ElementHandle,
  point: Point,
  framed: boolean,
): Promise<void> {
  const frame = await element.ownerFrame().catch(() => null);
  const page = frame?.page();
  if (!framed && page && typeof page.mouse?.click === "function") {
    await page.mouse.click(point.x, point.y);
    return;
  }
  await element.evaluate(async (_node, pt: Point) => {
    const bg = document.elementFromPoint(pt.x, pt.y);
    if (!bg) return;
    const mouse = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: pt.x,
      clientY: pt.y,
      button: 0,
    };
    const pointer = {
      ...mouse,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    bg.dispatchEvent(
      new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
    );
    bg.dispatchEvent(new MouseEvent("mousedown", { ...mouse, buttons: 1 }));
    bg.dispatchEvent(new PointerEvent("pointerup", pointer));
    bg.dispatchEvent(new MouseEvent("mouseup", mouse));
    bg.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }, point);
}
