import { clean, link } from "./elements";
import type { InventoryPage } from "./inventory-page";
import { type CandidateEntry } from "./inventory-page";

/** The first card that starts after this place on the page. The list is in page order. */
function firstCandidateAfter(
  sorted: readonly CandidateEntry[],
  startExclusive: number,
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const midCandidate = sorted[mid];
    if (midCandidate && midCandidate.enter <= startExclusive) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function candidatesInRange(
  sorted: readonly CandidateEntry[],
  startExclusive: number,
  endInclusive: number,
): CandidateEntry[] {
  const matches: CandidateEntry[] = [];
  for (
    let i = firstCandidateAfter(sorted, startExclusive);
    i < sorted.length;
    i++
  ) {
    const candidate = sorted[i];
    if (!candidate || candidate.enter > endInclusive) break;
    matches.push(candidate);
  }
  return matches;
}

function hasCandidateInRange(
  sorted: readonly CandidateEntry[],
  startExclusive: number,
  endInclusive: number,
): boolean {
  const first = sorted[firstCandidateAfter(sorted, startExclusive)];
  return first !== undefined && first.enter <= endInclusive;
}

/** Cards that hold other cards are sections to read from, not vacancies. */
export function dropDirectorySections(page: InventoryPage) {
  for (let i = 0; i < page.candidates.length; i++) {
    const outer = page.candidates[i];
    if (!outer) continue;
    const wrapped: CandidateEntry[] = [];
    for (let j = i + 1; j < page.candidates.length; j++) {
      const inner = page.candidates[j];
      if (!inner || inner.enter > outer.exit) break;
      if (inner.href !== outer.href) wrapped.push(inner);
    }
    if (!wrapped.length) continue;
    page.cards.delete(outer.href);
    page.cardTextNode.delete(outer.href);
    // A link laid over a block of other cards names neither a vacancy nor
    // an index of them; what it is stays for the browser to read.
    if (outer.overlaid) {
      page.overlaid.giveUp(outer.href);
      continue;
    }
    if (
      outer.href !== page.url &&
      page.pageOrigin !== null &&
      URL.parse(outer.href)?.origin === page.pageOrigin
    ) {
      if (!page.directoryMap.has(outer.href)) {
        page.directoryMap.set(outer.href, outer.title);
      }
      for (const inner of wrapped) {
        page.wrappedCandidateNodes.add(inner.node);
        const owners = page.cardDirectories.get(inner.href) ?? [];
        if (!owners.includes(outer.href)) owners.push(outer.href);
        page.cardDirectories.set(inner.href, owners);
      }
    }
  }
}

/** Gives each card that stays its visible text. */
export function addCardText(page: InventoryPage) {
  // Materialize visible card text once for surviving cards (skipping pruned
  // directory containers and overwritten duplicate cards).
  for (const [href, node] of page.cardTextNode) {
    const card = page.cards.get(href);
    if (!card) continue;
    // Visible and published cards can carry complementary facts. Keep
    // the original record once, even for nested card markup.
    card.text = [
      clean(page.tree.pageTextWithoutNoise(node)),
      ...(page.inventoryEvidence.get(href) ?? []),
    ].join("\n\n");
  }
}

/** The "view all jobs" link of a section leads to the rest of its cards. */
export function findSectionDirectories(
  page: InventoryPage,
  activeCandidates: readonly CandidateEntry[],
) {
  const viewAllDirectoryLabel =
    /^(?:view|see|browse|show)\s+all\s+.{0,80}\b(?:jobs|roles|positions|vacancies|openings)\b/iu;
  if (activeCandidates.length > 0) {
    for (let secEnter = 0; secEnter < page.nodes.length; secEnter++) {
      if (page.tree.excludedFlag[secEnter] === 1) continue;
      const node = page.nodes[secEnter];
      if (!node || node.tagName !== "section") continue;
      const secExit = page.tree.exit.get(node)!;
      const wrapped = candidatesInRange(activeCandidates, secEnter, secExit);
      if (!wrapped.length) continue;
      let hasNestedCardSection = false;
      for (let i = secEnter + 1; i <= secExit; i++) {
        const child = page.nodes[i];
        if (!child || child.tagName !== "section") continue;
        const childExit = page.tree.exit.get(child)!;
        if (hasCandidateInRange(wrapped, i, childExit)) {
          hasNestedCardSection = true;
          break;
        }
      }
      if (hasNestedCardSection) continue;
      for (let i = secEnter + 1; i <= secExit; i++) {
        if (page.tree.excludedFlag[i] === 1) continue;
        const child = page.nodes[i];
        if (!child || child.tagName !== "a") continue;
        const label = page.tree.cleanText(child);
        if (!viewAllDirectoryLabel.test(label)) continue;
        const href = link(child, page.url);
        if (
          !href ||
          href === page.url ||
          page.cards.has(href) ||
          page.pageOrigin === null ||
          URL.parse(href)?.origin !== page.pageOrigin
        )
          continue;
        if (!page.directoryMap.has(href)) page.directoryMap.set(href, label);
        for (const inner of wrapped) {
          page.wrappedCandidateNodes.add(inner.node);
          const owners = page.cardDirectories.get(inner.href) ?? [];
          if (!owners.includes(href)) owners.push(href);
          page.cardDirectories.set(inner.href, owners);
        }
      }
    }
  }
}

/** Cards that also stand on their own belong to no directory. */
export function freeStandaloneCards(page: InventoryPage) {
  // If a card also appears independently outside every directory section, keep
  // it unowned so skipping a directory never erases standalone listings.
  for (const candidate of page.candidates) {
    if (
      page.cards.has(candidate.href) &&
      !page.wrappedCandidateNodes.has(candidate.node)
    ) {
      page.cardDirectories.delete(candidate.href);
    }
  }
}
