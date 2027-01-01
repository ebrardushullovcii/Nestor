import { createHash } from "node:crypto";
import { withTraceScope } from "@nestor/core/run-trace";
import type { ListingCard, ListingSearchReader } from "@nestor/contracts";
import { blockedByCheck } from "../shared/bot-check";
import {
  screenedPage,
  type ScreenedCard,
  cleanTextForRead,
  isGone,
  listingRendered,
  publicationFor,
} from "../read/listing-page";
import type { TitleScreen } from "./title-screen";
import { readListingHtml } from "../html/read-listing-html";

/**
 * Read full duties for each card in a Stage-1 group that requested verdict 2.
 * Distinct vacancies sharing one compact Stage-1 card are split by their own
 * duty text hash so unrelated vacancies never inherit another vacancy's keep
 * or reject verdict (within this wave or across later waves), while identical
 * duty bodies still deduplicate into a single Stage-2 judgment.
 */
export async function readCardDutyEvidence(
  screen: TitleScreen,
  card: ListingCard,
  stage1Key: string,
): Promise<{ bodyKey: string; dutyEvidence: string } | null> {
  try {
    if (card.listingText) {
      const body = card.listingText;
      return {
        bodyKey: body,
        dutyEvidence: `Full listing duty evidence:\n${body}`,
      };
    }
    const sourceReadPage = screen.input.readPage;
    const readPage = sourceReadPage
      ? (((url, options) =>
          withTraceScope(
            {
              sourceId: card.sourceId,
              sourceUrl: undefined,
              listingUrl: card.url,
            },
            () => sourceReadPage(url, options),
          )) as ListingSearchReader["readPage"])
      : undefined;
    if (!readPage && !card.listingPage)
      throw new Error("The full listing could not be read.");
    const render = () =>
      readPage!(card.url, {
        signal: screen.input.signal,
        rendered: true,
        ready: (html) => listingRendered(html, card),
      });
    let page: Awaited<ReturnType<ListingSearchReader["readPage"]>>;
    let body: ReturnType<typeof readListingHtml>;
    try {
      let rendered = false;
      try {
        page =
          card.listingPage ??
          (await readPage!(card.url, { signal: screen.input.signal }));
      } catch (error) {
        screen.input.signal?.throwIfAborted();
        if (isGone(error)) throw error;
        rendered = true;
        page = await render();
      }
      body = readListingHtml(page.html, card.title, undefined, page.finalUrl);
      // Profession judgments need the actual duties. HTTP cannot
      // finish script rendering or a passive security redirect; use the
      // same isolated browser reader as full listing reads, without
      // clicking consent, authentication or security controls.
      if (
        !rendered &&
        readPage &&
        (blockedByCheck(page.html) || body.renderSuggested)
      ) {
        page = await render();
        body = readListingHtml(page.html, card.title, undefined, page.finalUrl);
      }
    } catch (error) {
      screen.input.signal?.throwIfAborted();
      if (!isGone(error)) throw error;
      screen.gone.add(card.url);
      return null;
    }
    const publication = publicationFor(page, card.title);
    const { structured: published, descriptions } = publication;
    if (!body.text && !published?.description && !descriptions.length)
      throw new Error(
        "The listing needs browser interaction before its duties can be read.",
      );
    const enrichedCard: ScreenedCard = {
      ...card,
      ...(body.text ? { listingText: body.text } : {}),
    };
    if (screen.input.onRelated && body.text && !card.listingPage) {
      enrichedCard[screenedPage] = {
        finalUrl: page.finalUrl,
        pageText: cleanTextForRead(page),
        publication,
      };
    } else {
      enrichedCard.listingPage = page;
    }
    screen.enriched.set(card.url, enrichedCard);
    // The body fallback can include an unmarked site menu. Use this
    // vacancy's published description for duties, keeping every visible
    // page fact separately rather than presenting navigation as duties.
    const visible = published?.description
      ? `Published vacancy duties:\n${published.description}\n\nAdditional visible page evidence:\n${body.text}`
      : `Visible listing page evidence (may include site navigation):\n${body.text}`;
    const formatted = [
      visible,
      ...descriptions.map((text) => "Page description metadata:\n" + text),
    ].join("\n\n");
    return {
      bodyKey: formatted,
      dutyEvidence: `Full listing duty evidence:\n${formatted}`,
    };
  } catch (error) {
    screen.input.signal?.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    // A read failure is evidence, not a profession verdict. Give the
    // model the card and the failure; full reads can use the browser.
    const fallback = `${screen.cardEvidence.get(stage1Key) ?? ""}\nFull listing read did not finish: ${message}`;
    return {
      bodyKey: `read-failure:${card.url}:${message}`,
      dutyEvidence: fallback,
    };
  }
}

export async function readDuties(
  screen: TitleScreen,
  stage1Key: string,
): Promise<{ stage2Keys: string[]; cachedUnrelated: ListingCard[] }> {
  const group = screen.groups.get(stage1Key)!;
  const discoveredStage2Keys: string[] = [];
  const cachedUnrelated: ListingCard[] = [];
  for (const card of group) {
    const result = await readCardDutyEvidence(screen, card, stage1Key);
    if (!result) continue;
    const dutyHash = createHash("sha256")
      .update(result.bodyKey)
      .digest("hex")
      .slice(0, 16);
    const stage2Key = `${stage1Key}\n__duties__:${dutyHash}`;
    screen.cardKey.set(card, stage2Key);
    const bucket = screen.groups.get(stage2Key) ?? [];
    bucket.push(card);
    screen.groups.set(stage2Key, bucket);
    screen.cardEvidence.set(
      stage2Key,
      screen.cardEvidence.get(stage1Key) ?? "",
    );
    screen.evidence.set(stage2Key, result.dutyEvidence);
    if (screen.decisions.get(stage2Key) === true) {
      screen.positive.add(stage2Key);
    } else if (screen.decisions.get(stage2Key) === false) {
      screen.unrelated.add(stage2Key);
      cachedUnrelated.push(card);
    } else {
      discoveredStage2Keys.push(stage2Key);
    }
  }
  return { stage2Keys: discoveredStage2Keys, cachedUnrelated };
}
