import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplySelectOptionOptions,
  ApplyWriteResult,
} from "@nestor/contracts";
import type { CompanionTab } from "./companion-tab";

// Serialized into the bound control's isolated world. Re-resolve the popup on
// every read because an async response can replace the entire listbox.
function picker(el: HTMLElement) {
  const root = el.getRootNode() as Document | ShadowRoot;
  const visible = (node: Element) =>
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== "hidden";
  const native = el instanceof HTMLSelectElement;
  const datalist = el instanceof HTMLInputElement ? el.list : null;
  const linked = (node: Element) =>
    (node.getAttribute("aria-controls") || node.getAttribute("aria-owns") || "")
      .split(/\s+/u)
      .map((id) => root.getElementById(id))
      .find(Boolean);
  const editable = (node: HTMLElement) =>
    visible(node) &&
    !node.matches(
      ":disabled,[readonly],[aria-disabled=true],[aria-readonly=true]",
    ) &&
    (node.isContentEditable ||
      node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement &&
        ["text", "search", "email", "tel", "url"].includes(node.type)));
  const searchIn = (scope?: Element | null) =>
    scope &&
    Array.from(
      scope.querySelectorAll<HTMLElement>("input,textarea,[contenteditable]"),
    ).find(editable);
  const inline = editable(el) ? el : searchIn(el);
  const owned = linked(el) || (inline && linked(inline));
  const dialogSelector = 'dialog[open],[role="dialog"],[popover]:popover-open';
  const focusedDialog = root.activeElement?.closest(dialogSelector);
  let dialog =
    owned?.closest(dialogSelector) ??
    (focusedDialog && !focusedDialog.contains(el) ? focusedDialog : null);
  // Some triggers open a portal without moving focus or setting aria-controls.
  if (
    !dialog &&
    !owned &&
    !inline &&
    (el.matches(":focus") || el.getAttribute("aria-expanded") === "true")
  ) {
    const popups = Array.from(root.querySelectorAll(dialogSelector)).filter(
      (node) => !node.contains(el) && visible(node) && searchIn(node),
    );
    if (popups.length === 1) dialog = popups[0]!;
  }
  const search = inline || searchIn(owned) || searchIn(dialog);
  const expanded =
    el.getAttribute("aria-expanded") ?? search?.getAttribute("aria-expanded");
  let list =
    datalist ||
    (search && linked(search)) ||
    owned ||
    dialog ||
    el.querySelector('[role="listbox"]');
  if (
    !list &&
    expanded !== "false" &&
    !el.hasAttribute("aria-controls") &&
    !el.hasAttribute("aria-owns")
  ) {
    const lists = Array.from(root.querySelectorAll('[role="listbox"]')).filter(
      (node) =>
        visible(node) &&
        (!node.id ||
          !root.querySelector(
            `[aria-controls~="${CSS.escape(node.id)}"],[aria-owns~="${CSS.escape(node.id)}"]`,
          )),
    );
    if (lists.length === 1) list = lists[0]!;
    // Some inline results have option roles but no listbox container.
    const sibling = el.nextElementSibling;
    if (
      !list &&
      sibling &&
      !sibling.matches('[role="listbox"]') &&
      sibling.querySelector('[role="option"]') &&
      !sibling.querySelector('[role="listbox"],[role="combobox"]')
    ) {
      list = sibling;
    }
  }
  const ariaNodes =
    native || datalist
      ? []
      : Array.from(
          (list ?? el).querySelectorAll<HTMLElement>(
            '[role="option"],[role="treeitem"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],option',
          ),
        ).filter(visible);
  let customNodes: HTMLElement[] = [];
  if (!native && !datalist && !ariaNodes.length && list) {
    // Custom menus bound via aria-controls (e.g. react-select v5) can omit
    // role="option" and render option divs with __option / css-*-option classes
    // or *-option-N ids.
    const candidates = Array.from(list.querySelectorAll<HTMLElement>("*"))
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
      .filter(visible);
    customNodes = candidates.filter(
      (row) => !candidates.some((other) => other !== row && row.contains(other)),
    );
  }
  const nodes = native
    ? Array.from(el.options)
    : datalist
      ? Array.from(datalist.options)
      : ariaNodes.length
        ? ariaNodes
        : customNodes;
  const options = nodes.map((node) =>
    (
      (node instanceof HTMLOptionElement && (node.label || node.value)) ||
      node.innerText ||
      node.textContent ||
      node.getAttribute("aria-label") ||
      ""
    ).trim(),
  );
  const open =
    expanded === "true" ||
    (expanded !== "false" && (nodes.length > 0 || !!(list && visible(list))));
  return { native, datalist, search, list, nodes, options, open };
}

export const pickerSource = picker.toString();

interface Choice {
  label: string;
  value: string;
}
type Attempt = {
  options: string[];
  open: boolean;
  searchable: boolean;
  choice?: Choice;
};

