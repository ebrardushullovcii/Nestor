import type { ListingCard } from "@nestor/contracts";
import { type Element, attr } from "./elements";
import type { InventoryPage, PossibleCard } from "./inventory-page";
import {
  parseRelativePostingDate,
  publicationDate,
} from "../shared/posting-dates";

const EMPLOYER_CLASS = /(?:^|[-_\s])(?:company|employer)(?:$|[-_\s])/iu;

const PLACE_CLASS = /(?:^|[-_\s])(?:location|job-location)(?:$|[-_\s])/iu;

/** The employer and place a card names beside its title. */
export function cardEmployerAndPlace(page: InventoryPage, card: PossibleCard) {
  const { children, heading, headingEnter } = card;
  const paragraphs = children.filter((child) => child.tagName === "p");
  const isMetaLeaf = (child: Element) => {
    if (
      child === heading ||
      !(
        child.tagName === "p" ||
        child.tagName === "span" ||
        child.tagName === "div" ||
        child.tagName === "td" ||
        /^h[3-6]$/u.test(child.tagName)
      )
    ) {
      return false;
    }
    if (!heading) return true;
    const childEnter = page.tree.enter.get(child)!;
    const childExit = page.tree.exit.get(child)!;
    return !(childEnter < headingEnter && headingEnter <= childExit);
  };
  const companyNode =
    paragraphs.find((child) => EMPLOYER_CLASS.test(attr(child, "class"))) ??
    children.find(
      (child) =>
        isMetaLeaf(child) &&
        (EMPLOYER_CLASS.test(attr(child, "class")) ||
          attr(child, "itemprop") === "hiringOrganization"),
    ) ??
    (heading
      ? paragraphs.find((child) => page.tree.enter.get(child)! < headingEnter)
      : undefined);
  const companyHint = companyNode ? page.tree.cleanText(companyNode) : "";
  const locationNode = heading
    ? (paragraphs.find((child) => PLACE_CLASS.test(attr(child, "class"))) ??
      children.find(
        (child) =>
          isMetaLeaf(child) &&
          child !== companyNode &&
          PLACE_CLASS.test(attr(child, "class")),
      ) ??
      // Without an employer before the title, this could be the employer.
      (companyNode && page.tree.enter.get(companyNode)! < headingEnter
        ? paragraphs.find(
            (child) =>
              page.tree.enter.get(child)! > headingEnter &&
              child !== companyNode &&
              page.tree.cleanText(child) !== companyHint,
          )
        : undefined))
    : undefined;
  return {
    companyHint,
    locationHint: locationNode ? page.tree.cleanText(locationNode) : undefined,
  };
}

/** When a card says it was posted, as a date and in the card's own words. */
export function cardPostingDate(
  page: InventoryPage,
  children: readonly Element[],
  record: ListingCard | undefined,
  existing: ListingCard | undefined,
) {
  let postedAt = record?.postedAt;
  let postedAtText = record?.postedAtText;
  const nonPostingDateMeta =
    /(?:start|end|close|closing|expir|deadline|contract|valid.?through|duration)/iu;
  const times = children.filter((child) => {
    const property = attr(child, "itemprop");
    return (
      child.tagName === "time" &&
      (!property ||
        property === "datePosted" ||
        property === "datePublished") &&
      !nonPostingDateMeta.test(attr(child, "class"))
    );
  });
  // An explicitly attributed publication takes precedence over other clocks.
  const timeNode =
    times.find((child) => attr(child, "itemprop")) ??
    times.find((child) => attr(child, "datetime")) ??
    times[0];
  if (timeNode) {
    postedAt ??= publicationDate(attr(timeNode, "datetime")) ?? undefined;
    postedAtText = page.tree.cleanText(timeNode) || postedAtText;
  }
  if (!postedAtText) {
    for (const child of children) {
      const cls = attr(child, "class");
      if (
        !cls ||
        nonPostingDateMeta.test(cls) ||
        !/(?:(?:^|[-_\s]|__)(?:age|posted|posted-at|date-posted|posted-date|post-date|publish-date|published-date|publish(?:ed)?|time-ago)(?:$|[-_\s])|__(?:date|age|time)(?:$|\s))/iu.test(
          cls,
        )
      ) {
        continue;
      }
      const label = page.tree.cleanText(child);
      if (parseRelativePostingDate(label, page.referenceMs)) {
        postedAtText = label;
        break;
      }
    }
  }
  postedAt ??= publicationDate(postedAtText) ?? existing?.postedAt;
  postedAtText ||= existing?.postedAtText;
  return { postedAt, postedAtText };
}
