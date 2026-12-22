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

/**
 * Follows the cards that a link is laid over through one read of a page, by
 * the markup shape they repeat: the link's class, the card's tag and class,
 * and the tags above it.
 *
 * A list repeats one shape, with an address per card. So where one card of a
 * shape was read as a vacancy, the cards beside it are the same list, and
 * cards of a repeated shape that could not be read are counted as unread
 * instead of passed over. A button repeated on every card (save, share) has
 * one address or none, and one empty link inside a card that was read is a
 * part of that card; neither is a list.
 */
export function overlaidCards() {
  const shapes = new Map<
    string,
    { read: number; unread: Map<number, string>; addresses: Set<string> }
  >();
  const shapeAt = new Map<number, string>();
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
      const key = JSON.stringify(path);
      if (around) {
        const inside =
          insideCards.get(around) ?? new Map<string, Set<string>>();
        insideCards.set(around, inside);
        inside.set(key, (inside.get(key) ?? new Set<string>()).add(address));
        return false;
      }
      const shape = shapes.get(key) ?? {
        read: 0,
        unread: new Map<number, string>(),
        addresses: new Set<string>(),
      };
      shapes.set(key, shape);
      shape.addresses.add(address);
      if (isCardAddress) {
        shape.read++;
        return false;
      }
      shape.unread.set(visit, address);
      shapeAt.set(visit, key);
      return true;
    },
    /** The card under the link at `visit` was read as a vacancy. */
    read(visit: number): void {
      const shape = shapes.get(shapeAt.get(visit) ?? "");
      if (shape?.unread.delete(visit)) shape.read++;
    },
    /** Unread links whose shape was read as a vacancy elsewhere on the page. */
    sameListAsRead(): number[] {
      return [...shapes.values()].flatMap((shape) =>
        shape.read > 0 ? [...shape.unread.keys()] : [],
      );
    },
    /** A card read through its link turned out to hold other cards. */
    giveUp(address: string): void {
      givenUp.add(address);
    },
    /**
     * How many addresses belong to cards of a repeated shape that no card
     * accounts for. `partOfCard` tells whether the link at a page position
     * sits inside a card that was read: a button on it, not a card.
     */
    unread(
      isRead: (address: string) => boolean,
      partOfCard: (visit: number) => boolean,
    ): number {
      const addresses = new Set(givenUp);
      for (const shape of shapes.values())
        if (shape.addresses.size > 1)
          for (const [visit, address] of shape.unread)
            if (!partOfCard(visit)) addresses.add(address);
      for (const inside of insideCards.values())
        for (const listed of inside.values())
          if (listed.size > 1)
            for (const address of listed) addresses.add(address);
      return [...addresses].filter((address) => !isRead(address)).length;
    },
  };
}
