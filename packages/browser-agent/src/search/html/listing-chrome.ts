import {
  type Node,
  type Element,
  element,
  attr,
  descendants,
  clean,
  text,
  textOfSkipping,
} from "./elements";
import { APPLY_ACTION_LABEL_PATTERN } from "./clean-page-text";
import type { TreeIndex } from "./tree-index";

const CHROME_CONTAINER_TAGS = new Set(["div", "ul", "ol", "section", "menu"]);

const PROMO_CONTAINER_TAGS = new Set(["div", "section", "p", "a"]);

const CHROME_ATTR_PATTERN =
  /(?:^|[\s_-])(?:sidebar|sidenav|navbar|navmenu|drawer|hamburger|site-?nav|top-?nav|main-?nav|left-?nav|right-?nav|mobile-?menu|mega-?menu|nav-?bar|nav-?menu|side-?bar|side-?nav|footer-?links|site-?footer|site-?header|cookie-?banner|consent-?banner|onetrust|cookiebot)(?:$|[\s_-])/iu;

const PROMO_BANNER_ATTR_PATTERN =
  /(?:^|[\s_-])(?:ad-?banner|banner-?ad|ads?-?box|ads?-?slot|ads?-?container|ads?-?wrapper|advertisement|sponsored-?(?:banner|box|card|block|post|slot)|promo(?:-?(?:banner|bar|box|card|strip|block|alert|cta|modal|notice))?|announcement(?:-?(?:banner|bar|box|strip))?|sale-?banner|discount-?banner|upsell(?:-?(?:banner|box|card))?|marketing-?banner|newsletter-?(?:banner|box|signup)|cta-?banner|campaign-?banner|top-?banner|flash-?sale)(?:$|[\s_-])/iu;

const PROMO_OFFER_TEXT_PATTERN =
  /(?:\b(?:black friday|cyber monday|limited[- ]time offer|flash sale|special offer|promo code|coupon code)\b[^.\n]{0,80}(?:\d{1,2}\s*%\s*off|-\s*\d{1,2}\s*%|save\s+\d{1,2}\s*%|first month|discount|deal|subscribe|upgrade))|(?:\b(?:-\s*\d{1,2}\s*%|\d{1,2}\s*%\s*off)\b[^.\n]{0,60}\b(?:first month|subscription|membership|pro plan|upgrade|promo|sale|off your|black friday|cyber monday)\b)/iu;

function isNonSemanticChromeContainer(
  node: Element,
  protectedAncestors: ReadonlySet<Node>,
  tree: TreeIndex,
): boolean {
  const isChromeContainer = CHROME_CONTAINER_TAGS.has(node.tagName);
  const isPromoContainer = PROMO_CONTAINER_TAGS.has(node.tagName);
  if (!isChromeContainer && !isPromoContainer) return false;
  if (protectedAncestors.has(node)) return false;
  const subNodes = tree
    .descendantsOf(node)
    .filter((child) => !tree.isExcluded(child));
  if (
    subNodes.some(
      (child) =>
        child.tagName === "h1" ||
        child.tagName === "main" ||
        child.tagName === "article" ||
        child.tagName === "iframe" ||
        ((child.tagName === "a" || child.tagName === "button") &&
          APPLY_ACTION_LABEL_PATTERN.test(
            attr(child, "aria-label") || tree.cleanText(child),
          )),
    )
  )
    return false;
  const nodeText = tree.cleanText(node);
  if (!nodeText) return false;
  const anchors = subNodes.filter((child) => child.tagName === "a");
  const anchorCount = anchors.length + (node.tagName === "a" ? 1 : 0);
  const linkTextLen =
    node.tagName === "a"
      ? nodeText.length
      : anchors.reduce((sum, anchor) => sum + tree.cleanText(anchor).length, 0);
  const nonLinkTextLen = Math.max(0, nodeText.length - linkTextLen);
  const linkRatio = linkTextLen / nodeText.length;

  const marker = [
    attr(node, "id"),
    attr(node, "class"),
    attr(node, "data-testid"),
    attr(node, "aria-label"),
  ].join(" ");
  const hasPromoDataAttr = node.attrs.some((a) =>
    /^data-(?:ad|ads|promo|sponsor|campaign)(?:$|[-_])/iu.test(a.name),
  );
  if (
    isPromoContainer &&
    nodeText.length < 500 &&
    (PROMO_BANNER_ATTR_PATTERN.test(marker) || hasPromoDataAttr) &&
    !/^(?:apply(?: now| for (?:this |the )?(?:job|role|position))?)$/iu.test(
      nodeText,
    )
  ) {
    return true;
  }
  if (
    isPromoContainer &&
    nodeText.length <= 280 &&
    anchorCount >= 1 &&
    PROMO_OFFER_TEXT_PATTERN.test(nodeText)
  ) {
    return true;
  }
  if (!isChromeContainer) return false;
  if (CHROME_ATTR_PATTERN.test(marker)) {
    if (anchorCount >= 2 && (linkRatio >= 0.45 || nonLinkTextLen < 400)) {
      return true;
    }
    if (anchorCount <= 1 && nonLinkTextLen < 160) {
      return true;
    }
  }
  return (
    anchorCount >= 6 && linkRatio >= 0.6 && nonLinkTextLen / anchorCount < 25
  );
}

