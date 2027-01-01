import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

export type Node = Tree.Node;

export type Element = Tree.Element;

const ignored = new Set([
  "script",
  "style",
  "link",
  "meta",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "dialog",
  "template",
  "noscript",
  "svg",
  "canvas",
  "object",
  "embed",
  "audio",
  "video",
]);

export const blocks = new Set([
  "p",
  "div",
  "section",
  "article",
  "main",
  "li",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
  "br",
]);

export const element = (node: Node): node is Element => "tagName" in node;

export const attr = (node: Element, key: string): string =>
  node.attrs.find((a) => a.name === key)?.value ?? "";

export function descendants(node: Node): Element[] {
  const result: Element[] = [],
    pending: Node[] = [];
  const pushChildren = (parent: Node) => {
    if (!("childNodes" in parent)) return;
    for (let i = parent.childNodes.length - 1; i >= 0; i--) {
      const child = parent.childNodes[i];
      if (child && element(child)) pending.push(child);
    }
  };
  pushChildren(node);
  while (pending.length) {
    const child = pending.pop()!;
    if (element(child)) result.push(child);
    pushChildren(child);
  }
  return result;
}

export function textOf(node: Node, separator = ""): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (!element(node) && !("childNodes" in node)) return "";
  if (element(node) && (ignoredElement(node) || node.tagName === "iframe"))
    return "";
  if (element(node) && node.tagName === "img") return attr(node, "alt");
  const text =
    "childNodes" in node
      ? node.childNodes.map((child) => textOf(child, separator)).join(separator)
      : "";
  return element(node) && blocks.has(node.tagName) ? `\n${text}\n` : text;
}

export const clean = (value: string): string =>
  value
    .replace(/[\t \f\r]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

export const text = (node: Node): string => clean(textOf(node));

export function ignoredElement(
  node: Element,
  excludeForms = true,
  includeHeader = false,
): boolean {
  const skipTag =
    ignored.has(node.tagName) && (node.tagName !== "form" || excludeForms);
  if (skipTag && !(includeHeader && node.tagName === "header")) return true;
  if (node.attrs.length === 0) return false;
  let role = "";
  let style = "";
  for (const a of node.attrs) {
    if (a.name === "hidden") return true;
    if (a.name === "aria-hidden" && a.value === "true") return true;
    if (a.name === "role") role = a.value;
    else if (a.name === "style") style = a.value;
  }
  return (
    (role === "banner" && !includeHeader) ||
    role === "navigation" ||
    role === "contentinfo" ||
    role === "complementary" ||
    role === "dialog" ||
    (style.length > 0 &&
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(
        style,
      ))
  );
}

export function excluded(
  node: Element,
  excludeForms = true,
  includeHeader = false,
): boolean {
  for (
    let parent: Node | undefined = node;
    parent;
    parent =
      "parentNode" in parent ? (parent.parentNode ?? undefined) : undefined
  ) {
    if (element(parent) && ignoredElement(parent, excludeForms, includeHeader))
      return true;
  }
  return false;
}

/** A login widget or script on a public page is not an access wall. */
export function listingSignInRequired(html: string): boolean {
  // Without a password field there is no sign-in form; most pages skip the parse.
  if (!/password|&#/iu.test(html)) return false;
  const nodes = descendants(parse(html));
  if (
    !nodes.some(
      (node) =>
        node.tagName === "input" &&
        attr(node, "type") === "password" &&
        !excluded(node, false),
    )
  )
    return false;
  const heading = nodes.find((node) => node.tagName === "h1");
  const body =
    nodes.find((node) => node.tagName === "main") ??
    nodes.find((node) => node.tagName === "body");
  return (
    /^(?:sign in|log in|login|authenticate|verify your)/iu.test(
      heading ? text(heading) : "",
    ) || Boolean(body && text(body).length < 1800)
  );
}

export function link(node: Element, base: string): string | null {
  try {
    const url = new URL(attr(node, "href"), base);
    return /^https?:$/u.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function urlAttr(
  node: Element,
  key: "href" | "src",
  base: string,
): string | null {
  const raw = attr(node, key).trim();
  if (!raw) return null;
  try {
    const resolved = new URL(raw, base);
    return /^https?:$/u.test(resolved.protocol) ? resolved.href : null;
  } catch {
    return null;
  }
}

/**
 * A link to a section of this same page, such as `#positions`, leads to the
 * listings already on it, never to another index. A `#/` or `#!` route is
 * another page of a client-routed site.
 */
export function samePageAnchor(href: string, page: string): boolean {
  const target = URL.parse(href);
  const current = URL.parse(page);
  if (!target || !current || !target.hash) return false;
  if (target.hash.startsWith("#/") || target.hash.startsWith("#!"))
    return false;
  target.hash = "";
  current.hash = "";
  return target.href === current.href;
}

export function textOfSkipping(
  node: Node,
  skipped: ReadonlySet<Element>,
): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (!element(node) && !("childNodes" in node)) return "";
  if (
    element(node) &&
    (ignoredElement(node) || node.tagName === "iframe" || skipped.has(node))
  )
    return "";
  if (element(node) && node.tagName === "img") return attr(node, "alt");
  const inner =
    "childNodes" in node
      ? node.childNodes.map((child) => textOfSkipping(child, skipped)).join("")
      : "";
  return element(node) && blocks.has(node.tagName) ? `\n${inner}\n` : inner;
}

export function isInsideSkippedSubtree(
  node: Element,
  skipped: ReadonlySet<Element>,
): boolean {
  if (skipped.size === 0) return false;
  for (
    let current: Node | undefined = node;
    current;
    current =
      "parentNode" in current ? (current.parentNode ?? undefined) : undefined
  ) {
    if (element(current) && skipped.has(current)) return true;
  }
  return false;
}
