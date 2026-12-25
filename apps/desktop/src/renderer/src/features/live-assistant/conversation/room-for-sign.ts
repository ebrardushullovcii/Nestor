/** Below the last line: "More", with air around it. */
export const SIGN = 38;

/** How much of the pane's end stays empty for the sign, so that a whole line is the last. */
export function roomForSign(pane: HTMLElement) {
  const edge = pane.getBoundingClientRect().bottom;
  const limit = edge - SIGN;
  const crosses = ({ top, bottom }: DOMRect) => top < limit && bottom > limit;
  // Looks only into what stands there: a long chat has thousands of texts.
  const texts = document.createTreeWalker(
    pane,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      const box = node.getBoundingClientRect();
      return box.height && !crosses(box)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    },
  );
  const range = document.createRange();
  let end = limit;
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode);
    for (const line of range.getClientRects())
      if (crosses(line)) end = Math.min(end, line.top);
  }
  return edge - end;
}