export function collectNonSemanticChrome(
  root: Element,
  protectedAncestors: ReadonlySet<Node>,
  tree: TreeIndex,
): Set<Element> {
  const skipped = new Set<Element>();
  const stack: Element[] = [];
  const pushChildren = (parent: Node) => {
    if (!("childNodes" in parent)) return;
    for (let index = parent.childNodes.length - 1; index >= 0; index -= 1) {
      const child = parent.childNodes[index];
      if (child && element(child) && !tree.isExcluded(child)) stack.push(child);
    }
  };
  pushChildren(root);
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (isNonSemanticChromeContainer(current, protectedAncestors, tree)) {
      skipped.add(current);
      continue;
    }
    pushChildren(current);
  }
  return skipped;
}

export function findHeadingFallbackRoot(
  body: Element,
  anchorHeading: Element | undefined,
  skippedChrome: ReadonlySet<Element>,
): Element {
  if (!anchorHeading) return body;
  const headingTextLen = text(anchorHeading).length;
  const bodyCleanLen = clean(textOfSkipping(body, skippedChrome)).length;
  if (bodyCleanLen <= headingTextLen) return body;
  const minCaptureLen = Math.floor(bodyCleanLen * 0.6);

  let current = anchorHeading.parentNode;
  while (current && element(current) && current !== body) {
    const candidateLen = clean(textOfSkipping(current, skippedChrome)).length;
    if (candidateLen > headingTextLen && candidateLen >= minCaptureLen) {
      return current;
    }
    current = current.parentNode;
  }
  return body;
}

// A row can contain an employer navigation panel inside the published
// description, before its heading. Keep the row's action links as evidence,
// but don't mix a menu of sibling listings into this role's prose.
export function skipRowNavigation(rows: Element, skipped: Set<Element>) {
  for (const row of rows.childNodes.filter(element)) {
    const id = attr(row, "data-id");
    for (const description of descendants(row)) {
      if (attr(description, "itemprop") !== "description") continue;
      const parts = description.childNodes.filter(element);
      const heading = parts.findIndex(
        (part) =>
          part.tagName === "h1" ||
          descendants(part).some((node) => node.tagName === "h1"),
      );
      if (heading < 1) continue;
      for (const panel of parts.slice(0, heading)) {
        const children = panel.childNodes.filter(element);
        if (
          !children.some(
            (node) => node.tagName === "a" && attr(node, "data-job-id") === id,
          )
        )
          continue;
        if (
          !children.some(
            (node) =>
              node.tagName === "a" &&
              descendants(node).some((child) => child.tagName === "h2"),
          )
        )
          continue;
        for (const [index, node] of children.entries()) {
          const entries = node.childNodes.filter(element);
          if (
            entries.length < 2 ||
            !entries.every((item) => item.tagName === "a")
          )
            continue;
          if (clean(textOfSkipping(node, new Set(entries)))) continue;
          skipped.add(node);
          const caption = children[index - 1];
          if (caption?.tagName === "p" && text(caption).endsWith(":"))
            skipped.add(caption);
        }
      }
    }
  }
}
