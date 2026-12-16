import type { ApplyWriteResult } from "@nestor/contracts";
import type { ElementHandle, Locator } from "playwright";
import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  finalizeControlResultState,
  readBaseControlResultState,
  type CombinedControlResultBundle,
} from "./control-result-state";
import { readPressability } from "./element-state";

/** Resolve a single ElementHandle without auto-waiting or an extra isConnected round-trip. */
async function resolveSingleControl(locator: Locator) {
  const elements = await locator.elementHandles();
  if (elements.length !== 1) {
    await Promise.all(elements.map((element) => element.dispose()));
    throw new Error("Stale or missing control; observe again.");
  }
  return elements[0]!;
}

/** Resolve once, without Playwright waiting for a vanished observed node to reappear. */
export async function presentControl(locator: Locator) {
  const element = await resolveSingleControl(locator);
  if (!(await element.evaluate((node) => node.isConnected))) {
    await element.dispose();
    throw new Error("Stale or missing control; observe again.");
  }
  return element;
}

const evaluatePresentWrappers = new Map<
  string,
  (
    elements: Element[],
    arg: unknown,
  ) => Promise<{ ok: true; value: unknown } | { ok: false }>
>();

function evaluatePresentWrapperFor<Arg, Result>(
  read: (element: Element, arg: Arg) => Result | Promise<Result>,
) {
  const source = read.toString();
  let wrapper = evaluatePresentWrappers.get(source);
  if (!wrapper) {
    // Only serializes our fixed in-package DOM reader, never page/model code.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const compile = new Function(
      `return async (elements, arg) => {
        if (elements.length !== 1) return { ok: false };
        const element = elements[0];
        if (!element || !element.isConnected) return { ok: false };
        const value = await (${source})(element, arg);
        return { ok: true, value };
      }`,
    ) as () => (
      elements: Element[],
      arg: unknown,
    ) => Promise<{ ok: true; value: unknown } | { ok: false }>;
    wrapper = compile();
    if (evaluatePresentWrappers.size >= 256) evaluatePresentWrappers.clear();
    evaluatePresentWrappers.set(source, wrapper);
  }
  return wrapper;
}

