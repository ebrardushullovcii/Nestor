import {
  type Node,
  type Element,
  element,
  attr,
  link,
  urlAttr,
  samePageAnchor,
} from "./elements";
import type { TreeIndex } from "./tree-index";
import type { InventoryPage } from "./inventory-page";

export const normalizePortalLabel = (raw: string): string =>
  raw
    .trim()
    .replace(/[\s→↗›»]+$/gu, "")
    .replace(/\s*\(\s*\d+\s*\)\s*$/u, "")
    .trim();

export const PORTAL_LINK_LABEL =
  /^(?:(?:view|see|explore|browse|search|find|check out)\s+)?(?:(?:all|our|current|available|open)\s+)*(?:\d+\s+)?(?:open\s+)?(?:jobs|roles|positions|openings|opportunities|vacancies)(?:\s+(?:here|now|at\b.*))?$/iu;

// Read the observed control's accessible label, including counts and icons.
// These are navigation semantics, never a site-specific URL builder.
export const moreLabel = (tree: TreeIndex, node: Element) =>
  /^(?:(?:load|show|view|see)\s+(?:\d+\s+)?more(?:\s+(?:jobs|roles|positions|vacancies|opportunities|results))?|more\s+(?:jobs|roles|positions|vacancies|opportunities|results)|next(?:\s+(?:page|results|jobs|positions|vacancies))?)(?:\s*[→›»]+)?$/iu.test(
    (attr(node, "aria-label") || tree.cleanText(node))
      .replace(/\s+/gu, " ")
      .trim(),
  );

export const unavailable = (node: Element) => {
  for (
    let parent: Node | undefined = node;
    parent;
    parent =
      "parentNode" in parent ? (parent.parentNode ?? undefined) : undefined
  ) {
    if (
      element(parent) &&
      (parent.attrs.some((a) => a.name === "hidden" || a.name === "disabled") ||
        attr(parent, "aria-hidden") === "true" ||
        attr(parent, "aria-disabled") === "true")
    )
      return true;
  }
  return false;
};

/** A link to a numbered page of the same list. */
interface NumberedLink {
  page: number;
  href: string;
  isCurrent: boolean;
}

/** Of the links to other pages, the ones to read after this page. */
export function chooseNextPages(
  page: InventoryPage,
  input: {
    sequentialNext: ReadonlySet<string>;
    next: Set<string>;
    numberedNext: readonly NumberedLink[];
  },
) {
  const { sequentialNext, next, numberedNext } = input;
  if (sequentialNext.size > 0) {
    // Prefer explicit forward controls (rel="next" / "Next" / "More") so
    // pagination walks pages strictly in site order rather than jumping ahead
    // to last-page archive links (e.g. "1, 2, ..., 201, 202").
    for (const href of sequentialNext) next.add(href);
  } else if (numberedNext.length > 0) {
    // Keep numbered pagination in ascending page order and drop trailing
    // ellipsis-jump clusters (gap > 2) so chronological pagination never jumps
    // straight into the archive tail.
    const byPage = new Map<number, NumberedLink>();
    for (const entry of numberedNext) {
      if (!byPage.has(entry.page) || entry.isCurrent) {
        byPage.set(entry.page, entry);
      }
    }
    const sorted = [...byPage.values()].sort((a, b) => a.page - b.page);
    const clusters: Array<typeof sorted> = [];
    for (const entry of sorted) {
      const current = clusters.at(-1);
      if (!current || entry.page - current.at(-1)!.page > 2) {
        clusters.push([entry]);
      } else {
        current.push(entry);
      }
    }
    // Give explicit current-page markers precedence over URL query hints and
    // unlinked-current gaps (so "1 [current] 2 ... 97 99" stays on cluster 0).
    let activeClusterIndex = clusters.findIndex((cluster) =>
      cluster.some((entry) => entry.isCurrent),
    );
    if (activeClusterIndex === -1 && clusters.length > 1) {
      const pageMatch = /(?:[?&](?:page|p)=|\/page\/)(\d+)\b/iu.exec(page.url);
      const currentPage = pageMatch ? Number(pageMatch[1]) : null;
      if (currentPage !== null && Number.isSafeInteger(currentPage)) {
        const idx = clusters.findIndex((cluster) =>
          cluster.some(
            (entry) =>
              entry.page === currentPage ||
              entry.page === currentPage + 1 ||
              entry.page === currentPage - 1,
          ),
        );
        if (idx !== -1) activeClusterIndex = idx;
      }
    }
    if (activeClusterIndex === -1) {
      activeClusterIndex = clusters.findIndex((cluster) =>
        cluster.some((entry, idx) => {
          const prev = idx > 0 ? cluster[idx - 1] : undefined;
          return prev !== undefined && entry.page - prev.page === 2;
        }),
      );
    }
    if (activeClusterIndex === -1) activeClusterIndex = 0;
    for (const entry of clusters[activeClusterIndex] ?? []) {
      if (entry.href !== page.url) next.add(entry.href);
    }
  }
}

