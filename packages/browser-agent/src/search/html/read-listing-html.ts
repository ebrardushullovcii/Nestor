import { parse } from "parse5";
import {
  type Node,
  type Element,
  element,
  attr,
  descendants,
  clean,
  text,
  excluded,
  link,
  textOfSkipping,
  isInsideSkippedSubtree,
} from "./elements";
import { tooltipText } from "./clean-page-text";
import { type TreeIndex, indexTree } from "./tree-index";
import {
  collectNonSemanticChrome,
  findHeadingFallbackRoot,
  skipRowNavigation,
} from "./listing-chrome";
import { sameCanonicalPortalUrl } from "./vacancy-links";
import { htmlToPlainText } from "./html-to-text";
import { scriptType } from "./job-posting";
import { listingPageEvidence } from "./listing-page-text";

const STRAY_NON_CONTENT_TAG_PATTERN =
  /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>|<(?:link|meta)\b[^>]*\/?>|<\/?(?:link|meta|style|script|noscript|template)\b[^>]*>/giu;

const ENCODED_NON_CONTENT_TAG_PATTERN =
  /&lt;\s*\/?(?:link|meta|style|script|noscript|template)\b/iu;

export function cleanListingText(rawText: string): string {
  let value = rawText;
  if (
    /<\/?[a-z][^>]*>/iu.test(value) ||
    ENCODED_NON_CONTENT_TAG_PATTERN.test(value)
  ) {
    value = htmlToPlainText(value);
  }
  if (STRAY_NON_CONTENT_TAG_PATTERN.test(value)) {
    STRAY_NON_CONTENT_TAG_PATTERN.lastIndex = 0;
    value = clean(value.replace(STRAY_NON_CONTENT_TAG_PATTERN, " "));
  }
  STRAY_NON_CONTENT_TAG_PATTERN.lastIndex = 0;
  return value;
}

// Some detail pages also render the full catalogue as pairs of summary and
// description rows. Bind the published URL to its row group before reading
// prose, links, images or tooltips. A repeated job title is not an identifier.
function publishedRowGroup(
  nodes: Element[],
  pageUrl: string,
): Element | undefined {
  const matches: Element[] = [];
  for (const node of nodes) {
    if (node.tagName !== "tr" || !attr(node, "data-id")) continue;
    if (
      descendants(node).some((a) => {
        if (
          a.tagName !== "a" ||
          !attr(a, "href") ||
          attr(a, "itemprop") !== "url"
        )
          return false;
        const target = link(a, pageUrl);
        return target && sameCanonicalPortalUrl(target, pageUrl);
      })
    )
      matches.push(node);
  }
  const selected = matches.at(0);
  if (!selected || matches.length !== 1) return;
  const parent = selected.parentNode;
  if (!parent || !element(parent)) return;
  const rows = parent.childNodes
    .filter(element)
    .filter((row) => row.tagName === "tr" && attr(row, "data-id"));
  const own = rows.filter(
    (row) => attr(row, "data-id") === attr(selected, "data-id"),
  );
  // The catalogue can load after the selected pair. The same job must
  // read identically before and after adjacent vacancies arrive.
  if (
    !own.some(
      (row) =>
        (own.length !== rows.length || row !== selected) &&
        descendants(row).some(
          (node) => attr(node, "itemprop") === "description" && text(node),
        ),
    )
  )
    return;
  return { ...parent, childNodes: own };
}

