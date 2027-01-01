import {
  parse,
  parseFragment,
  type DefaultTreeAdapterTypes as Tree,
} from "parse5";
import type { ExtractListingDetailInput } from "@nestor/contracts";
import { collapseWhitespace } from "./html-to-text";
import { takeScripts, extractJobPostingFromJsonLd } from "./job-posting";
import {
  NON_TEXT_HTML_TAGS,
  CHROME_HTML_TAGS,
  BLOCK_HTML_TAGS,
  isElementNode,
  elementAttr,
} from "./html-tags";
import { normalizePlainText } from "./html-entities";

// ---------------------------------------------------------------------------
// Page text for the model
// ---------------------------------------------------------------------------

/**
 * The readable text of a listing page with no JobPosting record, for the
 * model to read (ADR 0041). This only converts markup to text: scripts and
 * styles go, all body sections stay available, and the page title and site name lead so the model knows whose page it
 * is. Deciding what the posting says is the model's job, not this function's.
 */
export function listingPageText(html: string): string {
  // One read checks a page for a bot wall, a sign-in wall and a closed notice,
  // each from this text; converting a large page once spares a burst of
  // page-sized strings per listing during a search.
  const known = recentPageText.find((entry) => entry.html === html);
  if (known) return known.text;
  const text = convertListingPageText(html);
  recentPageText.unshift({ html, text });
  recentPageText.length = Math.min(recentPageText.length, RECENT_PAGE_TEXT);
  return text;
}

/** About as many pages as a search reads at once. */
const RECENT_PAGE_TEXT = 8;

const recentPageText: { html: string; text: string }[] = [];

function isTextNode(node: Tree.Node): node is Tree.TextNode {
  return node.nodeName === "#text" && "value" in node;
}

function childNodesOf(node: Tree.Node): readonly Tree.Node[] {
  return "childNodes" in node && Array.isArray(node.childNodes)
    ? node.childNodes
    : [];
}

function hasElementAttr(element: Tree.Element, name: string): boolean {
  const lower = name.toLowerCase();
  return element.attrs.some((entry) => entry.name.toLowerCase() === lower);
}

function findFirstElement(
  root: Tree.Node,
  predicate: (el: Tree.Element) => boolean,
  skipNonText = true,
): Tree.Element | null {
  const stack: Tree.Node[] = [...childNodesOf(root)].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || !isElementNode(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (skipNonText && NON_TEXT_HTML_TAGS.has(tag)) continue;
    if (predicate(node)) return node;
    const children = childNodesOf(node);
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) stack.push(child);
    }
  }
  return null;
}

function renderHtmlNodeText(
  root: Tree.Node,
  { stripPageChrome = false, parseEmbeddedHtmlInText = false } = {},
): string {
  const parts: string[] = [];
  const walk = (node: Tree.Node, embeddedDepth = 0): void => {
    if (isTextNode(node)) {
      if (
        parseEmbeddedHtmlInText &&
        embeddedDepth === 0 &&
        /<[a-z!/]/iu.test(node.value)
      ) {
        const embedded = parseFragment(node.value);
        walk(embedded, 1);
      } else {
        parts.push(node.value);
      }
      return;
    }
    if (isElementNode(node)) {
      const tag = node.tagName.toLowerCase();
      if (NON_TEXT_HTML_TAGS.has(tag)) return;
      if (
        stripPageChrome &&
        (CHROME_HTML_TAGS.has(tag) ||
          (tag === "dialog" && !hasElementAttr(node, "open")))
      ) {
        return;
      }
      if (tag === "br") {
        parts.push("\n");
        return;
      }
      if (tag === "li") {
        parts.push("\n• ");
        for (const child of childNodesOf(node)) walk(child, embeddedDepth);
        parts.push("\n\n");
        return;
      }
      if (tag === "td" || tag === "th") {
        parts.push(" ");
        for (const child of childNodesOf(node)) walk(child, embeddedDepth);
        parts.push(" ");
        return;
      }
      const isBlock = BLOCK_HTML_TAGS.has(tag);
      if (isBlock) {
        parts.push("\n");
      } else {
        parts.push(" ");
      }
      for (const child of childNodesOf(node)) walk(child, embeddedDepth);
      if (isBlock) {
        parts.push("\n\n");
      } else {
        parts.push(" ");
      }
      return;
    }
    for (const child of childNodesOf(node)) walk(child, embeddedDepth);
  };
  walk(root);
  return normalizePlainText(parts.join(""));
}

