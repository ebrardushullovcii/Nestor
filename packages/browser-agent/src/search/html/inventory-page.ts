import type { ListingCard } from "@nestor/contracts";
import { overlaidCards, type OverlaidCards } from "./overlaid-cards";
import type { Element } from "./elements";
import type { TreeIndex, InventoryDocument } from "./tree-index";

export interface CandidateEntry {
  node: Element;
  href: string;
  title: string;
  enter: number;
  exit: number;
  /** Read through a link laid over the card, not through the card's own tag. */
  overlaid?: true;
}

/** One page of listings being read: its elements, and what was found on it so far. */
export class InventoryPage {
  readonly nodes: Element[];
  readonly tree: TreeIndex;
  readonly postedAtObservedAt: string;
  readonly pageOrigin: string | null;
  readonly cards = new Map<string, ListingCard>();
  /** What a card's published records say about it, added to its visible text. */
  readonly inventoryEvidence = new Map<string, Set<string>>();
  readonly publishedCards = new Map<string, ListingCard>();
  /** Published vacancy records that carry no address of their own. */
  unlinked = 0;
  readonly candidates: CandidateEntry[] = [];
  readonly candidatesByHref = new Map<string, CandidateEntry[]>();
  readonly cardTextNode: Map<string, Element> = new Map();
  readonly overlaid: OverlaidCards = overlaidCards();
  // A "card" holding other vacancy cards is a directory section, such as a
  // category heading over its latest postings. Its link is an index to read
  // for postings, never a vacancy.
  readonly directoryMap = new Map<string, string>();
  readonly cardDirectories = new Map<string, string[]>();
  readonly wrappedCandidateNodes: Set<Element> = new Set();

  constructor(
    readonly document: InventoryDocument,
    readonly html: string,
    readonly url: string,
    readonly source: { id: string; label: string },
    readonly referenceMs: number,
  ) {
    this.nodes = document.nodes;
    this.tree = document.tree;
    this.postedAtObservedAt = new Date(referenceMs).toISOString();
    this.pageOrigin = URL.parse(url)?.origin ?? null;
  }
}

export function addEvidence(page: InventoryPage, href: string, line: string) {
  const lines = page.inventoryEvidence.get(href) ?? new Set<string>();
  lines.add(line);
  page.inventoryEvidence.set(href, lines);
}

export function hasEnclosingSameHrefCandidate(
  page: InventoryPage,
  nodeEnter: number,
  href: string,
): boolean {
  const priors = page.candidatesByHref.get(href);
  if (!priors) return false;
  return priors.some(
    (prior) => prior.enter < nodeEnter && nodeEnter <= prior.exit,
  );
}

/** An element that could be one vacancy card, before it is read. */
export interface PossibleCard {
  node: Element;
  /** The link laid over the card, when that is what makes it one. */
  overlay: Element | undefined;
  enter: number;
  exit: number;
  children: Element[];
  heading: Element | undefined;
  headingEnter: number;
}