/** Fixed DOM readers use the observed element, never a selector auto-wait. */
export async function evaluatePresent<Arg, Result>(
  locator: Locator,
  read: (element: Element, arg: Arg) => Result | Promise<Result>,
  arg: Arg,
): Promise<Result> {
  if (typeof locator.evaluateAll === "function") {
    const outcome: unknown = await locator.evaluateAll(
      evaluatePresentWrapperFor(read) as Parameters<Locator["evaluateAll"]>[0],
      arg,
    );
    if (
      outcome &&
      typeof outcome === "object" &&
      "ok" in outcome &&
      typeof (outcome as { ok: unknown }).ok === "boolean"
    ) {
      if (!(outcome as { ok: boolean }).ok)
        throw new Error("Stale or missing control; observe again.");
      return (outcome as { ok: true; value: Result }).value;
    }
  }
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
      blockerDescription?: string;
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
  const interactiveSelector =
    "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='switch'], [role='tab'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio'], [role='option'], [role='combobox'], [role='treeitem'], [onclick], [tabindex]:not([tabindex='-1'])";
  const nativeActionSelector =
    "a[href], button, input:not([type='hidden']), select, textarea, summary";
  const toggleInputSelector =
    "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio'], [role='switch']";
  const isInteractive = (el: Element): boolean =>
    el.matches(interactiveSelector) ||
    (el instanceof HTMLLabelElement && el.control !== null);
  const isVisibleElement = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const normalizeLabel = (value: string | null | undefined): string =>
    (value ?? "").replace(/\s+/gu, " ").trim().toLowerCase();
  const hasConflictingLabel = (outer: Element, inner: Element): boolean => {
    const outerLabel = normalizeLabel(outer.getAttribute("aria-label"));
    if (!outerLabel) return false;
    const innerAria = normalizeLabel(inner.getAttribute("aria-label"));
    if (innerAria) return outerLabel !== innerAria;
    const innerText = normalizeLabel(inner.textContent);
    return Boolean(innerText && innerText !== outerLabel);
  };
  const isTextEntryControl = (el: Element): boolean => {
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) {
      const type = (el.getAttribute("type") ?? "text").toLowerCase();
      return (
        type === "" ||
        type === "text" ||
        type === "search" ||
        type === "email" ||
        type === "tel" ||
        type === "url" ||
        type === "number"
      );
    }
    return el.matches(
      "[contenteditable='true'], [role='textbox'], [role='searchbox']",
    );
  };
  const isCompositeInputContainer = (el: Element): boolean =>
    !el.matches(
      "button, a[href], summary, input, select, textarea, [role='button'], [role='link'], [role='tab'], [role='menuitem']",
    ) &&
    el.matches(
      "[role='combobox'], [role='searchbox'], [role='textbox'], [role='spinbutton'], [aria-haspopup='listbox' i], [aria-haspopup='tree' i], [aria-haspopup='grid' i], [aria-haspopup='menu' i]",
    );
  const isCompositeToggleContainer = (el: Element): boolean =>
    !el.matches(
      "button, a[href], summary, input, select, textarea, [role='button'], [role='link'], [role='tab'], [role='menuitem']",
    ) &&
    el.matches(
      "[role='checkbox'], [role='radio'], [role='switch'], [role='option'], [role='treeitem'], [role='menuitemcheckbox'], [role='menuitemradio']",
    );
  const interactivesOnPath = (
    from: Element,
    stopExclusive: Element,
  ): Element[] => {
    const found: Element[] = [];
    for (
      let cur: Element | null = from;
      cur && cur !== stopExclusive;
      cur = flatParent(cur)
    ) {
      if (isInteractive(cur)) found.push(cur);
    }
    return found;
  };
  const hasOwnNonSlotText = (container: Element): boolean => {
    const walk = (el: Element): boolean => {
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (child.textContent?.trim()) return true;
        } else if (child instanceof Element) {
          const tag = child.localName;
          if (
            tag === "slot" ||
            tag === "style" ||
            tag === "script" ||
            tag === "template"
          ) {
            continue;
          }
          const style = getComputedStyle(child);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse"
          ) {
            continue;
          }
          if (walk(child)) return true;
        }
      }
      return false;
    };
    return walk(container);
  };
  const hasOwnContentOutside = (
    container: Element,
    inner: Element,
  ): boolean => {
    const walk = (el: Element): boolean => {
      for (const child of Array.from(el.childNodes)) {
        if (child === inner) continue;
        if (child.nodeType === Node.TEXT_NODE) {
          if (child.textContent?.trim()) return true;
        } else if (child instanceof Element) {
          const tag = child.localName;
          if (tag === "style" || tag === "script" || tag === "template") {
            continue;
          }
          const style = getComputedStyle(child);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse"
          ) {
            continue;
          }
          if (child.contains(inner)) {
            if (walk(child)) return true;
          } else {
            if (
              child.matches("svg, img, canvas, video, picture") &&
              isVisibleElement(child)
            ) {
              return true;
            }
            if (walk(child)) return true;
          }
        }
      }
      return false;
    };
    return walk(container);
  };
  const isSoleShadowImplementation = (
    host: Element,
    inner: Element,
  ): boolean => {
    if (!host.shadowRoot) return false;
    if (hasConflictingLabel(host, inner)) return false;
    const innerRoot = inner.getRootNode();
    if (!(innerRoot instanceof ShadowRoot)) return false;
    const interactivesInRoot = Array.from(
      innerRoot.querySelectorAll(interactiveSelector),
    ).filter((el) => isVisibleElement(el));
    if (interactivesInRoot.length !== 1 || interactivesInRoot[0] !== inner) {
      return false;
    }
    const slots = Array.from(innerRoot.querySelectorAll("slot"));
    if (slots.length > 0 && !slots.some((slot) => inner.contains(slot))) {
      return false;
    }
    for (let root: ShadowRoot = innerRoot; ; ) {
      if (root === host.shadowRoot) return true;
      const parentRoot = root.host.getRootNode();
      if (!(parentRoot instanceof ShadowRoot)) return false;
      const parentInteractives = Array.from(
        parentRoot.querySelectorAll(interactiveSelector),
      ).filter((el) => isVisibleElement(el));
      if (parentInteractives.length > 0) return false;
      root = parentRoot;
    }
  };
  const isCompositeControlInput = (
    outer: Element,
    inner: Element,
  ): boolean => {
    if (!isCompositeInputContainer(outer) || !isTextEntryControl(inner)) {
      return false;
    }
    for (
      let cur = flatParent(inner);
      cur && cur !== outer;
      cur = flatParent(cur)
    ) {
      if (cur.matches("dialog, [role='dialog'], [role='alertdialog']")) {
        return false;
      }
    }
    const innerRoot = inner.getRootNode() as Document | ShadowRoot;
    const textControlsInOuter = Array.from(
      innerRoot.querySelectorAll(
        "input:not([type='hidden']), textarea, [contenteditable='true'], [role='textbox'], [role='searchbox']",
      ),
    ).filter(
      (el) =>
        el !== outer &&
        composedContains(outer, el) &&
        isTextEntryControl(el) &&
        isVisibleElement(el),
    );
    return textControlsInOuter.length === 1 && textControlsInOuter[0] === inner;
  };
  const isCompositeControlToggle = (
    outer: Element,
    inner: Element,
  ): boolean => {
    if (!isCompositeToggleContainer(outer)) return false;
    const toggle =
      inner instanceof HTMLLabelElement && inner.control
        ? inner.control
        : inner;
    if (!toggle.matches(toggleInputSelector)) return false;
    const toggleRoot = toggle.getRootNode() as Document | ShadowRoot;
    const togglesInOuter = Array.from(
      toggleRoot.querySelectorAll(toggleInputSelector),
    ).filter(
      (el) =>
        el !== outer &&
        composedContains(outer, el) &&
        (el === toggle || isVisibleElement(el)),
    );
    return togglesInOuter.length === 1 && togglesInOuter[0] === toggle;
  };
  const isSoleSlottedFace = (outer: Element, inner: Element): boolean => {
    const slot = inner.assignedSlot;
    if (!slot || !composedContains(outer, slot)) return false;
    if (!(outer.getRootNode() instanceof ShadowRoot)) return false;
    const assignedInteractives = slot
      .assignedElements({ flatten: true })
      .filter((el) => isInteractive(el) && isVisibleElement(el));
    if (
      assignedInteractives.length !== 1 ||
      assignedInteractives[0] !== inner
    ) {
      return false;
    }
    if (hasOwnNonSlotText(outer)) return false;
    if (hasConflictingLabel(outer, inner)) return false;
    return true;
  };
  const isSoleWrapperImplementation = (
    outer: Element,
    inner: Element,
  ): boolean => {
    if (outer.matches(nativeActionSelector)) return false;
    if (outer.getRootNode() !== inner.getRootNode()) return false;
    const interactivesInOuter = Array.from(
      outer.querySelectorAll(interactiveSelector),
    ).filter((el) => isVisibleElement(el));
    if (interactivesInOuter.length !== 1 || interactivesInOuter[0] !== inner) {
      return false;
    }
    if (hasOwnContentOutside(outer, inner)) return false;
    if (hasConflictingLabel(outer, inner)) return false;
    return true;
  };
  const isSameControlStep = (outer: Element, inner: Element): boolean =>
    (outer instanceof HTMLLabelElement && outer.control === inner) ||
    isSoleShadowImplementation(outer, inner) ||
    isCompositeControlInput(outer, inner) ||
    isCompositeControlToggle(outer, inner) ||
    isSoleSlottedFace(outer, inner) ||
    isSoleWrapperImplementation(outer, inner);
  const findAssociatedLabel = (
    hit: Element,
    targetControl: Element,
  ): HTMLLabelElement | null => {
    for (let cur: Element | null = hit; cur; cur = flatParent(cur)) {
      if (cur instanceof HTMLLabelElement && cur.control === targetControl) {
        return cur;
      }
    }
    return null;
  };
  const findEnclosingSlotInteractive = (el: Element): Element | null => {
    for (let cur: Element | null = flatParent(el); cur; cur = flatParent(cur)) {
      if (cur instanceof HTMLSlotElement) {
        const slotInteractive = cur.closest(
          "button, a[href], label, [role='button'], [role='link']",
        );
        if (
          slotInteractive &&
          (!(slotInteractive instanceof HTMLLabelElement) ||
            slotInteractive.control === el)
        ) {
          return slotInteractive;
        }
      }
    }
    return null;
  };
  const nodeHasTextRectAtPoint = (candidate: Node): boolean => {
    if (candidate.nodeType === Node.TEXT_NODE) {
      if (!candidate.textContent) return false;
      const range = document.createRange();
      range.selectNodeContents(candidate);
      for (const r of Array.from(range.getClientRects())) {
        if (
          point.x >= r.left - 2 &&
          point.x <= r.right + 2 &&
          point.y >= r.top - 2 &&
          point.y <= r.bottom + 2
        ) {
          return true;
        }
      }
      return false;
    }
    if (
      candidate instanceof Element &&
      getComputedStyle(candidate).display === "contents"
    ) {
      return Array.from(candidate.childNodes).some((child) =>
        nodeHasTextRectAtPoint(child),
      );
    }
    return false;
  };
  const resolveSlottedTextHostInShadow = (
    shadow: ShadowRoot,
    host: Element,
  ): Element | null => {
    const candidates: Element[] = [];
    for (const slot of Array.from(shadow.querySelectorAll("slot"))) {
      const assigned = slot.assignedNodes({ flatten: true });
      if (assigned.some((assignedNode) => nodeHasTextRectAtPoint(assignedNode))) {
        const targetEl = slot.parentElement ?? slot;
        if (targetEl !== host && !candidates.includes(targetEl)) {
          candidates.push(targetEl);
        }
      }
    }
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0]!;
    if (typeof shadow.elementsFromPoint === "function") {
      const stack = shadow.elementsFromPoint(point.x, point.y);
      for (const el of stack) {
        if (el.getRootNode() !== shadow) continue;
        for (const candidate of candidates) {
          if (el === candidate || candidate.contains(el)) {
            return candidate;
          }
        }
      }
    }
    return candidates[0]!;
  };
  const resolveDeepestHit = (start: Element): Element => {
    const seen = new Set<Element>([start]);
    let current: Element = start;
    for (let depth = 0; depth < 32; depth += 1) {
      const shadow = current.shadowRoot;
      if (!shadow) break;
      let inner = shadow.elementFromPoint(point.x, point.y);
      // When the click point lands on a light-DOM text node assigned to a
      // <slot> inside this shadow tree, shadow.elementFromPoint retargets the
      // text node to its light-DOM host ancestor instead of the shadow element
      // containing the slot. Resolve to the slot's owner in paint order only
      // when an assigned text node actually spans the hit point.
      if (!inner || inner === current || composedContains(inner, current)) {
        inner = resolveSlottedTextHostInShadow(shadow, current);
      }
      if (!inner || seen.has(inner)) break;
      seen.add(inner);
      current = inner;
    }
    return current;
  };

  const shadowRootHasVisibleInteractive = (root: ShadowRoot): boolean =>
    Array.from(root.querySelectorAll(interactiveSelector)).some((el) =>
      isVisibleElement(el),
    );

  const isShadowOverlayBlockingInteractive = (
    host: Element,
    hit: Element,
  ): boolean => {
    if (!host.shadowRoot) return false;
    const hitRoot = hit.getRootNode();
    if (!(hitRoot instanceof ShadowRoot)) return false;
    let insideHostShadow = false;
    for (let root: ShadowRoot = hitRoot; ; ) {
      if (root === host.shadowRoot) {
        insideHostShadow = true;
        break;
      }
      const parentRoot = root.host.getRootNode();
      if (!(parentRoot instanceof ShadowRoot)) break;
      root = parentRoot;
    }
    if (!insideHostShadow) return false;
    if (typeof hitRoot.elementsFromPoint === "function") {
      const stack = hitRoot.elementsFromPoint(point.x, point.y);
      const hitIdx = stack.indexOf(hit);
      if (hitIdx !== -1) {
        for (let i = hitIdx + 1; i < stack.length; i += 1) {
          const below = stack[i]!;
          if (
            below.getRootNode() === hitRoot &&
            below !== host &&
            isInteractive(below) &&
            isVisibleElement(below) &&
            !composedContains(below, hit)
          ) {
            return true;
          }
        }
      }
    }
    return (
      shadowRootHasVisibleInteractive(hitRoot) &&
      hit.closest("dialog, [role='dialog'], [role='alertdialog'], aside") !==
        null
    );
  };

  // Resolve the deepest composed-tree element receiving a click at this point.
  const docHit = document.elementFromPoint(point.x, point.y);
  if (!docHit) return noPoint;
  const deepHit = resolveDeepestHit(docHit);

  let blocker: Element | null = null;
  let internalBlocker = false;
  if (deepHit !== node) {
    if (composedContains(node, deepHit)) {
      const nested = interactivesOnPath(deepHit, node);
      if (nested.length > 0) {
        const chain = [...nested].reverse();
        let currentOuter: Element = node;
        let allowed = true;
        for (let i = 0; i < chain.length; i += 1) {
          const nextInner = chain[i]!;
          if (
            currentOuter instanceof HTMLLabelElement &&
            currentOuter.control === chain[chain.length - 1]
          ) {
            break;
          }
          if (!isSameControlStep(currentOuter, nextInner)) {
            allowed = false;
            break;
          }
          currentOuter = nextInner;
        }
        if (!allowed) {
          blocker = nested[0]!;
          internalBlocker = true;
        }
      } else if (isShadowOverlayBlockingInteractive(node, deepHit)) {
        blocker = deepHit;
        internalBlocker = true;
      }
    } else {
      const assocLabel = findAssociatedLabel(deepHit, node);
      if (assocLabel) {
        const nested =
          deepHit === assocLabel
            ? []
            : interactivesOnPath(deepHit, assocLabel);
        if (nested.length > 0) {
          blocker = nested[0]!;
          internalBlocker = true;
        }
      } else {
        const slotInteractive = findEnclosingSlotInteractive(node);
        if (
          slotInteractive &&
          (deepHit === slotInteractive ||
            composedContains(slotInteractive, deepHit))
        ) {
          const nested =
            deepHit === slotInteractive
              ? []
              : interactivesOnPath(deepHit, slotInteractive);
          if (nested.length > 0) {
            blocker = nested[0]!;
            internalBlocker = true;
          }
        } else {
          blocker = deepHit;
        }
      }
    }
  }

  if (blocker) {
    const effectiveBlocker =
      blocker instanceof HTMLSlotElement
        ? (flatParent(blocker) ?? blocker)
        : blocker;
    let covering: Element = effectiveBlocker;
    for (
      let cur: Element | null = effectiveBlocker;
      cur;
      cur = cur.parentElement
    ) {
      if (cur === node || composedContains(cur, node)) break;
      if (cur.matches("dialog, [role='dialog'], [aria-label], [id]")) {
        covering = cur;
        break;
      }
    }
    const label = covering.getAttribute("aria-label")?.trim();
    const name = label
      ? `"${label}"`
      : covering.id
        ? `<${covering.localName} id="${covering.id}">`
        : `<${covering.localName}>`;
    const dialogCover = internalBlocker
      ? null
      : blocker.closest("dialog, [role='dialog'], [role='alertdialog'], aside");
    const descriptionSource =
      dialogCover &&
      dialogCover !== node &&
      !composedContains(dialogCover, node)
        ? dialogCover
        : covering;
    const coveringText = (descriptionSource.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
    const blockerDescription = label
      ? coveringText && coveringText !== label
        ? `"${label}" (${coveringText})`
        : `"${label}"`
      : coveringText || name;
    const isFullViewport = (r: DOMRect) =>
      r.width >= innerWidth * 0.85 && r.height >= innerHeight * 0.85;
    const isPopoverOpen = (el: Element) => {
      try {
        return el.matches(":popover-open");
      } catch {
        return false;
      }
    };
    const isModalOrAlert = (el: Element): boolean => {
      for (let at: Element | null = el; at; at = flatParent(at)) {
        if (
          at.matches(
            "dialog[open], [role='dialog'][aria-modal='true'], [role='alertdialog']",
          )
        ) {
          return true;
        }
      }
      return false;
    };
    let dismissiblePopup = false;
    if (!internalBlocker && !isModalOrAlert(blocker)) {
      let popupRoot: Element | null = null;
      let blockedByLandmarkOrBackdrop = false;
      for (
        let at: Element | null = blocker;
        at && at !== document.body && at !== document.documentElement;
        at = flatParent(at)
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
      blockerDescription,
      covered: true,
      ...(dismissiblePopup ? { dismissiblePopup: true as const } : {}),
      framed: window !== window.top,
    };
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

// Fixed in-package browser reader combining pressability check and click target
// inspection into one CDP evaluation.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const readClickTargetWithPressability = (new Function(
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
) => ClickTarget & { pressabilityError?: true }) ();

// Fixed in-package browser helper combining instant scrollIntoView,
// synchronous layout flush (avoiding rAF stalls on hidden Electron tabs),
// and click-target inspection in one CDP evaluation.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const scrollAndReadClickTarget = (new Function(
  `return (target, block) => {
    const node = target;
    if (!node.isConnected) return { error: "Stale or missing control; observe again." };
    node.scrollIntoView({ block, inline: block, behavior: "instant" });
    node.getBoundingClientRect();
    return (${readClickTarget.toString()})(node, undefined);
  }`,
) as () => (target: Node, block: ScrollLogicalPosition) => ClickTarget)();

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

