import type { RawApplyPlacement } from "@nestor/contracts";

/**
 * Where each element sits: the part of the page holding it and whether that
 * part is a form. Self-contained: Playwright serializes it into each frame.
 * `collectApplyDocumentSnapshot` keeps the same reading for the top page.
 */
export function readApplyPlacements(elements: Element[]): RawApplyPlacement[] {
  const hasFieldsCache = new Map<Element | ShadowRoot, boolean>();
  const hasFields = (root: Element | ShadowRoot): boolean => {
    const cached = hasFieldsCache.get(root);
    if (cached !== undefined) return cached;
    const found =
      Boolean(
        root.querySelector(
          "input:not([type='hidden']):not([type='button']):not([type='submit']), select, textarea",
        ),
      ) ||
      Array.from(root.querySelectorAll("*")).some(
        (node) => node.shadowRoot && hasFields(node.shadowRoot),
      );
    hasFieldsCache.set(root, found);
    return found;
  };
  return elements.map((element) => {
    const words = (node: Element | null | undefined): string =>
      (node?.textContent ?? "").replace(/\s+/gu, " ").trim();
    const legends: string[] = [];
    for (
      let set = element.closest("fieldset");
      set;
      set = set.parentElement?.closest("fieldset") ?? null
    ) {
      const legend = words(set.querySelector(":scope > legend"));
      if (legend && !legends.includes(legend)) legends.unshift(legend);
    }
    let section = legends.join(" — ");
    let sectionBox: Element | null = section
      ? element.closest("fieldset")
      : null;
    if (!section) {
      const part = element.closest(
        "dialog, [role='dialog'], [role='alertdialog'], [role='region'], [role='group'], section, aside, form",
      );
      section = part
        ? part.getAttribute("aria-label")?.trim() ||
          words(
            document.getElementById(
              part.getAttribute("aria-labelledby")?.split(/\s+/u)[0] ?? "",
            ),
          ) ||
          words(part.querySelector("h1, h2, h3, h4, legend"))
        : "";
      if (section) sectionBox = part;
    }
    // The words beside it: the nearest box whose own text, without its
    // buttons and fields, says something short. Several buttons with one
    // label in one section (Workday's "Add" per history block) are told
    // apart by these words even when the section has a name.
    let nearby = "";
    let nearbyBox: Element | null = null;
    for (
      let box = element.parentElement, depth = 0;
      box && box !== document.body && depth < 5;
      box = box.parentElement, depth += 1
    ) {
      // Beyond a named section, look only as far as small boxes reach.
      if (section && box.getElementsByTagName("*").length > 400) break;
      const clone = box.cloneNode(true) as Element;
      clone
        .querySelectorAll(
          "button, a, input, select, textarea, svg, [role='button']",
        )
        .forEach((node) => node.remove());
      const text = words(clone);
      if (text.length > 300) break;
      if (text) {
        nearby = text;
        nearbyBox = box;
        break;
      }
    }
    if (!section && nearby) {
      section = nearby;
      sectionBox = nearbyBox;
    }
    // A field's menu may live inside several custom-element shadow roots.
    // Follow their hosts as well as DOM parents; do not treat the body as a
    // field group just because some other part of the page has an input.
    const parent = (node: Element): Element | null =>
      node.parentElement ??
      (node.getRootNode() instanceof ShadowRoot
        ? (node.getRootNode() as ShadowRoot).host
        : null);
    let inForm = Boolean(
      element.closest("form, fieldset, [role='form'], [role='group']"),
    );
    for (
      let box = parent(element), depth = 0;
      !inForm && box && box !== document.body && depth < 12;
      box = parent(box), depth += 1
    )
      inForm = Boolean(
        box.matches("form, fieldset, [role='form'], [role='group']") ||
        hasFields(box),
      );
    // A toggle button answers the question around it; whether that question
    // is required is said by its label (a "required" class, as Ashby's
    // title has, aria-required, or a trailing *).
    const sectionRequired =
      element.hasAttribute("aria-pressed") && sectionBox
        ? /\*\s*$/u.test(section) ||
          Boolean(
            sectionBox.querySelector(
              "[aria-required='true'], :is(label, legend, [class*='question-title'])[class*='required' i]",
            ),
          )
        : false;
    const owner =
      element instanceof HTMLButtonElement ||
      element instanceof HTMLInputElement
        ? element.form
        : element.closest("form");
    return {
      ...(owner && Array.from(document.forms).includes(owner)
        ? { formIndex: Array.from(document.forms).indexOf(owner) }
        : {}),
      section: section,
      ...(nearby && nearby !== section ? { nearby } : {}),
      inForm,
      ...(sectionRequired ? { sectionRequired } : {}),
    };
  });
}
