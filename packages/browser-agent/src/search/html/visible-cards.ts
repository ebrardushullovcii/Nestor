import { extractHeadinglessVacancyCard } from "./headingless-card";
import { overlaidCard, overlayLink } from "./overlaid-cards";
import { type Element, attr, link, samePageAnchor } from "./elements";
import type { InventoryPage, PossibleCard } from "./inventory-page";
import {
  type CandidateEntry,
  hasEnclosingSameHrefCandidate,
} from "./inventory-page";
import { normalizePortalLabel, PORTAL_LINK_LABEL } from "./page-links";
import { classifyVacancyHref, sameCanonicalPortalUrl } from "./vacancy-links";
import { cardEmployerAndPlace, cardPostingDate } from "./card-facts";
import { fingerprint } from "../shared/job-identity";

/** What makes a card a vacancy: its link and its title. */
interface CardIdentity {
  anchor: Element;
  href: string;
  title: string;
  locationHint?: string | undefined;
}

function possibleCardAt(
  page: InventoryPage,
  visit: number,
): PossibleCard | null {
  if (page.tree.excludedFlag[visit] === 1) return null;
  const visited = page.nodes[visit];
  if (
    !visited ||
    !(
      visited.tagName === "article" ||
      visited.tagName === "li" ||
      visited.tagName === "tr" ||
      visited.tagName === "a" ||
      attr(visited, "role") === "listitem"
    )
  )
    return null;
  let node = visited;
  let overlay: Element | undefined;
  if (overlayLink(visited)) {
    // The card is whatever the link is laid over: the element holding it.
    const address = link(visited, page.url);
    const card = overlaidCard(visited, page.tree.cleanText);
    if (!address || sameCanonicalPortalUrl(address, page.url) || !card)
      return null;
    // An enclosing card may already have this link as its address, or
    // have been read under another one with this link as a part of it.
    const isCardAddress = hasEnclosingSameHrefCandidate(page, visit, address);
    const around = isCardAddress
      ? undefined
      : page.candidates.find(
          (prior) => prior.enter < visit && visit <= prior.exit,
        );
    if (
      !page.overlaid.meet(visited, card, visit, address, isCardAddress, around)
    )
      return null;
    overlay = visited;
    node = card;
  }
  const nodeEnter = overlay ? page.tree.enter.get(node)! : visit;
  const nodeExit = page.tree.exit.get(node)!;
  // Skip layout/wrapper table rows that contain nested table rows.
  if (node.tagName === "tr") {
    let hasNestedTr = false;
    for (let i = nodeEnter + 1; i <= nodeExit; i++) {
      if (page.nodes[i]?.tagName === "tr") {
        hasNestedTr = true;
        break;
      }
    }
    if (hasNestedTr) return null;
  }
  const children = page.nodes.slice(nodeEnter + 1, nodeExit + 1);
  const heading = children.find((child) => /^h[1-6]$/u.test(child.tagName));
  return {
    node,
    overlay,
    enter: nodeEnter,
    exit: nodeExit,
    children,
    heading,
    headingEnter: heading ? page.tree.enter.get(heading)! : -1,
  };
}

/** The link a card with a heading leads to. */
function headedCardAnchor(
  page: InventoryPage,
  card: PossibleCard,
  heading: Element,
): Element | undefined {
  const { node, overlay, children, headingEnter } = card;
  let anchor: Element | undefined;
  if (overlay) {
    anchor = overlay;
  } else if (node.tagName === "a") {
    anchor = node;
  } else {
    const headingExit = page.tree.exit.get(heading)!;
    for (let i = headingEnter + 1; i <= headingExit; i++) {
      const candidateAnchor = page.nodes[i];
      if (candidateAnchor?.tagName === "a") {
        anchor = candidateAnchor;
        break;
      }
    }
  }
  if (!anchor && node.tagName === "tr") {
    // Common table-row card shape: <tr><td><a href="/jobs/123"><h2>Role</h2></a></td>...</tr>
    // Walk up from heading within the same <tr> to see if an enclosing <a> wraps the heading.
    let parent = heading.parentNode;
    while (parent && parent !== node) {
      if (
        "tagName" in parent &&
        typeof parent.tagName === "string" &&
        parent.tagName === "a"
      ) {
        anchor = parent;
        break;
      }
      parent = "parentNode" in parent ? parent.parentNode : null;
    }
  }
  if (
    !anchor &&
    node.tagName !== "a" &&
    !(
      node.tagName === "article" &&
      children.some((child) => child.tagName === "section")
    )
  ) {
    // Common direct-employer card shape: <li><h3>Role</h3><span>Location</span><a href="/jobs/123">Apply</a></li>
    // Require a real vacancy URL (never a generic index/portal link like `/careers/jobs`).
    const vacancyAnchors = children.flatMap((child) => {
      if (child.tagName !== "a" || page.tree.isExcluded(child)) return [];
      const candidateHref = link(child, page.url);
      if (
        !candidateHref ||
        candidateHref === page.url ||
        samePageAnchor(candidateHref, page.url)
      ) {
        return [];
      }
      if (
        PORTAL_LINK_LABEL.test(normalizePortalLabel(page.tree.cleanText(child)))
      ) {
        return [];
      }
      if (!classifyVacancyHref(candidateHref, page.url)) {
        return [];
      }
      return [{ child, href: candidateHref }];
    });
    const uniqueHrefs = new Set(vacancyAnchors.map((entry) => entry.href));
    if (uniqueHrefs.size === 1) {
      anchor = vacancyAnchors[0]?.child;
    }
  }
  return anchor;
}

