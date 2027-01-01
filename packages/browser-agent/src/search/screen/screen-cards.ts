import type { ListingCard, SeenListingCard } from "@nestor/contracts";
import { mapConcurrent, batches } from "../model/ask-model";
import {
  roleGoalsKey,
  cardScreeningFingerprint,
  type ScreenCardsInput,
  type ScreenCardsResult,
  TitleScreen,
  seenCard,
  keyOf,
  publishRelated,
  allGone,
  weight,
} from "./title-screen";
import { judge } from "./judge-titles";
import { readDuties } from "./read-duties";

/** Only profession (plus hard explicit work-eligibility exclusions when workPlaces are given) is screened here. */
export async function screenCards(
  input: ScreenCardsInput,
): Promise<ScreenCardsResult> {
  const key = roleGoalsKey(input.goals);
  const candidates = input.cards.filter((card) => !card.searchRejection);
  const known =
    (await input.lookupSeenCards?.(
      candidates.map((card) => ({
        ...card,
        cardFingerprint: cardScreeningFingerprint(card),
      })),
      key,
    )) ?? [];
  const saved = new Set(
    (await input.lookupKnownUrls?.(candidates.map((card) => card.url))) ?? [],
  );
  return screenTitles(input, key, candidates, known, saved);
}

async function screenTitles(
  input: ScreenCardsInput,
  goalsKey: string,
  candidates: ListingCard[],
  known: readonly SeenListingCard[],
  saved: ReadonlySet<string>,
): Promise<ScreenCardsResult> {
  const screen = new TitleScreen(input, goalsKey, candidates, known, saved);

  // A repair read is not a new profession decision.
  for (const key of screen.positive) screen.unrelated.delete(key);
  await publishRelated(screen);
  const stage2Keys = new Set<string>();
  const cachedStage2Unrelated: ListingCard[] = [];
  // Always run Stage-1 screening from compact structured card metadata only.
  // Never dump thousands of full-text ATS descriptions into Stage-1; if the
  // model finds a title or card genuinely ambiguous it returns verdict 2, and
  // Stage-2 supplies the full duties (from already-cached card.listingText with
  // zero extra HTTP fetch when present, or by reading the listing page).
  const unresolved = screen.allTitles.filter(
    (key) => !screen.positive.has(key) && !screen.decisions.has(key),
  );
  const screenBatchSize = 25;
  const screenBatchConcurrency = 4;
  await mapConcurrent(
    batches(
      unresolved.filter((key) => !allGone(screen, key)),
      screenBatchSize,
      (key) => weight(screen, key),
      360000,
    ),
    screenBatchConcurrency,
    (batch) => judge(screen, batch, "card"),
  );
  const checks = screen.allTitles.filter(
    (key) => screen.readRequests.has(key) && !screen.failedTitles.has(key),
  );
  const dutyResults = await mapConcurrent(checks, 6, (key) =>
    readDuties(screen, key),
  );
  for (const result of dutyResults) {
    for (const key of result.stage2Keys) stage2Keys.add(key);
    cachedStage2Unrelated.push(...result.cachedUnrelated);
  }
  if (cachedStage2Unrelated.length) {
    await screen.input.onSeen?.(
      cachedStage2Unrelated.map((card) => seenCard(screen, card, "unrelated")),
    );
  }
  await publishRelated(screen);
  await mapConcurrent(
    batches(
      [...stage2Keys].filter((key) => !allGone(screen, key)),
      screenBatchSize,
      (key) => weight(screen, key),
      360000,
    ),
    screenBatchConcurrency,
    (batch) => judge(screen, batch, "duties"),
  );
  for (const key of screen.failedTitles.keys()) {
    screen.decisions.delete(key);
    screen.unrelated.delete(key);
  }
  const seen = screen.fresh
    .filter(
      (card) =>
        !screen.gone.has(card.url) && screen.unrelated.has(keyOf(screen, card)),
    )
    .map((card) => seenCard(screen, card, "unrelated"));
  return {
    related: [
      ...screen.remembered,
      ...screen.fresh
        .filter(
          (card) =>
            !screen.gone.has(card.url) &&
            !screen.unrelated.has(keyOf(screen, card)) &&
            !screen.failedTitles.has(keyOf(screen, card)),
        )
        .map((card) => screen.enriched.get(card.url) ?? card),
    ],
    gone: [
      ...screen.fresh
        .filter((card) => screen.gone.has(card.url))
        .map((card) => card.url),
      ...screen.input.cards
        .filter((card) => card.searchRejection?.category === "closed")
        .map((card) => card.url),
    ],
    failed: screen.fresh
      .filter(
        (card) =>
          !screen.gone.has(card.url) &&
          screen.failedTitles.has(keyOf(screen, card)),
      )
      .map((card) => ({
        url: card.url,
        reason: screen.failedTitles.get(keyOf(screen, card))!,
      })),
    seen,
    skipped:
      screen.input.cards.length -
      screen.fresh.length -
      screen.remembered.length,
  };
}