/** The page's markup without what never shows, and whether its own code could still draw more. */
function visibleMarkup(html: string) {
  // These nodes never contribute visible detail text. Keep the original HTML
  // for published facts and links, but avoid parsing large hydration payloads
  // into a second tree just to discard them while reading the listing body.
  let hasApplicationScript = false;
  // Keep <iframe>, <svg>, <canvas>, and media elements for parse5 so
  // self-closing tags (<svg/>) and comments (<!-- <svg> -->) are always parsed
  // by the HTML5 parser (ignored/textOf still skip their text, while <iframe>
  // keeps hasInteractiveContent true). Strip comments and self-closing tags
  // first before discarding large script/style/noscript/template blobs.
  const markup = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(
      /<(script|style|noscript|template)(?:(?=[\s/])((?:[^>"']|"[^"]*"|'[^']*')*?))?\/>/giu,
      (_match, tag: string, attributes?: string) => {
        if (
          tag.toLowerCase() === "script" &&
          scriptType(attributes ?? "") !== "application/ld+json"
        )
          hasApplicationScript = true;
        return " ";
      },
    )
    .replace(
      /<(script|style|noscript|template)(?=[\s/>])([^>]*)>[\s\S]*?<\/\1\s*>/giu,
      (_match, tag: string, attributes: string) => {
        if (
          tag.toLowerCase() === "script" &&
          scriptType(attributes) !== "application/ld+json"
        )
          hasApplicationScript = true;
        return " ";
      },
    )
    .replace(/<(?:link|meta)(?=[\s/>])[^>]*\/?>/giu, " ");
  return { markup, hasApplicationScript };
}

/** The part of the page that holds the listing, and what inside it is only the site's frame. */
function listingRoot(
  tree: TreeIndex,
  nodes: Element[],
  normalizedExpectedTitle: string,
  rows: Element | undefined,
): { root: Element | undefined; skippedChrome: Set<Element> } {
  const articles = nodes.filter((node) => node.tagName === "article");
  const article = articles.find((node) =>
    tree
      .descendantsOf(node)
      .some(
        (child) =>
          child.tagName === "h1" &&
          tree.cleanText(child).toLowerCase() === normalizedExpectedTitle,
      ),
  );
  const semanticRoot =
    rows ??
    article ??
    nodes.find(
      (node) => node.tagName === "main" || attr(node, "role") === "main",
    ) ??
    (articles.length === 1 ? articles[0] : undefined);
  let root = semanticRoot;
  let skippedChrome = new Set<Element>();
  const chromeScope =
    semanticRoot ?? nodes.find((node) => node.tagName === "body");
  if (chromeScope) {
    const scopeNodes = tree
      .descendantsOf(chromeScope)
      .filter((node) => !tree.isExcluded(node));
    const h1s = scopeNodes.filter(
      (node) => node.tagName === "h1" && tree.cleanText(node).length > 0,
    );
    const anchorHeading =
      (normalizedExpectedTitle
        ? (h1s.find(
            (node) =>
              tree.cleanText(node).toLowerCase() === normalizedExpectedTitle,
          ) ??
          h1s.find((node) =>
            tree
              .cleanText(node)
              .toLowerCase()
              .includes(normalizedExpectedTitle),
          ))
        : undefined) ?? (h1s.length === 1 ? h1s[0] : undefined);
    const protectedAncestors = new Set<Node>();
    for (
      let current: Node | undefined = anchorHeading;
      current;
      current =
        "parentNode" in current ? (current.parentNode ?? undefined) : undefined
    ) {
      protectedAncestors.add(current);
    }
    skippedChrome = collectNonSemanticChrome(
      chromeScope,
      protectedAncestors,
      tree,
    );
    if (rows) skipRowNavigation(rows, skippedChrome);
    if (!semanticRoot) {
      root = findHeadingFallbackRoot(chromeScope, anchorHeading, skippedChrome);
    }
  }
  return { root, skippedChrome };
}

/** Preserve the whole semantic listing, including requirements outside JSON-LD. */
export function readListingHtml(
  html: string,
  expectedTitle: string,
  visibleText?: string,
  pageUrl?: string,
): {
  scopedLinks?: { label: string; url: string }[];
  text: string;
  hasInteractiveContent: boolean;
  detailHeading: boolean;
  renderSuggested: boolean;
  inlineImages?: {
    alt: string;
    title: string;
    width: string;
    height: string;
  }[];
} {
  const { markup, hasApplicationScript } = visibleMarkup(html);
  const doc = parse(markup),
    tree = indexTree(doc),
    allNodes = tree.nodes,
    nodes = allNodes.filter((node) => !tree.isExcluded(node));
  const normalizedExpectedTitle = expectedTitle.trim().toLowerCase();
  const rows = pageUrl ? publishedRowGroup(nodes, pageUrl) : undefined;
  const listing = listingRoot(tree, nodes, normalizedExpectedTitle, rows);
  const root = listing.root ?? doc;
  const { skippedChrome } = listing;
  const rootNodes = tree
    .descendantsOf(root)
    .filter(
      (node) =>
        !tree.isExcluded(node) && !isInsideSkippedSubtree(node, skippedChrome),
    );
  // A site can mount the job title above its main description. A matching
  // heading still signals that the page has rendered, even outside <main>.
  const detailHeading =
    !!rows ||
    allNodes.some(
      (node) =>
        node.tagName === "h1" &&
        !excluded(node, true, true) &&
        tree.cleanText(node).toLowerCase() === normalizedExpectedTitle,
    );
  const bodyText =
    skippedChrome.size > 0
      ? clean(textOfSkipping(root, skippedChrome))
      : tree.cleanText(root);
  let description = cleanListingText(bodyText);
  // Rendered text can supply missing prose from frames. Choose the body
  // before adding tooltip labels, which don't count as rendered prose.
  if (
    !rows &&
    visibleText &&
    description.replace(expectedTitle, "").trim().length < 120
  ) {
    const visible = htmlToPlainText(visibleText, { stripPageChrome: true });
    if (visible.length > description.length) description = visible;
  }
  const tooltips = new Set(
    rootNodes.map((node) => tooltipText(node).trim()).filter(Boolean),
  );
  // Image-only descriptions disappear from both innerText and textContent.
  // Send the page's labels, never asset or tracking URLs, alongside the text.
  const inlineImages = rootNodes
    .filter((node) => node.tagName === "img")
    .map((node) => ({
      alt: attr(node, "alt"),
      title: attr(node, "title"),
      width: attr(node, "width"),
      height: attr(node, "height"),
    }));
  return {
    ...(rows && pageUrl
      ? { scopedLinks: listingPageEvidence(rows, pageUrl).links }
      : {}),
    ...(inlineImages.length ? { inlineImages } : {}),
    text: [description, ...tooltips].filter(Boolean).join("\n\n"),
    hasInteractiveContent: rootNodes.some((node) =>
      ["a", "button", "input", "select", "iframe"].includes(node.tagName),
    ),
    detailHeading,
    renderSuggested: !detailHeading && hasApplicationScript,
  };
}
