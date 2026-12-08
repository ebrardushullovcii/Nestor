import type { ElementHandle, Locator } from "playwright";

/** Resolve once, without Playwright waiting for a vanished observed node to reappear. */
export async function presentControl(locator: Locator) {
  const elements = await locator.elementHandles();
  if (elements.length !== 1) {
    await Promise.all(elements.map((element) => element.dispose()));
    throw new Error("Stale or missing control; observe again.");
  }
  const element = elements[0]!;
  if (!(await element.evaluate((node) => node.isConnected))) {
    await element.dispose();
    throw new Error("Stale or missing control; observe again.");
  }
  return element;
}

/** Fixed DOM readers use the observed element, never a selector auto-wait. */
export async function evaluatePresent<Arg, Result>(
  locator: Locator,
  read: (element: Element, arg: Arg) => Result | Promise<Result>,
  arg: Arg,
): Promise<Result> {
  const element = await presentControl(locator);
  try {
    const evaluate = element.evaluate.bind(element) as (
      read: (element: Element, arg: Arg) => Result | Promise<Result>,
      arg: Arg,
    ) => Promise<Result>;
    return await evaluate(read, arg);
  } finally {
    await element.dispose();
  }
}

type Point = { x: number; y: number };
type ClickTarget =
  | { offset: Point; position: Point; framed: boolean }
  | {
      error: string;
      covered?: true;
      dismissiblePopup?: true;
      framed?: boolean;
      noPoint?: true;
    };

