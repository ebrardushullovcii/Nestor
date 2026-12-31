import type { picker } from "./page-picker";

export function prepareSearch(el: HTMLElement, read: typeof picker) {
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

export function enterSearch(el: HTMLElement, read: typeof picker) {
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
