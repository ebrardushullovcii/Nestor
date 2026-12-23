/** A Letter page at 96 px per inch, as the export prints it. */
const PRINTED_PAGE_WIDTH = 816;
const PRINTED_PAGE_HEIGHT = 1056;

/** The stylesheet's rules, with those meant for print applied after the rest. */
function printedStyles(doc: Document): string {
  const screen: string[] = [];
  const print: string[] = [];
  for (const sheet of doc.styleSheets) {
    for (const rule of sheet.cssRules) {
      const media = "media" in rule ? (rule as CSSMediaRule) : null;
      if (media?.media.mediaText === "print")
        print.push(...[...media.cssRules].map((inner) => inner.cssText));
      else screen.push(rule.cssText);
    }
  }
  return [...screen, ...print].join("\n");
}

/** The page as the export has it, without the marks that make lines clickable. */
function printedCopy(page: HTMLElement): HTMLElement {
  const copy = page.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("*")])
    for (const { name } of [...node.attributes])
      if (name.startsWith("data-resume-")) node.removeAttribute(name);
  return copy;
}

/**
 * How many pages the exported PDF of this resume has. The page on screen is
 * one long sheet with looser spacing than print, so its height alone often
 * says three pages for a resume that prints on two. This lays a copy out with
 * the print rules in columns the size of a page's text area: columns break
 * where pages do, by the same rules.
 */
export function measurePrintedPages(page: HTMLElement): number {
  const doc = page.ownerDocument;
  // The screen page's padding is the printed page's margin.
  const margin = getComputedStyle(page);
  const width =
    PRINTED_PAGE_WIDTH -
    parseFloat(margin.paddingLeft) -
    parseFloat(margin.paddingRight);
  const height =
    PRINTED_PAGE_HEIGHT -
    parseFloat(margin.paddingTop) -
    parseFloat(margin.paddingBottom);
  const host = doc.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden";
  const style = doc.createElement("style");
  style.textContent = printedStyles(doc);
  const columns = doc.createElement("div");
  columns.style.cssText = `width:${width}px;height:${height}px;column-width:${width}px;column-gap:0;column-fill:auto`;
  columns.append(printedCopy(page));
  host.attachShadow({ mode: "open" }).append(style, columns);
  doc.body.append(host);
  try {
    return Math.max(1, Math.round(columns.scrollWidth / width));
  } finally {
    host.remove();
  }
}