async function inspectClickTarget(
  element: ElementHandle,
  checkPressability = false,
): Promise<ClickTarget & { pressabilityError?: true }> {
  const target = checkPressability
    ? await element.evaluate(readClickTargetWithPressability, undefined)
    : await element.evaluate(readClickTarget, undefined);
  return verifyFramedClickTarget(element, target);
}

async function scrollAndInspectClickTarget(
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
      const trigger = await comboboxTriggerForFailure(element, Boolean(target.noPoint));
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
    await new Promise((resolve) => setTimeout(resolve, 0));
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

async function comboboxTriggerForFailure(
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

/**
 * Presses the observed element once. If it is off-screen, scroll it into
 * view; if its click point is covered, centre it. Then check again and
 * report any remaining obstruction without waiting for it to clear.
 */
export async function clickPresent(
  locator: Locator,
  signal?: AbortSignal,
  options?: { checkPressability?: boolean },
): Promise<void> {
  let element = await resolveSingleControl(locator);
  try {
    let target = await inspectClickTarget(
      element,
      Boolean(options?.checkPressability),
    );
    if ("error" in target && target.pressabilityError) {
      throw new Error(target.error);
    }
    let switchedToComboboxTrigger = false;
    for (const block of ["nearest", "center"] as const) {
      if (!("error" in target)) break;
      if (block !== ("covered" in target ? "center" : "nearest")) continue;
      // Scrolling with behavior: "instant" settles normal layout synchronously
      // via getBoundingClientRect() without waiting on requestAnimationFrame
      // (which stalls ~32ms on hidden Electron tabs); only sleep 100ms if the
      // target is still unreachable (e.g. a virtualized list redrawing on scroll).
      target = await scrollAndInspectClickTarget(element, block);
      if (
        "error" in target &&
        target.error === "Stale or missing control; observe again."
      ) {
        await element.dispose();
        element = await resolveSingleControl(locator);
        target = await inspectClickTarget(element);
      }
      if (
        "error" in target &&
        (target.noPoint || target.covered) &&
        !target.dismissiblePopup
      ) {
        // Composite comboboxes (e.g. react-select) place an invisible/subpixel
        // dummy input off-screen or layer their own placeholder over the narrow
        // input inside the control box. Resolve the outer trigger immediately
        // instead of sleeping 100ms on an input scrolling can never uncover.
        const trigger = await comboboxTriggerForFailure(
          element,
          Boolean(target.noPoint),
        );
        if (trigger) {
          const triggerTarget = await inspectClickTarget(trigger);
          if (!("error" in triggerTarget)) {
            await element.dispose();
            element = trigger;
            target = triggerTarget;
            switchedToComboboxTrigger = true;
            break;
          }
          const scrolledTriggerTarget = await scrollAndInspectClickTarget(
            trigger,
            "center",
          );
          if (!("error" in scrolledTriggerTarget)) {
            await element.dispose();
            element = trigger;
            target = scrolledTriggerTarget;
            switchedToComboboxTrigger = true;
            break;
          }
          await trigger.dispose();
        }
      }
      if ("error" in target) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        await element.dispose();
        element = await resolveSingleControl(locator);
        target = await inspectClickTarget(element);
      }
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
        await new Promise((resolve) => setTimeout(resolve, 80));
        await element.dispose();
        element = await presentControl(locator);
        target = await inspectClickTarget(element);
      }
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
          if ("error" in target && target.covered) {
            await new Promise((resolve) => setTimeout(resolve, 80));
            await element.dispose();
            element = await presentControl(locator);
            target = await inspectClickTarget(element);
          }
        }
      }
    }
    if (
      !switchedToComboboxTrigger &&
      "error" in target &&
      (target.noPoint || target.covered)
    ) {
      // A combobox can draw a visible trigger around a zero/subpixel input or
      // render its own placeholder over a narrow search input inside the box.
      const trigger = await comboboxTriggerForFailure(
        element,
        Boolean(target.noPoint),
      );
      if (trigger) {
        await element.dispose();
        element = trigger;
        target = await inspectClickTarget(element);
        if ("error" in target) {
          target = await scrollAndInspectClickTarget(element, "center");
          if ("error" in target) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            target = await inspectClickTarget(element);
          }
        }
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
  // Custom React radio/checkbox pills (e.g. Workable) sometimes render a
  // hidden native input inside a visible [role='radio'][aria-checked] wrapper
  // and update only the wrapper's aria-checked attribute on click.
  const enclosingAriaToggle =
    input && !shown
      ? node.parentElement?.closest(
          "[role='checkbox'][aria-checked], [role='radio'][aria-checked], [role='switch'][aria-checked]",
        )
      : null;
  return {
    checked: input
      ? input.checked ||
        enclosingAriaToggle?.getAttribute("aria-checked") === "true"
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

// Lightweight combined browser evaluators (~4KB instead of ~65KB) for
// setPresentToggle: avoids embedding 60KB of readClickTarget/combobox readers.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const readToggleAndTarget = (new Function(
  `return (node, arg) => {
    if (!node.isConnected) return { stale: true };
    const toggle = (${readToggle.toString()})(node);
    let fastPosition = null;
    if (toggle.checked !== arg.wanted && !toggle.disabled && toggle.reachable && window === window.top) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        fastPosition = { x: box.width / 2, y: box.height / 2 };
      }
    }
    const base = toggle.checked === arg.wanted
      ? (${readBaseControlResultState.toString()})(node, arg.stateArg.listboxTriggerSelector)
      : null;
    return {
      stale: false,
      toggle,
      fastPosition,
      bundle: base ? { base, custom: null, ownListboxItems: null } : null,
    };
  }`,
) as () => (
  node: Element,
  arg: { wanted: boolean; stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG },
) =>
  | { stale: true }
  | {
      stale: false;
      toggle: ToggleFacts;
      fastPosition: Point | null;
      bundle: CombinedControlResultBundle | null;
    })();

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const scrollAndReadToggleAndTarget = (new Function(
  `return (node) => {
    if (!node.isConnected) return { stale: true };
    node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const toggle = (${readToggle.toString()})(node);
    let fastPosition = null;
    if (toggle.reachable && window === window.top) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        fastPosition = { x: box.width / 2, y: box.height / 2 };
      }
    }
    return { stale: false, toggle, fastPosition };
  }`,
) as () => (
  node: Element,
) =>
  | { stale: true }
  | { stale: false; toggle: ToggleFacts; fastPosition: Point | null })();

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const readToggleAndControlState = (new Function(
  `return (node, arg) => {
    if (!node.isConnected) return { stale: true };
    const toggle = (${readToggle.toString()})(node);
    const base = (${readBaseControlResultState.toString()})(node, arg.stateArg.listboxTriggerSelector);
    return { stale: false, toggle, bundle: { base, custom: null, ownListboxItems: null } };
  }`,
) as () => (
  node: Element,
  arg: { stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG },
) =>
  | { stale: true }
  | {
      stale: false;
      toggle: ToggleFacts;
      bundle: CombinedControlResultBundle;
    })();

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const activateAndReadToggleState = (new Function(
  `return async (node, arg) => {
    if (!node.isConnected) return { stale: true };
    node.click();
    await Promise.resolve();
    if (!node.isConnected) return { stale: true };
    const toggle = (${readToggle.toString()})(node);
    const base = (${readBaseControlResultState.toString()})(node, arg.stateArg.listboxTriggerSelector);
    return { stale: false, toggle, bundle: { base, custom: null, ownListboxItems: null } };
  }`,
) as () => (
  node: Element,
  arg: { stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG },
) => Promise<
  | { stale: true }
  | {
      stale: false;
      toggle: ToggleFacts;
      bundle: CombinedControlResultBundle;
    }
>)();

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
): Promise<NonNullable<ApplyWriteResult["controlState"]>> {
  const readState = async (handle?: ElementHandle) => {
    if (handle) {
      const res = await handle
        .evaluate(readToggleAndControlState, {
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        })
        .catch(() => ({ stale: true as const }));
      if (!res.stale) return res;
    }
    const res = await evaluatePresent(locator, readToggleAndControlState, {
      stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
    });
    if (res.stale) throw new Error("Stale or missing control; observe again.");
    return res;
  };
  let element = await resolveSingleControl(locator);
  try {
    const initial = await element.evaluate(readToggleAndTarget, {
      wanted: checked,
      stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
    });
    if (initial.stale) {
      throw new Error("Stale or missing control; observe again.");
    }
    let before = initial.toggle;
    let fastPosition = initial.fastPosition;
    if (before.checked === checked) {
      return finalizeControlResultState(initial.bundle);
    }
    if (before.disabled) throw new Error("The control is disabled.");
    if (!before.reachable) {
      // Off screen or under a sticky bar: bring it, and what sits beside it,
      // to the middle of the view, as a person scrolling to it would.
      const scrolled = await element.evaluate(scrollAndReadToggleAndTarget);
      if (scrolled.stale) {
        await element.dispose();
        element = await resolveSingleControl(locator);
        const reread = await element.evaluate(readToggleAndTarget, {
          wanted: checked,
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        });
        if (reread.stale)
          throw new Error("Stale or missing control; observe again.");
        before = reread.toggle;
        fastPosition = reread.fastPosition;
      } else {
        before = scrolled.toggle;
        fastPosition = scrolled.fastPosition;
      }
    }
    let afterRes: {
      toggle: ToggleFacts;
      bundle: CombinedControlResultBundle;
    };
    if (before.reachable) {
      if (fastPosition) {
        await element.click({
          timeout: 0,
          force: true,
          scroll: "none",
          position: fastPosition,
        });
      } else {
        await clickPresent(locator);
      }
      afterRes = await readState(element);
    } else {
      const activated = await element
        .evaluate(activateAndReadToggleState, {
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        })
        .catch(() => ({ stale: true as const }));
      afterRes = activated.stale ? await readState() : activated;
    }
    // A click the site did not take on its drawn box: the element's own
    // activation is what its label does.
    if (afterRes.toggle.checked !== checked && before.reachable) {
      const activated = await element
        .evaluate(activateAndReadToggleState, {
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        })
        .catch(() => ({ stale: true as const }));
      afterRes = activated.stale ? await readState() : activated;
    }
    // Custom-styled radio/checkbox pills (e.g. Workable YES/NO cards) often hide
    // the native input or wrap a descendant label inside [role='radio'] and bind
    // React handlers on that visible label.
    if (afterRes.toggle.checked !== checked) {
      let labelHandle: ElementHandle | null = null;
      const handle = await element.evaluateHandle((node) => {
        const input =
          node instanceof HTMLInputElement &&
          (node.type === "checkbox" || node.type === "radio")
            ? node
            : null;
        const descendantLabels =
          node instanceof Element &&
          node.matches("[role='radio'], [role='checkbox'], [role='switch']")
            ? Array.from(node.querySelectorAll("label"))
            : [];
        const candidates = [
          ...(input?.labels ? Array.from(input.labels) : []),
          node instanceof Element ? node.closest("label") : null,
          ...(descendantLabels.length === 1 ? descendantLabels : []),
        ].filter((candidate): candidate is HTMLLabelElement =>
          Boolean(candidate),
        );
        for (const label of candidates) {
          const rect = label.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const style = getComputedStyle(label);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse" ||
            style.opacity === "0"
          )
            continue;
          return label;
        }
        return null;
      });
      labelHandle = handle.asElement();
      if (!labelHandle) await handle.dispose();
      if (labelHandle) {
        try {
          await labelHandle.evaluate((node) =>
            (node as Element).scrollIntoView({
              block: "center",
              inline: "center",
              behavior: "instant",
            }),
          );
          const labelTarget = await inspectClickTarget(labelHandle);
          if (!("error" in labelTarget)) {
            await labelHandle.click({
              timeout: 0,
              force: true,
              scroll: "none",
              position: labelTarget.position,
            });
            afterRes = await readState(element);
          }
        } finally {
          await labelHandle.dispose();
        }
      }
    }
    if (afterRes.toggle.checked === checked || afterRes.toggle.checked === null)
      return finalizeControlResultState(afterRes.bundle);
    const name = before.label ? ` "${before.label}"` : "";
    throw new Error(
      `The box${name} stayed ${afterRes.toggle.checked ? "checked" : "unchecked"} after it was pressed${before.reachable ? "" : "; the box itself is hidden or covered on the page"}.`,
    );
  } finally {
    await element.dispose();
  }
}
