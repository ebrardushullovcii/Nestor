import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import {
  type Node,
  type Element,
  blocks,
  element,
  attr,
  descendants,
  clean,
  text,
} from "./elements";
import { htmlToPlainText } from "./html-to-text";

export const APPLY_ACTION_LABEL_PATTERN =
  /\b(?:apply|bewerben|postuler|solicitar|応募する)\b/iu;

// A short visible label can stand for a whole list of places on hover.
// Keep the expansion next to its label, including after a tooltip widget
// has moved the native title into a data attribute.
export function tooltipText(node: Element, inner?: string): string {
  if (node.attrs.length === 0) return "";
  let title = "";
  for (const a of node.attrs) {
    if (
      a.name === "title" ||
      a.name === "data-bs-original-title" ||
      a.name === "data-original-title" ||
      a.name === "data-bs-title"
    ) {
      if (a.name === "title" && a.value) {
        title = a.value;
        break;
      }
      if (!title && a.value) title = a.value;
    }
  }
  if (!title) return "";
  const detail = (title.includes("<") ? htmlToPlainText(title) : title)
    .trim()
    .replace(/\s*\n\s*/gu, " · ")
    .replace(/\s+/gu, " ");
  const label = (inner ?? text(node)).replace(/\s+/gu, " ").trim();
  if (!detail || detail === label) return "";
  return `${inner ?? label} (tooltip: ${detail})`;
}

const PAGE_NOISE_IGNORED_TAGS = new Set([
  "script",
  "style",
  "link",
  "meta",
  "template",
  "noscript",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
]);

const COOKIE_CONSENT_ATTR_PATTERN =
  /(?:^|[\s_-])(?:onetrust|cookiebot|cookie-?(?:banner|consent|modal|overlay)|consent-?(?:banner|modal|overlay))(?:$|[\s_-])/iu;

export function isHiddenOrNoiseNode(
  node: Element,
  stripNavAndFooter = false,
): boolean {
  if (PAGE_NOISE_IGNORED_TAGS.has(node.tagName)) return true;
  if (
    stripNavAndFooter &&
    (node.tagName === "nav" || node.tagName === "footer")
  )
    return true;
  const attrs = node.attrs;
  // A closed <dialog> is hidden by default in HTML; preserve <dialog open>.
  if (node.tagName === "dialog" && !attrs.some((a) => a.name === "open")) {
    return true;
  }
  if (attrs.length === 0) return false;
  let style = "";
  let marker = "";
  for (const a of attrs) {
    if (a.name === "hidden") return true;
    if (a.name === "aria-hidden" && a.value === "true") return true;
    if (a.name === "style") style = a.value;
    else if (
      a.name === "id" ||
      a.name === "class" ||
      a.name === "data-testid" ||
      a.name === "aria-label"
    ) {
      if (a.value) marker = marker ? `${marker} ${a.value}` : a.value;
    }
  }
  if (
    style.length > 0 &&
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(
      style,
    )
  ) {
    return true;
  }
  if (marker.length > 0 && COOKIE_CONSENT_ATTR_PATTERN.test(marker)) {
    const subNodes = descendants(node);
    const hasProtectedContent = subNodes.some(
      (child) =>
        child.tagName === "h1" ||
        child.tagName === "main" ||
        child.tagName === "article" ||
        child.tagName === "input" ||
        child.tagName === "select" ||
        child.tagName === "textarea" ||
        ((child.tagName === "a" || child.tagName === "button") &&
          APPLY_ACTION_LABEL_PATTERN.test(
            attr(child, "aria-label") || text(child),
          )),
    );
    if (!hasProtectedContent && text(node).length < 500) {
      return true;
    }
  }
  return false;
}

function pageTextWithoutNoiseOf(node: Node, stripNavAndFooter = false): string {
  if (node.nodeName === "#text") return (node as Tree.TextNode).value;
  if (!element(node) && !("childNodes" in node)) return "";
  if (element(node) && isHiddenOrNoiseNode(node, stripNavAndFooter)) return "";
  if (element(node) && node.tagName === "img") return attr(node, "alt");
  const content = node.childNodes
    .map((child) => pageTextWithoutNoiseOf(child, stripNavAndFooter))
    .join("");
  const inner = (element(node) && tooltipText(node, content)) || content;
  if (element(node) && node.tagName === "li") return `\n• ${inner}\n`;
  if (element(node) && node.tagName === "br") return "\n";
  return element(node) &&
    (blocks.has(node.tagName) ||
      ["header", "aside", "dt", "dd"].includes(node.tagName))
    ? `\n${inner}\n`
    : inner;
}

/**
 * Readable full-page text for page_read: preserves page title, site name,
 * headings, job content, sidebars with hiring rules, and ordinary navigation
 * (which sharePageText factors out across pages), while stripping hidden DOM,
 * inline SVGs/media, and unambiguous cookie-consent overlays without deleting
 * containers that hold apply controls, forms, or job text.
 */
export function readCleanPageText(
  html: string,
  options?: { stripNavAndFooter?: boolean },
): string {
  if (!html) return "";
  const stripNavAndFooter = options?.stripNavAndFooter === true;
  // Strip comments and self-closing script/style/noscript/template tags first;
  // parse5 handles <svg/>, <svg>...</svg>, <canvas>, and <dialog open> cleanly.
  const preStripped = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(
      /<(?:script|style|noscript|template)(?:(?=[\s/])(?:[^>"']|"[^"]*"|'[^']*')*?)?\/>/giu,
      " ",
    )
    .replace(
      /<(script|style|noscript|template)(?=[\s/>])[^>]*>[\s\S]*?<\/\1\s*>/giu,
      " ",
    );
  const doc = parse(preStripped);
  const allNodes = descendants(doc);
  const isInsideIgnoredTag = (node: Element): boolean => {
    let parent: Node | undefined =
      "parentNode" in node ? (node.parentNode ?? undefined) : undefined;
    while (parent) {
      if (element(parent) && PAGE_NOISE_IGNORED_TAGS.has(parent.tagName)) {
        return true;
      }
      parent =
        "parentNode" in parent ? (parent.parentNode ?? undefined) : undefined;
    }
    return false;
  };
  const titleNode = allNodes.find(
    (node) => node.tagName === "title" && !isInsideIgnoredTag(node),
  );
  const title = titleNode
    ? clean(pageTextWithoutNoiseOf(titleNode)).replace(/\s+/gu, " ").trim()
    : "";
  const siteNameMeta = allNodes.find(
    (node) =>
      node.tagName === "meta" &&
      (attr(node, "property").toLowerCase() === "og:site_name" ||
        attr(node, "name").toLowerCase() === "og:site_name") &&
      attr(node, "content").trim().length > 0,
  );
  const siteName = siteNameMeta
    ? attr(siteNameMeta, "content").replace(/\s+/gu, " ").trim()
    : "";
  const body = allNodes.find((node) => node.tagName === "body") ?? doc;
  const bodyText = clean(pageTextWithoutNoiseOf(body, stripNavAndFooter));
  return [
    title ? `Page title: ${title}` : null,
    siteName ? `Site name: ${siteName}` : null,
    bodyText || null,
  ]
    .filter(Boolean)
    .join("\n\n");
}