function convertListingPageText(html: string): string {
  const document = parse(html);
  const titleNode = findFirstElement(
    document,
    (el) => el.tagName.toLowerCase() === "title",
  );
  const title = titleNode
    ? collapseWhitespace(renderHtmlNodeText(titleNode))
    : "";
  const siteName = readMetaContent(document, "og:site_name");
  const bodyNode = findFirstElement(
    document,
    (el) => el.tagName.toLowerCase() === "body",
  );
  const text = [
    title ? `Page title: ${title}` : null,
    siteName ? `Site name: ${siteName}` : null,
    renderHtmlNodeText(bodyNode ?? document),
  ]
    .filter(Boolean)
    .join("\n\n");
  return text;
}

function readMetaContent(
  document: Tree.Document,
  property: string,
): string | null {
  const target = property.toLowerCase();
  const metaNode = findFirstElement(document, (el) => {
    if (el.tagName.toLowerCase() !== "meta") return false;
    const prop = elementAttr(el, "property")?.toLowerCase();
    const name = elementAttr(el, "name")?.toLowerCase();
    return prop === target || name === target;
  });
  const content = metaNode ? elementAttr(metaNode, "content") : null;
  if (!content) return null;
  const value = collapseWhitespace(content);
  return value || null;
}

/** Link labels and destinations are page data; the model selects the route. */
export function listingPageLinks(
  html: string,
  baseUrl: string,
): Array<{ label: string; url: string }> {
  return listingPageEvidence(parse(html), baseUrl).links;
}

/** A client-rendered vacancy can publish its text in the document head before the body loads. */
export function readListingPublication(input: ExtractListingDetailInput) {
  if (!input.html) return { links: [], descriptions: [], structured: null };
  const { markup, scripts } = takeScripts(input.html);
  return {
    ...listingPageEvidence(parse(markup), input.url),
    structured: extractJobPostingFromJsonLd(scripts, input),
  };
}

export function listingPageEvidence(document: Tree.Node, baseUrl: string) {
  const links: Array<{ label: string; url: string }> = [];
  const descriptions = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: Tree.Node): void => {
    if (isElementNode(node)) {
      const tag = node.tagName.toLowerCase();
      if (NON_TEXT_HTML_TAGS.has(tag)) return;
      if (tag === "meta") {
        const field = (
          elementAttr(node, "property") ?? elementAttr(node, "name")
        )?.toLowerCase();
        if (
          field === "description" ||
          field === "og:description" ||
          field === "twitter:description"
        ) {
          const content = elementAttr(node, "content")?.trim();
          if (content) descriptions.add(content);
        }
      }
      if (tag === "a") {
        const href = elementAttr(node, "href")?.trim();
        if (href && !href.startsWith("#")) {
          try {
            const url = new URL(href, baseUrl);
            if (
              (url.protocol === "http:" || url.protocol === "https:") &&
              !/\.(?:avif|gif|ico|jpe?g|png|svg|webp|css|js|mjs|woff2?|ttf|eot|mp[34]|webm)(?:$)/iu.test(
                url.pathname,
              ) &&
              !seen.has(url.toString())
            ) {
              seen.add(url.toString());
              const label =
                collapseWhitespace(renderHtmlNodeText(node)) ||
                collapseWhitespace(elementAttr(node, "aria-label") ?? "");
              links.push({ label, url: url.toString() });
            }
          } catch {
            /* An invalid destination cannot be handed to the model. */
          }
        }
      }
    }
    for (const child of childNodesOf(node)) visit(child);
  };
  visit(document);
  return { links, descriptions: [...descriptions] };
}
