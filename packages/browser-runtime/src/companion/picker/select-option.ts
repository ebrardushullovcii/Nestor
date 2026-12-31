import type { picker } from "./page-picker";

export interface Choice {
  label: string;
  value: string;
}

export type Attempt = {
  options: string[];
  open: boolean;
  searchable: boolean;
  choice?: Choice;
};

// Prefer literal matches when two distinct labels differ only by case.
export function select(
  el: HTMLElement,
  label: string,
  read: typeof picker,
): Attempt {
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
