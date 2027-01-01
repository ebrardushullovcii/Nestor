import { professionEvidence } from "./listing-screening";
import type {
  ListingCard,
  ListingSearchReader,
  RoleScreenGoals,
  SeenListingCard,
} from "@nestor/contracts";
import {
  type ListingEngineModel,
  canonicalizeStableValue,
} from "../model/ask-model";
import { fingerprint } from "../shared/job-identity";

export function roleGoalsKey(goals: RoleScreenGoals): string {
  const normalized = (values: readonly string[]) =>
    [...new Set(values.map((value) => value.trim().toLowerCase()))].sort();
  return fingerprint([
    10,
    normalized(goals.targetRoles),
    normalized(goals.relatedRoles),
    goals.strategy,
    goals.request?.trim() ?? "",
    goals.workPlaces ? canonicalizeStableValue(goals.workPlaces) : null,
  ]);
}

/** Stable screening cache fingerprint incorporating both card identity and location/profession evidence. */
export const cardScreeningFingerprint = (card: ListingCard): string =>
  fingerprint([card.cardFingerprint, professionEvidence(card)]);

/** What the title screening gets. */
export type ScreenCardsInput = ListingEngineModel & {
  cards: readonly ListingCard[];
  goals: RoleScreenGoals;
  decisions?: Map<string, boolean>;
  lookupSeenCards?: (
    cards: readonly ListingCard[],
    roleGoalsKey: string,
  ) => Promise<readonly SeenListingCard[]>;
  lookupKnownUrls?: (urls: readonly string[]) => Promise<readonly string[]>;
  /** Saved postings whose own card/record evidence needs a fresh read. */
  refreshUrls?: readonly string[];
  /** Reads a listing the model asks to check before its profession decision. */
  readPage?: ListingSearchReader["readPage"];
  /** Publish proven matches while other titles and negative verifications finish. */
  onRelated?: (cards: ListingCard[]) => Promise<void>;
  /** Keep each batch's verdicts, related and unrelated, as they are decided. */
  onSeen?: (cards: SeenListingCard[]) => Promise<void> | void;
};

/** What it decided. */
export interface ScreenCardsResult {
  related: ListingCard[];
  seen: SeenListingCard[];
  skipped: number;
  failed: { url: string; reason: string }[];
  /** Listings the site answered as removed (HTTP 404 or 410). */
  gone: string[];
}

/**
 * Cards with this key are judged once. Keep the whole title: stripping rank also
 * erased the distinction between hands-on analytics and a different management
 * or infrastructure profession.
 */
function titleKey(card: ListingCard): string {
  const title = card.title.toLowerCase().replace(/\s+/gu, " ").trim();
  return `${title}\n${professionEvidence(card)}`;
}

function groupByTitle(keys: ReadonlyMap<ListingCard, string>) {
  const groups = new Map<string, ListingCard[]>();
  for (const [card, key] of keys) {
    const group = groups.get(key) ?? [];
    group.push(card);
    groups.set(key, group);
  }
  return groups;
}

/** What one title screening was started with. */
class TitleScreenStart {
  readonly input: ScreenCardsInput;
  readonly goalsKey: string;
  readonly candidates: ListingCard[];
  readonly known: readonly SeenListingCard[];
  readonly saved: ReadonlySet<string>;

  constructor(
    input: ScreenCardsInput,
    goalsKey: string,
    candidates: ListingCard[],
    known: readonly SeenListingCard[],
    saved: ReadonlySet<string>,
  ) {
    this.input = input;
    this.goalsKey = goalsKey;
    this.candidates = candidates;
    this.known = known;
    this.saved = saved;
  }
}

/** Everything one title screening remembers while the model judges the cards. */
export class TitleScreen extends TitleScreenStart {
  readonly seenKeys = new Map(
    this.known.map((card) => [
      `${card.url}\n${card.cardFingerprint}`,
      card.verdict,
    ]),
  );

  readonly fresh = this.candidates.filter(
    (card) =>
      this.input.refreshUrls?.includes(card.url) ||
      (!this.saved.has(card.url) && verdictOf(this, card) === undefined),
  );

