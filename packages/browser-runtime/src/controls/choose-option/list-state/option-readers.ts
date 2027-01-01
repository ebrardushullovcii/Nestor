import { pressableLabel } from "../../../page/pressable-label";

/** Generic ARIA option/tree/menu row selector (zero site-specific hardcoding). */
export const OPTION_ROW_SELECTOR =
  "[role='option'], [role='treeitem'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio']";

/** Enumerate actual DOM rows, including open shadow roots. */
function optionNodes(
  element: Element,
  visitRoot?: (root: Element | ShadowRoot) => void,
): Element[] {
  const nodes = new Set<Element>([element]);
  const roots: Array<Element | ShadowRoot> = [element];
  if (element.shadowRoot) roots.push(element.shadowRoot);
  for (const root of roots) {
    visitRoot?.(root);
    for (const node of root.querySelectorAll("*")) {
      nodes.add(node);
      if (node.shadowRoot) roots.push(node.shadowRoot);
    }
  }
  return [...nodes];
}

/**
 * Collect selectable option/treeitem/menuitem rows from a popup, falling back
 * to checkbox/radio prompt items when a popup uses bare inputs inside a menu
 * or dialog rather than ARIA option roles. Self-contained for browser eval.
 */
function optionRowElements(
  descendants: Element[],
  rowSelector: string,
  isDrawn: (node: Element) => boolean,
): Element[] {
  const ariaRows = descendants
    .filter((node) => node.matches(rowSelector))
    .filter(isDrawn);
  if (ariaRows.length > 0) return ariaRows;
  const toggleRows = descendants
    .filter((node) =>
      node.matches(
        "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio']",
      ),
    )
    .filter(isDrawn);
  if (toggleRows.length > 0) return toggleRows;
  // Custom menus bound via aria-controls (e.g. react-select v5) can omit
  // role="option" and render option divs with __option / css-*-option classes
  // or *-option-N ids.
  const customRows = descendants
    .filter((node) => {
      const cls =
        typeof node.className === "string"
          ? node.className
          : (node.getAttribute("class") ?? "");
      const id = node.getAttribute("id") ?? "";
      return (
        /(?:^|\s)(?:[\w-]*__option|css-[\da-z]+-option)(?:\s|$)/iu.test(cls) ||
        /(?:^|-)option-\d+$/iu.test(id)
      );
    })
    .filter(isDrawn);
  return customRows.filter(
    (row) => !customRows.some((other) => other !== row && row.contains(other)),
  );
}

/**
 * Own label of an option/treeitem/checkbox row without concatenating nested
 * child tree groups. Self-contained for browser eval.
 */
function optionRowLabel(
  node: Element,
  labelFn: typeof pressableLabel,
  rendered = false,
): string {
  if (node instanceof HTMLInputElement) {
    const aria = node.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    if (node.labels && node.labels.length > 0) {
      const fromLabels = [...node.labels]
        .map((item) => item.innerText?.replace(/\s+/gu, " ").trim() ?? "")
        .filter(Boolean)
        .join(" ");
      if (fromLabels) return fromLabels;
    }
    const parentLabel = node.closest("label");
    if (parentLabel) {
      const text = parentLabel.innerText?.replace(/\s+/gu, " ").trim();
      if (text) return text;
    }
  }
  if (
    node.matches("[role='treeitem']") &&
    node.querySelector("[role='group'], [role='treeitem']")
  ) {
    const aria = node.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    const clone = node.cloneNode(true) as Element;
    for (const nested of clone.querySelectorAll(
      "[role='group'], [role='treeitem']",
    )) {
      nested.remove();
    }
    const ownText = (clone.textContent ?? "").replace(/\s+/gu, " ").trim();
    if (ownText) return ownText;
  }
  return labelFn.call(node, rendered);
}

/** Use the label that becomes the committed value. Preserve explicit names,
 * names supplied entirely to assistive technology, and disambiguating detail
 * when several options display the same text. Serialized into the page. */
function optionRowLabels(
  rows: Element[],
  label: typeof pressableLabel,
  name: typeof optionRowLabel,
  cache = new WeakMap<Element, string>(),
): Map<Element, string> {
  const labels = new Map<Element, string>();
  const first = new Map<string, Element>();
  // A row's name without the state only a screen reader hears after it
  // (Workday: "Kosovo (+383) not checked", a pill's "…, press delete to
  // clear value."). State words the row shows on screen stay in its name.
  const announced =
    /^(.*?\S)(?:,?\s+(?:not\s+)?checked|,?\s*press\s+delete\s+to\s+clear\s+value)\.?\s*$/iu;
  const seen = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (
      !(node instanceof Element) ||
      node.getAttribute("aria-hidden") === "true"
    )
      return "";
    const style = getComputedStyle(node);
    return style.display === "none" ||
      style.visibility === "hidden" ||
      style.clip === "rect(0px, 0px, 0px, 0px)" ||
      style.clipPath === "inset(50%)"
      ? ""
      : Array.from(node.childNodes).map(seen).join(" ");
  };
  const named = (row: Element, value: string) => {
    const stated = announced.exec(value);
    if (!stated?.[1] || stated[1].trim().toLowerCase() === "not") return value;
    return announced.test(seen(row).replace(/\s+/gu, " ").trim())
      ? value
      : stated[1];
  };
  for (const row of rows) {
    let text = cache.get(row);
    if (text === undefined) {
      const useDisplay = row.matches(
        "[role='option']:is([aria-selected],[aria-checked]):not([aria-label],[aria-labelledby])",
      );
      text = named(row, name(row, label, useDisplay) || name(row, label));
      cache.set(row, text);
    }
    const key = text.normalize("NFKC").toLowerCase();
    const previous = first.get(key);
    if (previous) {
      labels.set(previous, named(previous, name(previous, label)));
      labels.set(row, named(row, name(row, label)));
    } else {
      first.set(key, row);
      labels.set(row, text);
    }
  }
  return labels;
}

/** Serialize only our fixed DOM readers, never page or model JavaScript. */
export function withOptionReaders<Arg, Result>(
  read: (
    element: Element,
    arg: Arg,
    nodes: typeof optionNodes,
    label: typeof pressableLabel,
    rowElements: typeof optionRowElements,
    rowLabel: typeof optionRowLabel,
    optionLabels: typeof optionRowLabels,
  ) => Result,
): (element: Element, arg: Arg) => Result {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const compile = new Function(
    `return (element,arg)=>(${read.toString()})(element,arg,${optionNodes.toString()},${pressableLabel.toString()},${optionRowElements.toString()},${optionRowLabel.toString()},${optionRowLabels.toString()})`,
  ) as () => (element: Element, arg: Arg) => Result;
  return compile();
}
