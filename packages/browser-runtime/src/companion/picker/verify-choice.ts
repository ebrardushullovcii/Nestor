import type { picker } from "./page-picker";
import type { Choice } from "./select-option";

export function verify(
  el: HTMLElement,
  choice: Choice,
  filtered: boolean,
  read: typeof picker,
) {
  const { search, list, nodes, options, open, datalist } = read(el);
  const normalize = (value: string) =>
    value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  const cleanText = (raw: string) =>
    raw
      .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
      .replace(/^\s*[×✕✖✗✘]\s*/u, "")
      .replace(/\s*[×✕✖✗✘]\s*$/u, "")
      .replace(/\s+/gu, " ")
      .trim();
  const cleanNodeText = (node: HTMLElement) => {
    const clone = node.cloneNode(true) as HTMLElement;
    for (const noise of clone.querySelectorAll(
      "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
    )) {
      noise.remove();
    }
    const stripped = cleanText(clone.textContent ?? "");
    return stripped || cleanText(node.innerText ?? node.textContent ?? "");
  };
  const targets = [choice.label, choice.value]
    .map((v) => normalize(v))
    .filter(Boolean);
  const matches = (value?: string | null) => {
    if (!value) return false;
    const cleaned = normalize(cleanText(value));
    if (!cleaned) return false;
    if (targets.some((v) => cleaned === v)) return true;
    // Handle plain-text trailing ASCII " x" remove glyphs when not inside a button.
    const withoutTrailingX = cleaned.replace(/\s+x$/u, "").trim();
    return (
      withoutTrailingX !== cleaned &&
      targets.some((v) => withoutTrailingX === v)
    );
  };
  if (el instanceof HTMLSelectElement)
    return Array.from(el.selectedOptions).some(
      (option) =>
        (option.label || option.value).trim() === choice.label &&
        option.value === choice.value,
    );
  if (
    nodes.some(
      (node, i) =>
        node.getAttribute("aria-selected") === "true" &&
        options[i] === choice.label,
    )
  )
    return true;
  if (
    matches(el.getAttribute("aria-valuetext")) ||
    matches(el.getAttribute("data-value")) ||
    (el instanceof HTMLButtonElement && matches(el.value))
  )
    return true;
  // The typed filter alone is not a committed selection. Some controls clear
  // the input and render the chosen label alongside it instead.
  const value =
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
      ? el.value
      : el.innerText;
  if ((!filtered || !open || !nodes.length || datalist) && matches(value))
    return true;
  if (
    search &&
    search !== el &&
    (!open || !nodes.length) &&
    matches(
      search instanceof HTMLInputElement ? search.value : search.innerText,
    )
  )
    return true;
  const fieldSelector =
    "input:not([type='hidden']):not([type='submit']):not([type='button']), textarea, select, [role='combobox'], [contenteditable='true'], :is(button, input[type='button'], [role='button'])[aria-haspopup='listbox' i]";
  const isDrawn = (node: Element) =>
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== "hidden" &&
    getComputedStyle(node).opacity !== "0";
  const inMenu = (node: Element) => {
    if (list && list !== el && (node === list || list.contains(node)))
      return true;
    const popup = node.closest('[role="menu"],[role="dialog"]');
    if (popup && !popup.contains(el)) return true;
    const listbox = node.closest('[role="listbox"]');
    if (
      listbox &&
      !listbox.contains(el) &&
      !listbox.closest('[data-automation-id*="selectedItem" i],[data-chips]')
    )
      return true;
    return false;
  };
  const isChipAction = (node: Element) =>
    node.matches(
      "button, [role='button'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i]",
    );
  const chipSelector =
    "[data-chips] > *, [data-chips] [role='listitem'], [data-automation-id*='selectedItem' i], [data-automation-id*='selectedItem' i] *, [data-automation-id*='multiSelectSelected' i], [role='list'] [role='listitem'], [role='list'] li, [class*='__single-value'], [class*='-singleValue'], [class*='single-value'], [class*='multi-value__label'], [class*='multiValue'] [class*='label' i], [class*='chip' i], [class*='pill' i], [class*='token' i], [class*='selected-value' i], [class*='selectedValue'], [class*='display-value' i], [class*='displayValue'], [data-value-label]";
  const scopes: Element[] = [el];
  for (
    let ancestor = el.parentElement, depth = 0;
    ancestor &&
    depth < 4 &&
    !ancestor.matches(
      "form, main, body, html, fieldset, [role='form'], dialog, [role='dialog']",
    );
    ancestor = ancestor.parentElement, depth += 1
  ) {
    const otherVisibleField = Array.from(
      ancestor.querySelectorAll(fieldSelector),
    ).some(
      (field) =>
        field !== el &&
        field !== search &&
        !el.contains(field) &&
        !field.contains(el) &&
        isDrawn(field),
    );
    if (otherVisibleField) break;
    scopes.push(ancestor);
  }
  const matchesChip = (node: HTMLElement) => {
    if (
      node === el ||
      node === search ||
      node.contains(el) ||
      inMenu(node) ||
      isChipAction(node) ||
      node.matches("input, select, textarea, svg") ||
      !isDrawn(node)
    )
      return false;
    if (
      !node.closest('[data-automation-id*="selectedItem" i],[data-chips]') &&
      (node.closest('[role="option"]') || node.querySelector('[role="option"]'))
    )
      return false;
    return (
      matches(cleanNodeText(node)) || matches(node.getAttribute("aria-label"))
    );
  };
  for (const scope of scopes) {
    for (const child of Array.from(scope.children)) {
      if (child instanceof HTMLElement && matchesChip(child)) return true;
    }
    for (const chip of Array.from(
      scope.querySelectorAll<HTMLElement>(chipSelector),
    )) {
      if (matchesChip(chip)) return true;
    }
  }
  return false;
}