  // Judged related before (a restart came before its read): read it, without
  // asking about it again.
  readonly remembered = this.candidates.filter(
    (card) => verdictOf(this, card) === "related",
  );

  readonly cardKey = new Map(this.fresh.map((card) => [card, titleKey(card)]));

  readonly groups = groupByTitle(this.cardKey);

  readonly allTitles = [...this.groups.keys()];

  readonly decisions = this.input.decisions ?? new Map<string, boolean>();

  readonly evidence = new Map(
    [...this.cardKey].map(([card, key]) => [key, professionEvidence(card)]),
  );

  readonly cardEvidence = new Map(this.evidence);

  readonly unrelated = new Set(
    this.allTitles.filter((key) => this.decisions.get(key) === false),
  );

  readonly failedTitles = new Map<string, string>();

  readonly positive = new Set(
    this.allTitles.filter(
      (key) =>
        this.decisions.get(key) === true ||
        this.groups
          .get(key)!
          .some((card) => this.input.refreshUrls?.includes(card.url)),
    ),
  );

  readonly enriched = new Map<string, ListingCard>();

  /** Listings the site itself answered as removed (HTTP 404 or 410). */
  readonly gone = new Set<string>();

  /** Titles the model asked to check against their full listings. */
  readonly readRequests = new Set<string>();

  readonly published = new Set<ListingCard>();

  readonly kept = new Set<ListingCard>();

  readonly hasWorkPlaces = Boolean(this.input.goals.workPlaces);

  readonly wireGoals = this.input.goals.workPlaces
    ? {
        ...this.input.goals,
        workPlaces: canonicalizeStableValue(this.input.goals.workPlaces),
      }
    : this.input.goals;
}

export function seenCard(
  screen: TitleScreen,
  card: ListingCard,
  verdict: SeenListingCard["verdict"],
): SeenListingCard {
  return {
    url: card.url,
    cardFingerprint: cardScreeningFingerprint(card),
    roleGoalsKey: screen.goalsKey,
    verdict,
  };
}

export function verdictOf(screen: TitleScreen, card: ListingCard) {
  return screen.input.refreshUrls?.includes(card.url) ||
    screen.saved.has(card.url)
    ? undefined
    : screen.seenKeys.get(`${card.url}\n${cardScreeningFingerprint(card)}`);
}

export function keyOf(screen: TitleScreen, card: ListingCard) {
  return screen.cardKey.get(card) ?? titleKey(card);
}

export async function publishRelated(screen: TitleScreen) {
  screen.input.signal?.throwIfAborted();
  // A related verdict is final once given; a restart reads the card
  // without asking about it again. A repair read is not a verdict.
  const decided = screen.fresh.filter(
    (card) =>
      !screen.kept.has(card) &&
      !screen.gone.has(card.url) &&
      screen.decisions.get(keyOf(screen, card)) === true &&
      !screen.failedTitles.has(keyOf(screen, card)) &&
      !screen.input.refreshUrls?.includes(card.url),
  );
  for (const card of decided) screen.kept.add(card);
  if (decided.length)
    await screen.input.onSeen?.(
      decided.map((card) => seenCard(screen, card, "related")),
    );
  if (!screen.input.onRelated) return;
  const ready = [
    ...screen.remembered,
    ...screen.fresh.filter(
      (card) =>
        screen.positive.has(keyOf(screen, card)) &&
        !screen.gone.has(card.url) &&
        !screen.failedTitles.has(keyOf(screen, card)),
    ),
  ].filter((card) => !screen.published.has(card));
  for (const card of ready) screen.published.add(card);
  if (ready.length)
    await screen.input.onRelated(
      ready.map((card) => screen.enriched.get(card.url) ?? card),
    );
}

export function allGone(screen: TitleScreen, key: string) {
  return screen.groups.get(key)!.every((card) => screen.gone.has(card.url));
}

export function weight(screen: TitleScreen, key: string) {
  return screen.evidence.get(key)?.length ?? 0;
}
