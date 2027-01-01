import {
  type Node,
  type Element,
  element,
  attr,
  textOf,
  clean,
  text,
  link,
} from "./elements";
import { isHiddenOrNoiseNode } from "./clean-page-text";
import { inventoryDocument } from "./tree-index";
import { readInventoryDocument } from "./read-inventory";

// Plain links often sit beside the dates and locations in a repeated row.
// Read the row containing this link, without combining adjacent rows or
// assigning any meaning to their text.
function linkContext(
  node: Element,
  neighbor: Element | undefined,
  linkParents: Set<Node>,
): string {
  let current = node;
  let single = node;
  const headings: string[] = [];
  while (current.parentNode && element(current.parentNode)) {
    if (
      ["li", "article", "tr"].includes(current.tagName) ||
      (neighbor && current.parentNode === neighbor.parentNode)
    ) {
      return clean(textOf(current, " "));
    }
    const parent = current.parentNode;
    if (["main", "body", "section"].includes(parent.tagName)) break;
    // For a standalone action, preserve its surrounding block and enclosing
    // headings without pulling in text from other destinations.
    if (
      single === current &&
      !parent.childNodes.some(
        (child) => child !== current && linkParents.has(child),
      )
    ) {
      single = parent;
    } else {
      for (const sibling of parent.childNodes) {
        if (sibling === current) break;
        if (
          element(sibling) &&
          /^h[1-6]$/u.test(sibling.tagName) &&
          !linkParents.has(sibling)
        )
          headings.unshift(text(sibling));
      }
    }
    current = parent;
    neighbor =
      neighbor?.parentNode && element(neighbor.parentNode)
        ? neighbor.parentNode
        : undefined;
  }
  return clean([...headings, textOf(single, " ")].join("\n"));
}

/** Research sees the inventory and the other observed destinations separately.
 * A repeated link, frame or control alone says nothing about vacancy status. */
export function readSourcePageHtml(html: string, url: string) {
  const document = inventoryDocument(html);
  const inventory = readInventoryDocument(
    document,
    html,
    url,
    { id: "probe", label: url },
    Date.now(),
  );
  const groups = new Map<string, Element[]>();
  const linkParents = new Set<Node>();
  const controls: string[] = [];
  const navigation: {
    url: string;
    label: string;
    frame: boolean;
    context?: string;
  }[] = [];
  for (const node of document.nodes) {
    if (!["a", "iframe", "option", "button"].includes(node.tagName)) continue;
    if (document.tree.isExcluded(node)) {
      // A site's navigation may be the only link out to the hiring board.
      // Keep it apart from the main content and never read hidden menus.
      if (
        node.tagName !== "a" ||
        !attr(node, "href").trim() ||
        attr(node, "href").trim().startsWith("#")
      )
        continue;
      let parent: Node | null = node;
      while (parent && element(parent) && !isHiddenOrNoiseNode(parent))
        parent = parent.parentNode;
      if (parent && element(parent)) continue;
      const href = link(node, url);
      if (href && href !== url)
        navigation.push({
          url: href,
          label: document.tree.cleanText(node) || attr(node, "aria-label"),
          frame: false,
        });
      continue;
    }
    if (node.tagName === "option" || node.tagName === "button") {
      const label = document.tree.cleanText(node);
      if (label) controls.push(label);
      continue;
    }
    const path = [node.tagName, attr(node, "class")];
    linkParents.add(node);
    for (let p = node.parentNode; p && element(p); p = p.parentNode) {
      linkParents.add(p);
      path.push(p.tagName);
    }
    const key = JSON.stringify(path);
    const group = groups.get(key) ?? [];
    group.push(node);
    groups.set(key, group);
  }
  // Show examples from different link structures before repeating one layout.
  const links = [...groups.values()]
    .sort((a, b) => b.length - a.length)
    .flatMap((group) =>
      group.flatMap((node, index) => {
        const frame = node.tagName === "iframe";
        const raw = attr(node, frame ? "src" : "href").trim();
        if (!raw || raw.startsWith("#")) return [];
        const href = URL.parse(raw, url)?.href;
        if (!href || href === url) return [];
        const label =
          text(node) || attr(node, "aria-label") || attr(node, "title");
        const context = linkContext(
          node,
          group[index + 1] ?? group[index - 1],
          linkParents,
        );
        return [
          {
            url: href,
            label,
            frame,
            index,
            ...(context && context !== label ? { context } : {}),
          },
        ];
      }),
    )
    .sort(
      (a, b) => a.index - b.index || Number(!!b.context) - Number(!!a.context),
    );
  return {
    inventory,
    links: [...links, ...navigation],
    controls: [...new Set(controls)],
  };
}
