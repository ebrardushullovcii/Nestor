/**
 * Visible description-list rows: each `dt` with exactly one following `dd`
 * (also inside the `div` groups HTML allows). Generic page mechanics only;
 * nothing here interprets a row. Self-contained: Playwright serializes it.
 */
export function readApplySummaryRows(
  elements: Element[],
): { label: string; value: string }[] {
  const shown = (element: Element) => {
    const style = getComputedStyle(element);
    return (
      element.getClientRects().length > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none"
    );
  };
  const text = (element: Element) =>
    ((element as HTMLElement).innerText ?? element.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
  const doc = elements[0]?.ownerDocument;
  const activeModalDialogs = doc
    ? Array.from(
        doc.querySelectorAll(
          "dialog[open], [role='dialog'][aria-modal='true']",
        ),
      ).filter(
        (dialog) =>
          shown(dialog) &&
          Boolean(
            dialog.querySelector("input, select, textarea") &&
            dialog.querySelector("button, [role='button']"),
          ),
      )
    : [];
  const rows: { label: string; value: string }[] = [];
  for (const list of elements) {
    if (!shown(list)) continue;
    // Skip page navigation/header/footer chrome and page-level sidebars
    // outside a form (preserving review summaries inside a form layout).
    if (
      list.closest(
        "nav, header, footer, [role='navigation'], [role='banner'], [role='contentinfo']",
      )
    ) {
      continue;
    }
    const sidebar = list.closest("aside, [role='complementary']");
    if (sidebar && !sidebar.closest("form") && !list.closest("form")) {
      continue;
    }
    // When an interactive modal dialog is open, ignore background page lists.
    if (
      activeModalDialogs.length > 0 &&
      !activeModalDialogs.some((dialog) => dialog.contains(list))
    ) {
      continue;
    }
    const children = Array.from(list.children).flatMap((child) =>
      child.tagName === "DIV" ? Array.from(child.children) : [child],
    );
    const firstTermOrValue = children.find(
      (child) => child.tagName === "DT" || child.tagName === "DD",
    );
    // Reject inverted/malformed `<dl>` structures that lead with `<dd>` before
    // `<dt>`, which otherwise shift every term/value pair off by one.
    if (!firstTermOrValue || firstTermOrValue.tagName !== "DT") continue;
    for (let index = 0; index < children.length; index++) {
      const term = children[index]!;
      if (term.tagName !== "DT") continue;
      const values: Element[] = [];
      for (
        let next = index + 1;
        next < children.length && children[next]!.tagName !== "DT";
        next++
      )
        if (children[next]!.tagName === "DD") values.push(children[next]!);
      const [value] = values;
      if (values.length !== 1 || !value || !shown(term) || !shown(value))
        continue;
      const label = text(term);
      if (!label) continue;
      rows.push({
        label,
        value: text(value),
      });
    }
  }
  return rows;
}