/** The pages that continue this list. */
export function nextPages(page: InventoryPage) {
  const sequentialNext = new Set<string>();
  const numberedNext: NumberedLink[] = [];
  for (const node of page.nodes) {
    if (node.tagName !== "a" || unavailable(node)) continue;
    const label = page.tree.cleanText(node).toLowerCase();
    let parent = node.parentNode;
    let inNavigation = false;
    while (parent && element(parent)) {
      if (parent.tagName === "nav" || attr(parent, "role") === "navigation") {
        inNavigation = true;
        break;
      }
      parent = parent.parentNode;
    }
    const isSequential =
      attr(node, "rel").split(/\s/u).includes("next") ||
      moreLabel(page.tree, node);
    const isNumbered = inNavigation && /^\d+$/u.test(label);
    if (!isSequential && !isNumbered) continue;
    const href = link(node, page.url);
    if (
      !href ||
      page.pageOrigin === null ||
      URL.parse(href)?.origin !== page.pageOrigin
    )
      continue;
    if (isSequential) {
      // Discard self-links (e.g. a disabled/current "Next" placeholder) so they
      // cannot mask valid numbered forward links.
      if (href !== page.url) sequentialNext.add(href);
    } else if (isNumbered) {
      const pageNum = Number(label);
      if (Number.isSafeInteger(pageNum) && pageNum > 0) {
        numberedNext.push({
          page: pageNum,
          href,
          isCurrent:
            href === page.url ||
            attr(node, "aria-current").toLowerCase() === "page",
        });
      }
    }
  }
  const next = new Set<string>();
  chooseNextPages(page, { sequentialNext, next, numberedNext });
  return next;
}

/** Where a page without cards points to: its frames and links. */
export function embeddedDestinations(page: InventoryPage) {
  const embeddedUrls: string[] = [];
  if (!page.cards.size) {
    const seenEmbedded = new Set<string>();
    for (const node of page.nodes) {
      if (page.tree.isExcluded(node)) continue;
      const candidate =
        node.tagName === "iframe"
          ? urlAttr(node, "src", page.url)
          : node.tagName === "a"
            ? link(node, page.url)
            : null;
      if (
        !candidate ||
        candidate === page.url ||
        samePageAnchor(candidate, page.url) ||
        seenEmbedded.has(candidate)
      ) {
        continue;
      }
      seenEmbedded.add(candidate);
      embeddedUrls.push(candidate);
    }
  }
  return embeddedUrls;
}

/** On a page without cards, a counted list under an "Openings by" heading is a list of indexes. */
export function addOpeningDirectories(page: InventoryPage, portals: string[]) {
  if (!page.cards.size) {
    for (const heading of page.nodes.filter(
      (node) =>
        /^h[1-6]$/u.test(node.tagName) &&
        !page.tree.isExcluded(node) &&
        /^(?:openings|jobs|positions|vacancies|opportunities)(?: by| in| across)\b/iu.test(
          page.tree.cleanText(node),
        ),
    )) {
      const parent = heading.parentNode;
      if (!parent || !("childNodes" in parent)) continue;
      const siblings = parent.childNodes;
      for (const sibling of siblings.slice(siblings.indexOf(heading) + 1)) {
        if (!element(sibling)) continue;
        if (!["ul", "ol"].includes(sibling.tagName)) break;
        const anchors = page.tree
          .descendantsOf(sibling)
          .filter(
            (node) => node.tagName === "a" && !page.tree.isExcluded(node),
          );
        // Counts distinguish opening directories from ordinary editorial lists.
        if (
          anchors.length < 2 ||
          !anchors.every((node) =>
            /\d+\)?\s*$/u.test(page.tree.cleanText(node)),
          )
        )
          break;
        for (const anchor of anchors) {
          const href = link(anchor, page.url);
          if (
            href &&
            href !== page.url &&
            !samePageAnchor(href, page.url) &&
            page.pageOrigin !== null &&
            URL.parse(href)?.origin === page.pageOrigin
          )
            portals.push(href);
        }
        break;
      }
    }
  }
}

/** Links to this site's own job lists. */
export function portalLinks(page: InventoryPage) {
  const portals = page.nodes
    .filter(
      (node) =>
        node.tagName === "a" &&
        PORTAL_LINK_LABEL.test(normalizePortalLabel(page.tree.cleanText(node))),
    )
    .flatMap((node) => {
      const href = link(node, page.url);
      return href && href !== page.url && !samePageAnchor(href, page.url)
        ? [href]
        : [];
    });
  addOpeningDirectories(page, portals);
  return portals;
}
