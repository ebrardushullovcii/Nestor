export type Point = { x: number; y: number };

export type ClickTarget =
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
export function readClickTarget(target: Node, offset?: Point): ClickTarget {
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
  const isCompositeControlInput = (outer: Element, inner: Element): boolean => {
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
      if (
        assigned.some((assignedNode) => nodeHasTextRectAtPoint(assignedNode))
      ) {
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
          deepHit === assocLabel ? [] : interactivesOnPath(deepHit, assocLabel);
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
