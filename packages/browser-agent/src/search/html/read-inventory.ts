import type { ListingCard } from "@nestor/contracts";
import {
  element,
  attr,
  clean,
  textOfSkipping,
  isInsideSkippedSubtree,
} from "./elements";
import { type InventoryDocument, inventoryDocument } from "./tree-index";
import { InventoryPage } from "./inventory-page";
import { readEmbeddedJobs, readPublishedJobs } from "./published-jobs";
import { readVisibleCards } from "./visible-cards";
import {
  dropDirectorySections,
  addCardText,
  findSectionDirectories,
  freeStandaloneCards,
} from "./card-directories";
import {
  moreLabel,
  unavailable,
  nextPages,
  embeddedDestinations,
  portalLinks,
} from "./page-links";
import { deduplicatePortalUrls } from "./vacancy-links";
import { fingerprint } from "../shared/job-identity";

/** Standard HTML semantics only; observed links, never synthesized board routes. */
export function readInventoryHtml(
  html: string,
  url: string,
  source: { id: string; label: string },
  referenceMs = Date.now(),
) {
  return readInventoryDocument(
    inventoryDocument(html),
    html,
    url,
    source,
    referenceMs,
  );
}

/** What one page of listings holds. */
export interface PageInventory {
  cards: ListingCard[];
  next: string[];
  portals: string[];
  /** Index pages of this site that hold more vacancy cards, such as categories. */
  directories: string[];
  /** Observed directory labels paired with their URLs for goal-aware selection. */
  directoryEntries: Array<{ url: string; label: string }>;
  /** For each card wrapped inside one or more directory sections, the containing directory URLs. */
  cardDirectories: Map<string, string[]>;
  /** Observed iframe/link destinations on 0-card pages so the caller can recognize embedded public feeds. */
  embeddedUrls: string[];
  needsInteraction: boolean;
  /** Published vacancy records on this index that carry no address of their own. */
  unlinked: number;
  /**
   * Cards of a repeated shape, each made one link by a link laid over it,
   * that could not be read as vacancies here. They may be the page's
   * listings: whatever else was read, the page is not fully read.
   */
  unread: number;
}

/** The one vacancy the page itself is about, when it is about one. */
export function readOwnVacancy(page: InventoryPage) {
  // A vacancy can have its own unlinked heading alongside linked
  // recommendations. Look for the page's vacancy outside those cards.
  if (
    !page.cards.has(page.url) &&
    ![...page.publishedCards.values()].some((card) => card.listingPage)
  ) {
    const root =
      page.nodes.find(
        (node) => node.tagName === "main" || attr(node, "role") === "main",
      ) ?? page.nodes.find((node) => node.tagName === "body");
    const otherCards = new Set(page.candidates.map(({ node }) => node));
    const content = (root ? page.tree.descendantsOf(root) : page.nodes).filter(
      (node) => !isInsideSkippedSubtree(node, otherCards),
    );
    const headings = content.filter(
      (node) => node.tagName === "h1" && page.tree.cleanText(node),
    );
    const hasJobSections = content.some(
      (node) =>
        /^h[2-4]$/u.test(node.tagName) &&
        /(?:about (?:the |this )?(?:role|job|position)|job description|responsibilities|requirements|qualifications|what you|aufgaben|anforderungen|vos missions|profil recherch)/iu.test(
          page.tree.cleanText(node),
        ),
    );
    const hasApplyAction = content.some(
      (node) =>
        (node.tagName === "a" || node.tagName === "button") &&
        /^(?:apply(?: now| for (?:this |the )?(?:job|role|position))?|bewerben|jetzt bewerben|postuler|solicitar|応募する)$/iu.test(
          page.tree.cleanText(node).trim(),
        ),
    );
    const heading = headings.length === 1 ? headings[0] : undefined;
    if (heading && hasJobSections && hasApplyAction) {
      const title = page.tree.cleanText(heading),
        body = root ? clean(textOfSkipping(root, otherCards)) : "";
      const field = (name: RegExp) =>
        content.find(
          (node) =>
            !page.tree.isExcluded(node) &&
            name.test(
              [attr(node, "class"), attr(node, "itemprop")].join(" "),
            ) &&
            page.tree.cleanText(node).length < 180,
        );
      const siblings = heading.parentNode?.childNodes ?? [];
      const preceding = siblings
        .slice(0, siblings.indexOf(heading))
        .filter(element)
        .at(-1);
      // Many vacancies put employer and location together immediately above the title.
      // Read that observed byline, never the site's header or branding.
      const byline =
        preceding?.tagName === "p"
          ? page.tree.cleanText(preceding).split(/\s+[·|]\s+/u)
          : [];
      const employer = field(
        /(?:^|[\s_-])(?:company|employer|hiringOrganization)(?:$|[\s_-])/iu,
      );
      const place = field(/(?:^|[\s_-])(?:location|jobLocation)(?:$|[\s_-])/iu);
      const bylineEmployer = byline[0];
      const hasEmployerByline =
        byline.length >= 2 &&
        bylineEmployer &&
        bylineEmployer.toLowerCase() !== title.toLowerCase() &&
        !/^(?:home|careers|jobs|opportunities|remote|hybrid|on[ -]?site)$/iu.test(
          bylineEmployer,
        );
      const companyHint = employer
        ? page.tree.cleanText(employer)
        : hasEmployerByline
          ? bylineEmployer
          : undefined;
      const locationHint = place
        ? page.tree.cleanText(place)
        : hasEmployerByline
          ? byline[1]
          : undefined;
      if (
        body.length > title.length + 80 &&
        !/^(?:apply|sign in|log in|create (?:an )?account)\b/iu.test(title)
      )
        page.cards.set(page.url, {
          url: page.url,
          title,
          text: body,
          ...(companyHint ? { companyHint } : {}),
          ...(locationHint ? { locationHint } : {}),
          sourceId: page.source.id,
          sourceLabel: page.source.label,
          cardFingerprint: fingerprint(title.trim().toLowerCase()),
          listingPage: { html: page.html, finalUrl: page.url },
        });
    }
  }
}

export function readInventoryDocument(
  document: InventoryDocument,
  html: string,
  url: string,
  source: { id: string; label: string },
  referenceMs: number,
): PageInventory {
  const page = new InventoryPage(document, html, url, source, referenceMs);
  readEmbeddedJobs(page);
  readPublishedJobs(page);
  readVisibleCards(page);
  dropDirectorySections(page);
  addCardText(page);
  const activeCandidates = page.candidates.filter((candidate) =>
    page.cards.has(candidate.href),
  );
  findSectionDirectories(page, activeCandidates);
  freeStandaloneCards(page);
  readOwnVacancy(page);
  const next = nextPages(page);
  const needsInteraction = page.nodes.some(
    (node) =>
      (node.tagName === "button" || attr(node, "role") === "button") &&
      !unavailable(node) &&
      moreLabel(page.tree, node),
  );
  return {
    cards: [...page.cards.values()],
    next: [...next],
    portals: deduplicatePortalUrls(portalLinks(page), [page.url]),
    directories: [...page.directoryMap.keys()],
    directoryEntries: [...page.directoryMap].map(([dirUrl, label]) => ({
      url: dirUrl,
      label,
    })),
    cardDirectories: page.cardDirectories,
    embeddedUrls: embeddedDestinations(page),
    needsInteraction,
    unlinked: page.unlinked,
    unread: page.overlaid.unread(
      (address) => page.cards.has(address),
      (visit) =>
        activeCandidates.some(
          (candidate) => candidate.enter < visit && visit <= candidate.exit,
        ),
    ),
  };
}