// Prefer literal matches when two distinct labels differ only by case.
function select(el: HTMLElement, label: string, read: typeof picker): Attempt {
  const { native, datalist, search, nodes, options, open } = read(el);
  const result = {
    options,
    open: native || !!datalist || open,
    searchable: !!search && !native,
  };
  const values = nodes.map((node) =>
    node instanceof HTMLOptionElement
      ? node.value
      : (node.getAttribute("value") ?? node.getAttribute("data-value")),
  );
  const normalize = (value: string) =>
    value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  const matches = (value: string | null) =>
    value !== null && normalize(value) === normalize(label);
  let index = options.indexOf(label);
  if (index < 0) index = values.indexOf(label);
  if (index < 0) index = options.findIndex(matches);
  if (index < 0) index = values.findIndex(matches);
  const option = nodes[index];
  if (!option || option.matches(":disabled,[aria-disabled=true]"))
    return result;
  const choice = {
    label: options[index]!,
    value: values[index] ?? options[index]!,
  };
  if (el instanceof HTMLSelectElement || datalist) {
    if (el instanceof HTMLSelectElement) el.selectedIndex = index;
    else (el as HTMLInputElement).value = (option as HTMLOptionElement).value;
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    option.click();
  }
  return { ...result, choice };
}

function verify(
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

function prepareSearch(el: HTMLElement, read: typeof picker) {
  const { search } = read(el);
  if (!search) return false;
  search.focus();
  if (!search.matches(":focus")) return false;
  if (
    search instanceof HTMLInputElement ||
    search instanceof HTMLTextAreaElement
  )
    search.select();
  else {
    const range = document.createRange();
    range.selectNodeContents(search);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return true;
}

function enterSearch(el: HTMLElement, read: typeof picker) {
  const { search, nodes, datalist } = read(el);
  if (
    !search?.matches(":focus") ||
    datalist ||
    nodes.length ||
    search.getAttribute("aria-activedescendant")
  )
    return;
  // Deliver the widget's search key without Chromium implicitly submitting
  // the surrounding application form when the list is still empty.
  for (const type of ["keydown", "keyup"])
    search.dispatchEvent(
      new KeyboardEvent(type, {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
}

export async function choosePickerOption(
  tab: CompanionTab,
  ref: string,
  label: string,
  click: (ref: string) => Promise<ApplyWriteResult>,
  readState: (ref: string) => Promise<ApplyWriteResult>,
  settings?: ApplySelectOptionOptions,
): Promise<ApplyWriteResult> {
  const signal =
    settings?.signal && tab.signal
      ? AbortSignal.any([settings.signal, tab.signal])
      : (settings?.signal ?? tab.signal);
  const attempt = () => {
    signal?.throwIfAborted();
    settings?.onProgress?.();
    signal?.throwIfAborted();
    return tab.element<Attempt>(
      ref,
      `(el,label)=>(${select.toString()})(el,label,${pickerSource})`,
      label,
    );
  };
  let result = await attempt();
  if (!result.choice && !result.open) {
    signal?.throwIfAborted();
    const opened = await click(ref);
    if (!opened.ok) return opened;
    result = await attempt();
  }
  let filtered = false;
  if (!result.choice && result.searchable) {
    signal?.throwIfAborted();
    filtered = await tab.element<boolean>(
      ref,
      `el=>(${prepareSearch.toString()})(el,${pickerSource})`,
    );
    if (filtered) {
      signal?.throwIfAborted();
      await tab.send("Input.insertText", { text: label.trim() });
      for (let poll = 0; poll <= 10; poll++) {
        if (poll) await delay(120, undefined, { signal });
        result = await attempt();
        if (result.choice) break;
        if (poll === 5 && !result.options.length) {
          signal?.throwIfAborted();
          await tab.element(
            ref,
            `el=>(${enterSearch.toString()})(el,${pickerSource})`,
          );
        }
      }
    }
  }
  if (!result.choice)
    return {
      ok: false,
      reason: "option_not_offered",
      error: "Choice not offered.",
      offeredOptions: result.options,
    };
  const { choice } = result;
  for (let i = 0; i < 4; i++) {
    if (i) await delay(80, undefined, { signal });
    signal?.throwIfAborted();
    if (
      await tab.element<boolean>(
        ref,
        `(el,choice,filtered)=>(${verify.toString()})(el,choice,filtered,${pickerSource})`,
        choice,
        filtered,
      )
    ) {
      const state = await readState(ref);
      if (!state.ok) return state;
      return {
        ...state,
        observedValue: state.observedValue || choice.label,
        controlState: {
          ...state.controlState,
          present: true,
          selectedOptions: [choice.label],
        },
      };
    }
  }
  const { controlState } = await readState(ref);
  return {
    ok: false,
    error: "The picker did not confirm the selected value.",
    ...(controlState ? { controlState } : {}),
  };
}
