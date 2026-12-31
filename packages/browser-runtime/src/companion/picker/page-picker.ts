// Serialized into the bound control's isolated world. Re-resolve the popup on
// every read because an async response can replace the entire listbox.
export function picker(el: HTMLElement) {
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
          /(?:^|\s)(?:[\w-]*__option|css-[\da-z]+-option)(?:\s|$)/iu.test(
            cls,
          ) || /(?:^|-)option-\d+$/iu.test(id)
        );
      })
      .filter(visible);
    customNodes = candidates.filter(
      (row) =>
        !candidates.some((other) => other !== row && row.contains(other)),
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
