export interface CustomComboboxState {
  selectedOptionLabel: string;
  selectedItems: string[];
  hasSeparateSelection: boolean;
  compositeVisible: boolean;
  unreadable: boolean;
  opaqueBackingValue: string;
}

/** Self-contained DOM reader, shared by page observation and selection checks. */
export function collectCustomComboboxStates(
  elements: Element[],
  selected: number[],
): Array<readonly [number, CustomComboboxState | null]> {
  const wanted = new Set(selected);
  const opaqueId =
    /^(?:(?=\d*[a-f])[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/iu;
  const isPlaceholderText = (text: string) =>
    /^(?:(?:please\s+)?(?:select|choose|pick)(?:\s+(?:one|an? (?:option|answer|value|item)))?)?[\s.…]*$/iu.test(
      text,
    );
  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const computedStyle = (node: Element): CSSStyleDeclaration => {
    let style = styleCache.get(node);
    if (!style) {
      style = getComputedStyle(node);
      styleCache.set(node, style);
    }
    return style;
  };
  const drawnCache = new Map<Element, boolean>();
  const drawn = (node: Element): boolean => {
    const cached = drawnCache.get(node);
    if (cached !== undefined) return cached;
    let ok = false;
    if (
      !node.closest('[hidden], [inert], [aria-hidden="true"]') &&
      node.getClientRects().length > 0
    ) {
      const style = computedStyle(node);
      ok = style.visibility !== "hidden" && style.opacity !== "0";
    }
    drawnCache.set(node, ok);
    return ok;
  };
  const visuallyRendered = (node: Element): boolean => {
    if (node.getClientRects().length === 0) return false;
    if (node.closest("[hidden], [inert]")) return false;
    for (let cur: Element | null = node; cur; cur = cur.parentElement) {
      const style = computedStyle(cur);
      if (
        style.visibility === "hidden" ||
        style.display === "none" ||
        style.opacity === "0"
      ) {
        return false;
      }
    }
    return true;
  };
  const classText = (node: Element): string =>
    typeof node.className === "string"
      ? node.className
      : (node.getAttribute("class") ?? "");
  const inPopup = (node: Element, target: Element) => {
    const popup = node.closest(
      "[role='listbox'], [role='menu'], [role='tree'], [role='dialog']",
    );
    return Boolean(popup && !popup.contains(target));
  };
  const shownText = (node: Element): string => {
    const clone = node.cloneNode(true) as Element;
    for (const hidden of clone.querySelectorAll(
      "svg, [aria-hidden='true'], script, style, noscript, template",
    )) {
      hidden.remove();
    }
    return (clone.textContent ?? "").replace(/\s+/gu, " ").trim();
  };
  const cleanChipText = (node: HTMLElement): string => {
    const clone = node.cloneNode(true) as HTMLElement;
    for (const noise of clone.querySelectorAll(
      "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
    )) {
      noise.remove();
    }
    const raw = (clone.textContent ?? "").trim() || (node.innerText ?? "");
    return raw
      .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
      .replace(/^\s*[×✕✖✗✘]\s*/u, "")
      .replace(/\s*[×✕✖✗✘]\s*$/u, "")
      .replace(/\s+/gu, " ")
      .trim();
  };
  const hasValueCandidateVisual = (node: Element): boolean => {
    if (Boolean(node.shadowRoot) || node.tagName.includes("-")) return true;
    if (
      drawn(node) &&
      (node.matches("svg, img, canvas, picture, object, embed") ||
        getComputedStyle(node).backgroundImage !== "none")
    ) {
      return true;
    }
    for (const child of node.querySelectorAll("*")) {
      if (!visuallyRendered(child)) continue;
      if (
        Boolean(child.shadowRoot) ||
        child.tagName.includes("-") ||
        child.matches("svg, img, canvas, picture, object, embed") ||
        getComputedStyle(child).backgroundImage !== "none"
      ) {
        return true;
      }
    }
    return false;
  };
  // A decorative chevron/caret SVG on an empty dropdown button is NOT positive
  // evidence of a selection. Only mark a trigger unreadable when there is
  // positive non-text selection evidence (shadow/custom element, explicit
  // selected/value state, canvas/non-decorative image, or flag/swatch visual).
  const decorativeIconPattern =
    /\b(?:chevron|caret|arrow|dropdown|expand|collapse)\b/iu;
  const positiveSelectionVisualSelector =
    "[class*='flag' i], [class*='swatch' i], [class*='selected' i], [data-flag], [data-color], [data-swatch], [data-selected='true']";
  const hasPositiveNonTextSelection = (node: Element): boolean => {
    if (Boolean(node.shadowRoot) || node.tagName.includes("-")) return true;
    if (
      (node instanceof HTMLButtonElement && node.value.trim().length > 0) ||
      Boolean((node.getAttribute("data-value") ?? "").trim()) ||
      Boolean((node.getAttribute("data-selected-value") ?? "").trim()) ||
      node.getAttribute("data-selected") === "true" ||
      node.getAttribute("data-has-value") === "true"
    ) {
      return true;
    }
    for (const child of node.querySelectorAll("*")) {
      if (!visuallyRendered(child)) continue;
      if (Boolean(child.shadowRoot) || child.tagName.includes("-")) return true;
      if (child.matches("canvas, picture, object, embed")) return true;
      if (child.matches("img")) {
        const meta = `${classText(child)} ${child.getAttribute("alt") ?? ""} ${child.getAttribute("src") ?? ""}`;
        if (!decorativeIconPattern.test(meta)) return true;
      }
      if (child.matches(positiveSelectionVisualSelector)) {
        const style = getComputedStyle(child);
        if (
          child.matches("svg, img, canvas, picture") ||
          [...child.querySelectorAll("svg, img, canvas, picture")].some(
            visuallyRendered,
          ) ||
          style.backgroundImage !== "none" ||
          (style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
            style.backgroundColor !== "transparent")
        ) {
          return true;
        }
      }
    }
    return false;
  };
  const fieldSelector =
    "input:not([type='hidden']):not([type='submit']):not([type='button']), textarea, select, [role='combobox'], [contenteditable='true'], :is(button, input[type='button'], [role='button'])[aria-haspopup='listbox' i]";
  const findSingleFieldBox = (element: Element): Element | null => {
    let box: Element | null = null;
    for (
      let ancestor = element.parentElement, depth = 0;
      ancestor &&
      depth < 4 &&
      !ancestor.matches(
        "form, main, body, html, fieldset, [role='form'], dialog, [role='dialog']",
      );
      ancestor = ancestor.parentElement, depth += 1
    ) {
      const otherVisibleField = [
        ...ancestor.querySelectorAll(fieldSelector),
      ].some(
        (field) =>
          field !== element &&
          !element.contains(field) &&
          !field.contains(element) &&
          drawn(field),
      );
      if (otherVisibleField) break;
      box = ancestor;
    }
    return box;
  };
  const isReactSelectOrPickerControlClass = (node: Element): boolean =>
    /(?:^|\s)(?:css-[\da-z]+-control|[\w-]*(?:select|combobox|picker|dropdown|autocomplete|multiselect)[\w-]*-control)(?:\s|$)/iu.test(
      classText(node),
    );
  const findPickerRoot = (target: Element): Element | null => {
    for (
      let node: Element | null = target;
      node &&
      !node.matches(
        "form, main, body, html, fieldset, [role='form'], dialog, [role='dialog']",
      );
      node = node.parentElement
    ) {
      if (
        node.matches(
          "[data-prompt], [data-automation-id*='multiSelect' i], [data-automation-id*='selectWidget' i], [class*='__control'], .select-shell, [class*='select-shell']",
        ) ||
        isReactSelectOrPickerControlClass(node)
      ) {
        return node;
      }
    }
    return null;
  };

  return elements.map((element, index) => {
    if (!wanted.has(index)) return [index, null] as const;
    const isListboxTrigger = element.matches(
      ":is(button, input[type='button'], [role='button'])[aria-haspopup='listbox' i]",
    );
    const isNonInputCombobox =
      element.getAttribute("role")?.toLowerCase() === "combobox" &&
      !(
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        (element as HTMLElement).isContentEditable
      );
    const isPickerControl =
      isListboxTrigger ||
      element.getAttribute("role")?.toLowerCase() === "combobox" ||
      element.getAttribute("aria-haspopup")?.toLowerCase() === "listbox" ||
      element.hasAttribute("aria-controls") ||
      element.hasAttribute("aria-owns") ||
      ["list", "both", "inline"].includes(
        (element.getAttribute("aria-autocomplete") ?? "").toLowerCase(),
      );
    const root = findPickerRoot(element);
    const singleFieldBox = isPickerControl ? findSingleFieldBox(element) : null;
    const scope = root ?? singleFieldBox;
    if (!scope && !isListboxTrigger && !isNonInputCombobox) {
      return [
        index,
        {
          selectedOptionLabel: "",
          selectedItems: [],
          hasSeparateSelection: false,
          compositeVisible: false,
          unreadable: false,
          opaqueBackingValue: "",
        },
      ] as const;
    }
    const describedIds = new Set(
      [
        ...(element.getAttribute("aria-describedby") ?? "").split(/\s+/u),
        ...(element.getAttribute("aria-errormessage") ?? "").split(/\s+/u),
      ].filter(Boolean),
    );
    const isHelpOrErrorNode = (node: Element): boolean => {
      for (
        let cur: Element | null = node;
        cur && cur !== scope;
        cur = cur.parentElement
      ) {
        if (cur.id && describedIds.has(cur.id)) return true;
        if (
          /\b(?:help|hint|error|invalid|validation|description|helper|instructions?)\b/iu.test(
            classText(cur),
          )
        ) {
          return true;
        }
      }
      return false;
    };
    const compositeVisible = !!root && drawn(root);
    const valueCandidate =
      scope &&
      [
        ...scope.querySelectorAll<HTMLElement>(
          "[class*='__single-value'], [class*='-singleValue'], [class*='single-value'], [class*='selected-value' i], [class*='selectedValue'], [class*='display-value' i], [class*='displayValue'], [data-value-label]",
        ),
      ].find(
        (candidate) =>
          candidate !== element &&
          drawn(candidate) &&
          !inPopup(candidate, element) &&
          !isHelpOrErrorNode(candidate),
      );
    let selectedOptionLabel =
      (compositeVisible || Boolean(singleFieldBox)) && valueCandidate
        ? (valueCandidate.innerText ?? valueCandidate.textContent ?? "").trim()
        : "";
    if (selectedOptionLabel && valueCandidate) {
      // A collapsed phone picker can show a country flag and code while its
      // menu spelled out the country. Recover only the flag's actual region;
      // a shared calling code never identifies the country by itself.
      const regions = new Set(
        [
          valueCandidate,
          ...Array.from(valueCandidate.querySelectorAll("[class]")),
        ]
          .filter(drawn)
          .flatMap((node) => (node.getAttribute("class") ?? "").split(/\s+/u))
          .map((name) => /^iti__([a-z]{2})$/iu.exec(name)?.[1]?.toUpperCase())
          .filter((region): region is string => !!region),
      );
      if (regions.size === 1) {
        const region = [...regions][0]!;
        try {
          const name = new Intl.DisplayNames(["en"], { type: "region" }).of(
            region,
          );
          if (
            name &&
            name !== region &&
            !selectedOptionLabel.toLowerCase().startsWith(name.toLowerCase())
          )
            selectedOptionLabel = `${name} ${selectedOptionLabel}`;
        } catch {
          // An unrecognised flag supplies no country evidence.
        }
      }
    }
    if (selectedOptionLabel && isPlaceholderText(selectedOptionLabel)) {
      selectedOptionLabel = "";
    }

    let hasItemList = false;
    const selectedItems: string[] = [];
    if (scope && drawn(scope) && (Boolean(root) || isPickerControl)) {
      const isPromptOrMultiSelectRoot = Boolean(
        root?.matches("[data-prompt], [data-automation-id*='multiSelect' i]"),
      );
      const isSelectionListContainer = (list: Element): boolean => {
        if (isPromptOrMultiSelectRoot) return true;
        const meta = `${classText(list)} ${list.getAttribute("data-automation-id") ?? ""} ${list.getAttribute("aria-label") ?? ""}`;
        if (
          /\b(?:pill|pills|chip|chips|token|tokens|selected|multi|tag|tags)\b/iu.test(
            meta,
          )
        ) {
          return true;
        }
        return [...list.querySelectorAll("[role='listitem'], li")].some(
          (item) =>
            Boolean(
              item.querySelector(
                "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
              ),
            ) ||
            /(?:[×✕✖✗✘]|press\s+delete\s+to\s+clear)/iu.test(
              item.textContent ?? "",
            ),
        );
      };
      const selectionLists = [
        ...scope.querySelectorAll("[role='list']"),
      ].filter(
        (list) =>
          !inPopup(list, element) &&
          !list.contains(element) &&
          !isHelpOrErrorNode(list) &&
          isSelectionListContainer(list),
      );
      if (selectionLists.length > 0) hasItemList = true;
      const seenItems = new Set<string>();
      const explicitChips = [
        ...scope.querySelectorAll<HTMLElement>(
          "[class*='multi-value__label'], [class*='multiValue'] [class*='label' i], [data-automation-id*='selectedItem' i], [data-automation-id*='multiSelectSelected' i], [data-chips] > :not(button):not([role='button']):not(input):not(svg):not([class*='single-value']):not([class*='-singleValue']), [data-chips] [role='listitem'], [class*='chip' i], [class*='pill' i], [class*='token' i]",
        ),
      ];
      const listChips = selectionLists.flatMap((list) => [
        ...list.querySelectorAll<HTMLElement>("[role='listitem'], li"),
      ]);
      const isChipActionButton = (node: HTMLElement): boolean =>
        node.matches(
          "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
        );
      const rawChipNodes = [
        ...new Set([...explicitChips, ...listChips]),
      ].filter(
        (chip) =>
          chip !== element &&
          !chip.contains(element) &&
          !inPopup(chip, element) &&
          !isHelpOrErrorNode(chip) &&
          !isChipActionButton(chip) &&
          drawn(chip) &&
          cleanChipText(chip).length > 0,
      );
      const chipNodes = rawChipNodes.filter(
        (chip) =>
          chip.getAttribute("role") !== "list" &&
          chip.tagName !== "UL" &&
          chip.tagName !== "OL" &&
          !rawChipNodes.some((other) => other !== chip && chip.contains(other)),
      );
      for (const chip of chipNodes) {
        const text = cleanChipText(chip);
        if (!text || seenItems.has(text)) continue;
        seenItems.add(text);
        selectedItems.push(text);
      }
      if (selectedItems.length > 0) hasItemList = true;
    }

    const ownShownText =
      isListboxTrigger || isNonInputCombobox ? shownText(element) : "";
    const ariaValueText = (element.getAttribute("aria-valuetext") ?? "").trim();
    // A nameless editor can search for a choice whose submitted value lives
    // in a separate input. An empty backing field stays empty even after the
    // popup closes. Never copy hidden data or infer this from suggestions alone.
    let emptyBacking = false;
    if (
      singleFieldBox &&
      element instanceof HTMLInputElement &&
      element.matches('[role="combobox" i]') &&
      !element.name &&
      !element.readOnly &&
      !selectedOptionLabel &&
      !ariaValueText &&
      !hasItemList
    ) {
      const backing = [
        ...singleFieldBox.querySelectorAll<HTMLInputElement>(
          'input[type="hidden"][name]:enabled',
        ),
      ].filter(
        (field) =>
          field.name && field.form === element.form && !inPopup(field, element),
      );
      emptyBacking = backing.length === 1 && backing[0]?.value === "";
    }
    const hasVisiblePlaceholder =
      ((element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement) &&
        drawn(element) &&
        element.placeholder.trim().length > 0) ||
      (Boolean(ownShownText) && isPlaceholderText(ownShownText)) ||
      Boolean(
        scope &&
        [
          ...scope.querySelectorAll<HTMLElement>("[class*='placeholder' i]"),
        ].some(
          (node) =>
            !inPopup(node, element) &&
            drawn(node) &&
            (node.innerText ?? node.textContent ?? "").trim().length > 0,
        ),
      );

    let opaqueBackingValue = "";
    if (
      !selectedOptionLabel &&
      selectedItems.length === 0 &&
      !hasVisiblePlaceholder &&
      scope
    ) {
      const backing = [
        ...scope.querySelectorAll<HTMLInputElement>("input"),
      ].find(
        (candidate) =>
          candidate !== element &&
          (candidate.type === "hidden" || !drawn(candidate)) &&
          opaqueId.test(candidate.value.trim()),
      );
      if (backing) opaqueBackingValue = backing.value.trim();
    }

    const hasReadableOwnValue =
      Boolean(selectedOptionLabel) ||
      selectedItems.length > 0 ||
      (Boolean(ariaValueText) && !isPlaceholderText(ariaValueText)) ||
      (Boolean(ownShownText) && !isPlaceholderText(ownShownText));

    const unreadable =
      !hasReadableOwnValue &&
      !opaqueBackingValue &&
      !hasVisiblePlaceholder &&
      (Boolean(valueCandidate && hasValueCandidateVisual(valueCandidate)) ||
        ((isListboxTrigger || isNonInputCombobox) &&
          hasPositiveNonTextSelection(element)));

    return [
      index,
      {
        selectedOptionLabel,
        selectedItems,
        hasSeparateSelection: hasItemList || emptyBacking,
        compositeVisible,
        unreadable,
        opaqueBackingValue,
      },
    ] as const;
  });
}
