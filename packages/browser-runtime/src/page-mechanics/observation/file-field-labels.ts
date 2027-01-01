/** Self-contained for evaluation in each frame, including open shadow roots. */
export function readFileFieldLabels(inputs: Element[]): string[] {
  const headings = (root: Element | ShadowRoot): Element[] => {
    const result = [
      ...root.querySelectorAll("h1,h2,h3,h4,legend,[role='heading']"),
    ];
    for (const node of root.querySelectorAll("*"))
      if (node.shadowRoot) result.push(...headings(node.shadowRoot));
    return result;
  };
  const parent = (node: Element): Element | null =>
    node.parentElement ??
    (node.getRootNode() instanceof ShadowRoot
      ? (node.getRootNode() as ShadowRoot).host
      : null);
  return inputs.map((input) => {
    const own =
      input.getAttribute("aria-label")?.trim() ||
      Array.from((input as HTMLInputElement).labels ?? [])
        .map((label) => label.textContent?.trim())
        .join(" ");
    if (
      own &&
      !/^(?:choose|select|attach|upload|drop)\b.*\b(?:file|document)\b/iu.test(
        own,
      )
    )
      return "";
    for (
      let node = parent(input), depth = 0;
      node && depth < 12;
      node = parent(node), depth++
    ) {
      if (node.matches("form,body,main")) break;
      if (
        Array.from(node.querySelectorAll("input,textarea,select")).some(
          (other) => other !== input && !other.matches("input[type='hidden']"),
        )
      )
        break;
      const names = headings(node)
        .filter((heading) => heading.getClientRects().length > 0)
        .map(
          (heading) => heading.textContent?.replace(/\s+/gu, " ").trim() ?? "",
        )
        .filter((name) => name.length > 0 && name.length < 120);
      if (names.length === 1) return names[0]!;
    }
    return "";
  });
}
