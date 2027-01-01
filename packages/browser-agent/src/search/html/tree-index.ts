import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import {
  type Node,
  type Element,
  blocks,
  element,
  attr,
  descendants,
  clean,
  ignoredElement,
  excluded,
} from "./elements";
import { tooltipText, isHiddenOrNoiseNode } from "./clean-page-text";
import { takeScripts } from "./job-posting";

export interface TreeIndex {
  nodes: Element[];
  enter: Map<Element, number>;
  exit: Map<Element, number>;
  excludedFlag: Uint8Array;
  ignoredSelfFlag: Uint8Array;
  descendantsOf: (node: Node) => Element[];
  isDescendantOf: (child: Element, ancestor: Element) => boolean;
  isExcluded: (node: Element) => boolean;
  cleanText: (node: Node) => string;
  pageTextWithoutNoise: (node: Node) => string;
}

/**
 * Single-pass DFS pre-order indexer (Euler tour) for a parse5 tree.
 * Gives O(1) ancestry checks, contiguous O(1)-indexed subtree slices,
 * O(1) precomputed exclusion flags, and O(N)-total memoized text extraction.
 */
export function indexTree(root: Node): TreeIndex {
  const nodes: Element[] = [];
  const enter = new Map<Element, number>();
  const exit = new Map<Element, number>();
  const excludedList: number[] = [];
  const ignoredSelfList: number[] = [];

  type Frame = { node: Element; entering: boolean; parentExcluded: boolean };
  const stack: Frame[] = [];
  const pushChildElements = (parent: Node, parentExcluded: boolean) => {
    if (!("childNodes" in parent)) return;
    for (let i = parent.childNodes.length - 1; i >= 0; i--) {
      const child = parent.childNodes[i];
      if (child && element(child)) {
        stack.push({ node: child, entering: true, parentExcluded });
      }
    }
  };
  const rootExcluded = element(root) ? ignoredElement(root) : false;
  pushChildElements(root, rootExcluded);
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.entering) {
      const idx = nodes.length;
      nodes.push(frame.node);
      enter.set(frame.node, idx);
      const selfIgnored = ignoredElement(frame.node);
      const isExcl = frame.parentExcluded || selfIgnored;
      ignoredSelfList.push(selfIgnored ? 1 : 0);
      excludedList.push(isExcl ? 1 : 0);
      stack.push({ node: frame.node, entering: false, parentExcluded: isExcl });
      pushChildElements(frame.node, isExcl);
    } else {
      exit.set(frame.node, nodes.length - 1);
    }
  }
  const excludedFlag = Uint8Array.from(excludedList);
  const ignoredSelfFlag = Uint8Array.from(ignoredSelfList);

  const descendantsOf = (node: Node): Element[] => {
    if (node === root) return nodes.slice();
    if (element(node)) {
      const start = enter.get(node);
      if (start !== undefined) {
        return nodes.slice(start + 1, exit.get(node)! + 1);
      }
    }
    return descendants(node);
  };

  const isDescendantOf = (child: Element, ancestor: Element): boolean => {
    const cIdx = enter.get(child);
    const aEnter = enter.get(ancestor);
    const aExit = exit.get(ancestor);
    if (cIdx !== undefined && aEnter !== undefined && aExit !== undefined) {
      return aEnter < cIdx && cIdx <= aExit;
    }
    let current: Node | null | undefined = child.parentNode;
    while (current) {
      if (current === ancestor) return true;
      current = "parentNode" in current ? current.parentNode : null;
    }
    return false;
  };

  const isExcluded = (node: Element): boolean => {
    const idx = enter.get(node);
    return idx !== undefined ? excludedFlag[idx] === 1 : excluded(node);
  };

  const rawTextCache = new WeakMap<Node, string>();
  const cleanTextCache = new WeakMap<Node, string>();
  const rawTextOf = (node: Node): string => {
    if (node.nodeName === "#text") return (node as Tree.TextNode).value;
    const cached = rawTextCache.get(node);
    if (cached !== undefined) return cached;
    let result: string;
    if (!element(node) && !("childNodes" in node)) {
      result = "";
    } else if (element(node)) {
      const idx = enter.get(node);
      const selfIgnored =
        idx !== undefined ? ignoredSelfFlag[idx] === 1 : ignoredElement(node);
      if (selfIgnored || node.tagName === "iframe") {
        result = "";
      } else if (node.tagName === "img") {
        result = attr(node, "alt");
      } else {
        const kids = node.childNodes;
        let inner = "";
        for (const kid of kids) inner += rawTextOf(kid);
        result = blocks.has(node.tagName) ? `\n${inner}\n` : inner;
      }
    } else if ("childNodes" in node) {
      const kids = node.childNodes;
      let inner = "";
      for (const kid of kids) inner += rawTextOf(kid);
      result = inner;
    } else {
      result = "";
    }
    rawTextCache.set(node, result);
    return result;
  };

  const cleanText = (node: Node): string => {
    const cached = cleanTextCache.get(node);
    if (cached !== undefined) return cached;
    const result = clean(rawTextOf(node));
    cleanTextCache.set(node, result);
    return result;
  };

  const pageTextCache = new WeakMap<Node, string>();
  const pageTextWithoutNoise = (node: Node): string => {
    if (node.nodeName === "#text") return (node as Tree.TextNode).value;
    const cached = pageTextCache.get(node);
    if (cached !== undefined) return cached;
    let result: string;
    if (!element(node) && !("childNodes" in node)) {
      result = "";
    } else if (element(node) && isHiddenOrNoiseNode(node, false)) {
      result = "";
    } else if (element(node) && node.tagName === "img") {
      result = attr(node, "alt");
    } else {
      const kids = node.childNodes;
      let content = "";
      for (const kid of kids) {
        content += pageTextWithoutNoise(kid);
      }
      const inner = (element(node) && tooltipText(node, content)) || content;
      if (element(node) && node.tagName === "li") result = `\n• ${inner}\n`;
      else if (element(node) && node.tagName === "br") result = "\n";
      else {
        result =
          element(node) &&
          (blocks.has(node.tagName) ||
            node.tagName === "header" ||
            node.tagName === "aside" ||
            node.tagName === "dt" ||
            node.tagName === "dd")
            ? `\n${inner}\n`
            : inner;
      }
    }
    pageTextCache.set(node, result);
    return result;
  };

  return {
    nodes,
    enter,
    exit,
    excludedFlag,
    ignoredSelfFlag,
    descendantsOf,
    isDescendantOf,
    isExcluded,
    cleanText,
    pageTextWithoutNoise,
  };
}

/** A page as it came, read into elements once. */
export interface InventoryDocument {
  nodes: Element[];
  tree: TreeIndex;
  scripts: ReturnType<typeof takeScripts>["scripts"];
}

export function inventoryDocument(html: string): InventoryDocument {
  const { markup, scripts } = takeScripts(html);
  const tree = indexTree(parse(markup));
  return { nodes: tree.nodes, tree, scripts };
}
