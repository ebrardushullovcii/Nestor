import type { DefaultTreeAdapterTypes as Tree } from "parse5";

type Element = Tree.Element;

const attr = (node: Element, key: string): string =>
  node.attrs.find((a) => a.name === key)?.value ?? "";

/**
 * A link with nothing inside it has no label of its own. It is laid over the
 * card around it so the whole card can be clicked: the card is what it links,
 * and a name on the link (`aria-label` or `title`) names that card.
 */
export function overlayLink(node: Element): boolean {
  return (
    node.tagName === "a" &&
    attr(node, "href").trim() !== "" &&
    node.childNodes.every(
      (child) =>
        !("tagName" in child) &&
        !(child.nodeName === "#text" && child.value.trim() !== ""),
    )
  );
}

/**
 * The card an empty link is laid over: the element holding it. Never the
 * page itself, a row of such links side by side, or an element with no text.
 */
export function overlaidCard(
  link: Element,
  text: (node: Element) => string,
): Element | null {
  const card = link.parentNode;
  if (
    !card ||
    !("tagName" in card) ||
    ["html", "body", "main"].includes(card.tagName) ||
    card.childNodes.some(
      (child) => child !== link && "tagName" in child && overlayLink(child),
    ) ||
    !text(card)
  )
    return null;
  return card;
}

/** The page positions a card that was read covers. */
interface ReadCard {
  enter: number;
  exit: number;
}

/** A card a link is laid over, met outside every card that was read. */
interface Overlaid {
  address: string;
  /** The markup it repeats: link class, card tag and class, the tags above. */
  shape: string;
  /** The element that holds it, beside the other cards of its list. */
  list: Tree.ParentNode | null;
  /** Read as a vacancy. */
  read: boolean;
}

/** For each key, the distinct values among the cards under it. */
const collect = <Key, Value>(
  cards: Iterable<Overlaid>,
  key: (card: Overlaid) => Key,
  value: (card: Overlaid) => Value,
): Map<Key, Set<Value>> => {
  const found = new Map<Key, Set<Value>>();
  for (const card of cards)
    found.set(
      key(card),
      (found.get(key(card)) ?? new Set<Value>()).add(value(card)),
    );
  return found;
};

/**
 * Follows the cards that a link is laid over through one read of a page.
 *
 * A list is one element holding cards of one markup, with an address per
 * card. So where one card was read as a vacancy, the cards of its markup
 * that sit beside it in the same element are the same list. Cards that look
 * the same anywhere else on the page are another list (news under the
 * vacancies, the next department), and nothing is taken from the vacancies
 * about them.
 *
 * Cards that could not be read are counted as unread instead of passed over
 * once they repeat: their markup has more than one address on the page, or
 * their list holds more than one of them, whatever each one's own class. A
 * button repeated on every card (save, share) has one address or none, and
 * one empty link inside a card that was read is a part of that card; neither
 * is a list.
 */
export function overlaidCards() {
  const met = new Map<number, Overlaid>();
  const insideCards = new Map<ReadCard, Map<string, Set<string>>>();
  const givenUp = new Set<string>();
  return {
    /**
     * Records the link at page position `visit`, laid over `card`. False when
     * a card that was already read accounts for it: as that card's own
     * address (`isCardAddress`), or as a part of the card `around` it.
     */
    meet(
      link: Element,
      card: Element,
      visit: number,
      address: string,
      isCardAddress: boolean,
      around: ReadCard | undefined,
    ): boolean {
      const path = [attr(link, "class"), card.tagName, attr(card, "class")];
      for (let up = card.parentNode; up && "tagName" in up; up = up.parentNode)
        path.push(up.tagName);
      const shape = JSON.stringify(path);
      if (around) {
        const inside =
          insideCards.get(around) ?? new Map<string, Set<string>>();
        insideCards.set(around, inside);
        inside.set(
          shape,
          (inside.get(shape) ?? new Set<string>()).add(address),
        );
        return false;
      }
      const overlaid = met.get(visit) ?? {
        address,
        shape,
        list: card.parentNode,
        read: false,
      };
      met.set(visit, overlaid);
      if (isCardAddress) overlaid.read = true;
      return !overlaid.read;
    },
    /** The card under the link at `visit` was read as a vacancy. */
    read(visit: number): void {
      const overlaid = met.get(visit);
      if (overlaid) overlaid.read = true;
    },
    /** Unread links in a list where a card of their markup was read as a vacancy. */
    sameListAsRead(): number[] {
      const vacancies = collect(
        [...met.values()].filter((card) => card.read),
        (card) => card.list,
        (card) => card.shape,
      );
      return [...met].flatMap(([visit, card]) =>
        !card.read && vacancies.get(card.list)?.has(card.shape) ? [visit] : [],
      );
    },
    /** A card read through its link turned out to hold other cards. */
    giveUp(address: string): void {
      givenUp.add(address);
    },
    /**
     * How many addresses belong to repeated cards that no card accounts for.
     * `partOfCard` tells whether the link at a page position sits inside a
     * card that was read: a button on it, not a card.
     */
    unread(
      isRead: (address: string) => boolean,
      partOfCard: (visit: number) => boolean,
    ): number {
      const addresses = new Set(givenUp);
      const addressOf = (card: Overlaid) => card.address;
      const left = [...met].flatMap(([visit, card]) =>
        card.read || partOfCard(visit) ? [] : [card],
      );
      const ofShape = collect(met.values(), (card) => card.shape, addressOf);
      const leftInList = collect(left, (card) => card.list, addressOf);
      for (const card of left)
        if (
          (ofShape.get(card.shape)?.size ?? 0) > 1 ||
          (leftInList.get(card.list)?.size ?? 0) > 1
        )
          addresses.add(card.address);
      for (const inside of insideCards.values())
        for (const listed of inside.values())
          if (listed.size > 1)
            for (const address of listed) addresses.add(address);
      return [...addresses].filter((address) => !isRead(address)).length;
    },
  };
}

export type OverlaidCards = ReturnType<typeof overlaidCards>;