function readHeadedCard(
  page: InventoryPage,
  card: PossibleCard,
  heading: Element,
  sameListAsVacancy: boolean,
): CardIdentity | null {
  const { node, children, enter: nodeEnter } = card;
  const anchor = headedCardAnchor(page, card, heading);
  if (!anchor) return null;
  const href = link(anchor, page.url);
  // Avoid treating an enclosing <a> as a separate card when a richer
  // <tr>/<li>/<article> already captured the exact same posting URL.
  if (
    node.tagName === "a" &&
    href &&
    hasEnclosingSameHrefCandidate(page, nodeEnter, href)
  ) {
    return null;
  }
  const title = page.tree.cleanText(heading);
  const body = page.tree.cleanText(node);
  const hrefClass = href ? classifyVacancyHref(href, page.url) : null;
  if (
    !href ||
    !title ||
    (body === title && hrefClass !== "strong_id" && !sameListAsVacancy)
  )
    return null;
  // Editorial/product cards use the same article/heading markup. Require
  // observed vacancy semantics, never just a heading inside navigation.
  if (
    !sameListAsVacancy &&
    !/(?:job|position|vacanc|opening|posting)/iu.test(
      [href, attr(node, "class"), attr(node, "data-testid")].join(" "),
    ) &&
    !hrefClass &&
    !children.some((child) =>
      /(?:company|employer|location|job-location)/iu.test(attr(child, "class")),
    ) &&
    !/\b(?:remote|hybrid|on.?site|full.time|part.time|contract)\b/iu.test(body)
  )
    return null;
  return { anchor, href, title };
}

function readHeadinglessCard(
  page: InventoryPage,
  card: PossibleCard,
  sameListAsVacancy: boolean,
): CardIdentity | null {
  const { node, overlay, children, enter: nodeEnter } = card;
  if (node.tagName === "a") {
    const quickHref = link(node, page.url);
    if (
      quickHref &&
      hasEnclosingSameHrefCandidate(page, nodeEnter, quickHref)
    ) {
      return null;
    }
  }
  const extracted = extractHeadinglessVacancyCard(
    node,
    children,
    page.url,
    {
      attr,
      descendants: page.tree.descendantsOf,
      excluded: page.tree.isExcluded,
      link,
      text: page.tree.cleanText,
    },
    { ...(overlay ? { overlay } : {}), sameListAsVacancy },
  );
  if (!extracted) return null;
  // Avoid overwriting a richer enclosing <li>/<article> card with its inner <a>.
  if (
    node.tagName === "a" &&
    hasEnclosingSameHrefCandidate(page, nodeEnter, extracted.href)
  ) {
    return null;
  }
  return extracted;
}

// `sameListAsVacancy` reads a card that a link is laid over on the strength
// of its shape alone, once another card of that shape was read as a vacancy.
export function readCandidate(
  page: InventoryPage,
  visit: number,
  sameListAsVacancy = false,
): void {
  const card = possibleCardAt(page, visit);
  if (!card) return;
  const { node, overlay, heading } = card;
  const identity = heading
    ? readHeadedCard(page, card, heading, sameListAsVacancy)
    : readHeadinglessCard(page, card, sameListAsVacancy);
  if (!identity) return;
  const { anchor, href, title } = identity;
  const { companyHint, locationHint = identity.locationHint } =
    cardEmployerAndPlace(page, card);
  const record = page.publishedCards.get(href);
  const { postedAt, postedAtText } = cardPostingDate(
    page,
    card.children,
    record,
    page.cards.get(href),
  );
  page.cards.set(href, {
    ...record,
    url: href,
    title,
    // Populated below once directory wrappers are pruned so large directory
    // containers never materialize full-page text just to be discarded.
    text: "",
    sourceId: page.source.id,
    sourceLabel: page.source.label,
    ...(companyHint && companyHint.length < 180 ? { companyHint } : {}),
    ...(locationHint ? { locationHint } : {}),
    ...(attr(anchor, "data-job-id")
      ? { sourceJobId: attr(anchor, "data-job-id") }
      : {}),
    ...(postedAt ? { postedAt } : {}),
    postedAtObservedAt: page.postedAtObservedAt,
    ...(postedAtText ? { postedAtText } : {}),
    // Profession screening reads the title, so an age or sponsored badge is not a new decision.
    cardFingerprint: fingerprint(title.trim().toLowerCase()),
  });
  page.cardTextNode.set(href, node);
  const entry: CandidateEntry = {
    node,
    href,
    title,
    enter: card.enter,
    exit: card.exit,
    ...(overlay ? { overlaid: true as const } : {}),
  };
  page.candidates.push(entry);
  const byHref = page.candidatesByHref.get(href);
  if (byHref) byHref.push(entry);
  else page.candidatesByHref.set(href, [entry]);
  if (overlay) page.overlaid.read(visit);
}

/** Every vacancy card the page shows, in page order. */
export function readVisibleCards(page: InventoryPage) {
  for (let visit = 0; visit < page.nodes.length; visit++)
    readCandidate(page, visit);
  // A list repeats one card shape. Where one card of a shape was read as a
  // vacancy, the cards beside it belong to the same list, whatever their own
  // address or wording happens to show.
  const firstVisitCards = page.cards.size;
  for (const visit of page.overlaid.sameListAsRead())
    readCandidate(page, visit, true);
  // A card found through its link sits before that link in document order.
  page.candidates.sort((a, b) => a.enter - b.enter);
  // Cards read on that second visit go back to their place on the page.
  if (page.cards.size > firstVisitCards) {
    const place = (href: string) => {
      const node = page.cardTextNode.get(href);
      return node ? (page.tree.enter.get(node) ?? -1) : -1;
    };
    const inPageOrder = [...page.cards].sort(([a], [b]) => place(a) - place(b));
    page.cards.clear();
    for (const [href, card] of inPageOrder) page.cards.set(href, card);
  }
}