/** Find a point for the press, or describe the element receiving it. */
function readClickTarget(target: Node, offset?: Point): ClickTarget {
  const node = target as Element;
  if (!node.isConnected)
    return { error: "Stale or missing control; observe again." };
  const noPoint = {
    error: "The control has no visible click point in the viewport.",
    noPoint: true as const,
  };
  const box = node.getBoundingClientRect();
  // An inline link may span more than one line. Use its first visible
  // rectangle, since the centre of the union can be outside the link.
  const rect = Array.from(node.getClientRects()).find(
    (rect) =>
      Math.max(rect.left, 0) < Math.min(rect.right, innerWidth) &&
      Math.max(rect.top, 0) < Math.min(rect.bottom, innerHeight),
  );
  const point = offset
    ? { x: box.left + offset.x, y: box.top + offset.y }
    : rect && {
        x: (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2,
        y: (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2,
      };
  if (!point) return noPoint;

  // Helpers must stay nested inside readClickTarget because Playwright
  // serializes this function standalone into the browser page context.
  const flatParent = (el: Element): Element | null => {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const composedContains = (
    container: Element,
    candidate: Element,
  ): boolean => {
    for (let cur: Element | null = candidate; cur; cur = flatParent(cur)) {
      if (cur === container) return true;
    }
    return false;
  };
  const findSlotInShadowRoot = (
    candidate: Element,
    shadowRoot: ShadowRoot,
  ): HTMLSlotElement | null => {
    for (let cur: Element | null = candidate; cur; cur = flatParent(cur)) {
      if (cur instanceof HTMLSlotElement && cur.getRootNode() === shadowRoot) {
        return cur;
      }
    }
    return null;
  };
  const checkSlottedHostHit = (
    expected: Element,
    hostHit: Element,
  ): { allowed: true } | { allowed: false; blocker?: Element } => {
    let currentHit: Element | null = hostHit;
    for (let depth = 0; depth < 16 && currentHit; depth += 1) {
      if (currentHit === expected || composedContains(expected, currentHit)) {
        return { allowed: true };
      }
      const shadowRoot: ShadowRoot | null = currentHit.shadowRoot;
      if (!shadowRoot || !composedContains(currentHit, expected)) {
        return { allowed: false };
      }
      const slot = findSlotInShadowRoot(expected, shadowRoot);
      if (!slot) return { allowed: false };
      const innerHit: Element | null = shadowRoot.elementFromPoint(
        point.x,
        point.y,
      );
      if (!innerHit) return { allowed: false };
      if (
        innerHit !== currentHit &&
        innerHit.shadowRoot &&
        composedContains(innerHit, expected)
      ) {
        currentHit = innerHit;
        continue;
      }
      if (
        innerHit === currentHit ||
        innerHit === expected ||
        composedContains(expected, innerHit) ||
        innerHit === slot ||
        innerHit.contains(slot)
      ) {
        return { allowed: true };
      }
      const slotInteractive = slot.closest(
        "button, a[href], label, [role='button'], [role='link']",
      );
      const nestedInteractiveSelector =
        "a[href], button, input, select, textarea, summary, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='switch'], [role='tab'], [role='menuitem'], [role='option'], [onclick], [tabindex]:not([tabindex='-1'])";
      const innerInteractive = innerHit.closest(nestedInteractiveSelector);
      if (
        slotInteractive &&
        (innerHit === slotInteractive ||
          (composedContains(slotInteractive, innerHit) &&
            (!innerInteractive || innerInteractive === slotInteractive)))
      ) {
        return { allowed: true };
      }
      return { allowed: false, blocker: innerHit };
    }
    return { allowed: false };
  };

  // A shadow-root hit alone cannot tell us whether something covers its host.
  const scopes = [node];
  for (
    let root = node.getRootNode();
    root instanceof ShadowRoot;
    root = root.host.getRootNode()
  ) {
    scopes.push(root.host);
  }
  for (const expected of scopes.reverse()) {
    const hit = (
      expected.getRootNode() as Document | ShadowRoot
    ).elementFromPoint(point.x, point.y);
    if (!hit) return noPoint;
    // Light-DOM text slotted into the control is drawn inside it and can
    // hit-test either as the slotted light-DOM node or as its shadow host.
    if (
      hit !== expected &&
      !expected.contains(hit) &&
      !composedContains(expected, hit) &&
      !scopes.includes(hit)
    ) {
      const slottedCheck = checkSlottedHostHit(expected, hit);
      if (slottedCheck.allowed) continue;
      const effectiveHit = slottedCheck.blocker ?? hit;
      const covering =
        effectiveHit.closest("dialog, [role='dialog'], [aria-label], [id]") ??
        effectiveHit;
      const label = covering.getAttribute("aria-label")?.trim();
      const name = label
        ? `"${label}"`
        : covering.id
          ? `<${covering.localName} id="${covering.id}">`
          : `<${covering.localName}>`;
      const isFullViewport = (r: DOMRect) =>
        r.width >= innerWidth * 0.85 && r.height >= innerHeight * 0.85;
      const isPopoverOpen = (el: Element) => {
        try {
          return el.matches(":popover-open");
        } catch {
          return false;
        }
      };
      let dismissiblePopup = false;
      if (
        !hit.closest(
          "dialog[open], [role='dialog'][aria-modal='true'], [role='alertdialog']",
        )
      ) {
        let popupRoot: Element | null = null;
        let blockedByLandmarkOrBackdrop = false;
        for (
          let at: Element | null = hit;
          at && at !== document.body && at !== document.documentElement;
          at = at.parentElement
        ) {
          const style = getComputedStyle(at);
          const floating =
            style.position === "fixed" ||
            style.position === "absolute" ||
            isPopoverOpen(at) ||
            at.matches(
              "[role='listbox'], [role='menu'], [role='tree'], [role='tooltip']",
            );
          if (!popupRoot && at.matches("header, footer, nav, aside")) {
            blockedByLandmarkOrBackdrop = true;
            break;
          }
          if (floating) {
            const r = at.getBoundingClientRect();
            const blocksPointer = style.pointerEvents !== "none";
            if (blocksPointer && isFullViewport(r)) {
              blockedByLandmarkOrBackdrop = true;
              break;
            }
            if (!popupRoot && blocksPointer) {
              popupRoot = at;
            }
          }
        }
        dismissiblePopup = popupRoot !== null && !blockedByLandmarkOrBackdrop;
      }
      return {
        error: `The click point is covered by ${name}.`,
        covered: true,
        ...(dismissiblePopup ? { dismissiblePopup: true as const } : {}),
        framed: window !== window.top,
      };
    }
  }
  const relative = { x: point.x - box.left, y: point.y - box.top };
  const style = getComputedStyle(node);
  // Playwright takes a padding-box offset. Preserve the point we hit-tested
  // instead of letting it choose another point or scroll again.
  return {
    offset: relative,
    position: {
      x: relative.x - (Number.parseInt(style.borderLeftWidth, 10) || 0),
      y: relative.y - (Number.parseInt(style.borderTopWidth, 10) || 0),
    },
    framed: window !== window.top,
  };
}

async function inspectClickTarget(
  element: ElementHandle,
): Promise<ClickTarget> {
  const target = await element.evaluate(readClickTarget, undefined);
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

async function blurAndEscapeActive(element: ElementHandle): Promise<void> {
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}

async function findNeutralBackgroundPoint(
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

async function clickNeutralBackground(
  element: ElementHandle,
  point: Point,
  framed: boolean,
): Promise<void> {
  const frame = await element.ownerFrame().catch(() => null);
  const page = frame?.page();
  if (!framed && page && typeof page.mouse?.click === "function") {
    await page.mouse.click(point.x, point.y);
    await new Promise((resolve) => setTimeout(resolve, 120));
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
    await new Promise((resolve) => setTimeout(resolve, 120));
  }, point);
}

async function comboboxTrigger(element: ElementHandle) {
  const handle = await element.evaluateHandle((node) => {
    if (
      node instanceof HTMLInputElement &&
      node.matches(
        "[role='combobox'], [aria-autocomplete='list'], [aria-autocomplete='both']",
      )
    )
      return (
        node.parentElement?.closest(
          "[role='combobox'], [aria-haspopup='listbox'], button, [role='button'], [class*='__control'], [class*='-control'], .select-shell",
        ) ?? null
      );
    return null;
  });
  const trigger = handle.asElement();
  if (!trigger) await handle.dispose();
  return trigger;
}

/**
 * Presses the observed element once. If it is off-screen, scroll it into
 * view; if its click point is covered, centre it. Then check again and
 * report any remaining obstruction without waiting for it to clear.
 */
export async function clickPresent(
  locator: Locator,
  signal?: AbortSignal,
): Promise<void> {
  let element = await presentControl(locator);
  try {
    let target = await inspectClickTarget(element);
    for (const block of ["nearest", "center"] as const) {
      if (!("error" in target)) break;
      if (block !== ("covered" in target ? "center" : "nearest")) continue;
      // Scrolling to the nearest edge can bring an off-screen control under
      // a sticky menu. Check it again and centre it if the menu covers it.
      // Give lists that redraw on scroll a moment to draw the control again.
      await element.evaluate(async (node, block: ScrollLogicalPosition) => {
        (node as Element).scrollIntoView({
          block,
          inline: block,
          behavior: "instant",
        });
        await new Promise((resolve) => setTimeout(resolve, 120));
      }, block);
      await element.dispose();
      element = await presentControl(locator);
      target = await inspectClickTarget(element);
    }
    if ("error" in target && target.covered && target.dismissiblePopup) {
      // An unrelated open popup/listbox (such as a sibling field's "No Items."
      // menu) can cover an adjacent control. Dismiss it by blurring/escaping
      // focus first, and if still open, clicking a safe neutral background
      // point outside the popup.
      signal?.throwIfAborted();
      await blurAndEscapeActive(element);
      await element.dispose();
      element = await presentControl(locator);
      target = await inspectClickTarget(element);
      if ("error" in target && target.covered && target.dismissiblePopup) {
        const neutral = await findNeutralBackgroundPoint(element).catch(
          () => null,
        );
        if (neutral) {
          signal?.throwIfAborted();
          await clickNeutralBackground(
            element,
            neutral,
            Boolean(target.framed),
          );
          await element.dispose();
          element = await presentControl(locator);
          target = await inspectClickTarget(element);
        }
      }
    }
    if ("error" in target && target.noPoint) {
      // A combobox can draw a visible trigger around a zero-area input.
      const trigger = await comboboxTrigger(element);
      if (trigger) {
        await element.dispose();
        element = trigger;
        target = await inspectClickTarget(element);
      }
    }
    if ("error" in target) throw new Error(target.error);
    signal?.throwIfAborted();
    await element.click({
      timeout: 0,
      force: true,
      scroll: "none",
      position: target.position,
    });
  } finally {
    await element.dispose();
  }
}

interface ToggleFacts {
  checked: boolean | null;
  disabled: boolean;
  reachable: boolean;
  label: string;
}

function readToggle(node: Element): ToggleFacts {
  const input =
    node instanceof HTMLInputElement &&
    (node.type === "checkbox" || node.type === "radio")
      ? node
      : null;
  const box = node.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const hit =
    box.width && box.height && x >= 0 && y >= 0
      ? (node.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y)
      : null;
  let shown = true;
  for (
    let at: Element | null = node;
    at;
    at =
      at.parentElement ??
      (at.getRootNode() instanceof ShadowRoot
        ? (at.getRootNode() as ShadowRoot).host
        : null)
  ) {
    const style = getComputedStyle(at);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      style.opacity === "0"
    )
      shown = false;
  }
  const label = (
    input?.labels?.[0]?.textContent ??
    node.getAttribute("aria-label") ??
    node.closest("label")?.textContent ??
    node.textContent ??
    ""
  )
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 100);
  // A row that draws its box inside itself, or says it is chosen, as a
  // prompt's options do (aria-selected).
  const inner =
    input || node.hasAttribute("aria-checked")
      ? []
      : Array.from(
          node.querySelectorAll(
            "input[type='checkbox'], input[type='radio'], [role='checkbox'][aria-checked], [role='radio'][aria-checked], [role='switch'][aria-checked]",
          ),
        );
  const drawnBox = inner.length === 1 ? inner[0]! : null;
  return {
    checked: input
      ? input.checked
      : node.hasAttribute("aria-checked")
        ? node.getAttribute("aria-checked") === "true"
        : drawnBox
          ? drawnBox instanceof HTMLInputElement
            ? drawnBox.checked
            : drawnBox.getAttribute("aria-checked") === "true"
          : node.hasAttribute("aria-selected")
            ? node.getAttribute("aria-selected") === "true"
            : null,
    disabled:
      (input?.disabled ?? false) ||
      node.getAttribute("aria-disabled") === "true",
    reachable: shown && hit !== null && (hit === node || node.contains(hit)),
    label,
  };
}

/**
 * Sets a checkbox, radio or switch once and reports what it became. One a
 * person can reach gets a click; a hidden or covered one is activated the way
 * its own label activates it. Nothing waits for it to become clickable: a box
 * that does not change says so at once, with its label, so the model can
 * press the label or try another way.
 */
export async function setPresentToggle(
  locator: Locator,
  checked: boolean,
): Promise<void> {
  const read = () => evaluatePresent(locator, readToggle, undefined);
  let before = await read();
  if (before.checked === checked) return;
  if (before.disabled) throw new Error("The control is disabled.");
  if (!before.reachable) {
    // Off screen or under a sticky bar: bring it, and what sits beside it,
    // to the middle of the view, as a person scrolling to it would.
    await evaluatePresent(
      locator,
      (node) =>
        node.scrollIntoView({
          block: "center",
          inline: "center",
          behavior: "instant",
        }),
      undefined,
    );
    before = await read();
  }
  const activate = () =>
    evaluatePresent(
      locator,
      (node) => {
        (node as HTMLElement).click();
      },
      undefined,
    );
  if (before.reachable) await clickPresent(locator);
  else await activate();
  let after = await read();
  // A click the site did not take on its drawn box: the element's own
  // activation is what its label does.
  if (after.checked !== checked && before.reachable) {
    await activate();
    after = await read();
  }
  if (after.checked === checked || after.checked === null) return;
  const name = before.label ? ` "${before.label}"` : "";
  throw new Error(
    `The box${name} stayed ${after.checked ? "checked" : "unchecked"} after it was pressed${before.reachable ? "" : "; the box itself is hidden or covered on the page"}.`,
  );
}
