import type { ListingCard, SourceInventory } from "@nestor/contracts";
import type { Page } from "playwright";
import { postingUrlKey } from "../shared/known-postings";
import {
  createPaginationWindowTracker,
  type PaginationProgressFact,
} from "../paging/page-tracker";
import { UNDATED_PAGINATION_CHECK_CADENCE } from "../paging/undated-pages";
import { readInventoryHtml } from "../html/read-inventory";
import type {
  ApplyFormObservation,
  ApplyPageHands,
} from "../../page/page-types";

const LISTING_UPDATE_IDLE_MS = 10_000;

/** The same observed pagination labels used by the HTTP inventory reader. */
export const moreListingsLabel = (label: string): boolean =>
  /^(?:(?:load|show|view|see)\s+(?:\d+\s+)?more(?:\s+(?:jobs|roles|positions|vacancies|opportunities|results))?|more\s+(?:jobs|roles|positions|vacancies|opportunities|results)|next(?:\s+(?:page|results|jobs|positions|vacancies))?)(?:\s*[→›»]+)?$/iu.test(
    label.replace(/\s+/gu, " ").trim(),
  );

type ReadRenderedDocument = () => Promise<{ url: string; html: string }>;

/** Press the page's own "more" control and wait for its batch. Says why when no new cards came. */
async function openMoreListings(
  input: {
    hands: ApplyPageHands;
    source: { id: string; label: string };
    signal?: AbortSignal;
  },
  readDocument: ReadRenderedDocument,
  inventory: ReturnType<typeof readInventoryHtml>,
  observation: ApplyFormObservation,
  cardCount: number,
): Promise<string | null> {
  const action = observation.actions.find(
    (action) =>
      action.visible && !action.disabled && moreListingsLabel(action.label),
  );
  if (!action)
    return observation.actions.some(
      (action) =>
        action.visible && action.disabled && moreListingsLabel(action.label),
    )
      ? `${cardCount} listings; More is disabled and no loading indicator is present.`
      : "The remaining results control could not be resolved.";
  input.signal?.throwIfAborted();
  const outcome = await input.hands.clickElement(action.ref);
  if (!outcome.ok)
    return "The remaining results control did not open its batch.";
  const before = JSON.stringify(
    inventory.cards.map(({ url, text }) => [url, text]),
  );
  const idleSince = performance.now();
  let changed = false;
  while (true) {
    input.signal?.throwIfAborted();
    const nextDocument = await readDocument();
    const next = readInventoryHtml(
      nextDocument.html,
      nextDocument.url,
      input.source,
    );
    const view = await input.hands.observe();
    const moreStillPresent = view.actions.some(
      (action) => action.visible && moreListingsLabel(action.label),
    );
    if (
      (!view.loading && !next.needsInteraction && !moreStillPresent) ||
      JSON.stringify(next.cards.map(({ url, text }) => [url, text])) !== before
    ) {
      changed = true;
      break;
    }
    if (!view.loading) {
      if (
        view.actions.some(
          (action) =>
            action.visible &&
            action.disabled &&
            moreListingsLabel(action.label),
        )
      )
        return `${cardCount} listings; More is disabled and no loading indicator is present.`;
      break;
    }
    if (performance.now() - idleSince >= LISTING_UPDATE_IDLE_MS) break;
    await input.hands.wait(500);
  }
  return changed
    ? null
    : "The site showed no new cards after the remaining-results control was clicked.";
}

/** Collect semantic cards as each rendered batch arrives, before model work.
 * Ambiguous pages still go to the browser agent; no board routes are guessed.
 */
export async function collectRenderedInventory(input: {
  page?: Pick<Page, "content" | "url">;
  readDocument?: ReadRenderedDocument;
  hands: ApplyPageHands;
  source: { id: string; label: string };
  signal?: AbortSignal;
  postedWithinCutoffMs?: number | null;
  postedWithinDays?: number | null;
  depth?: "quick" | "thorough";
  listsOnlyActiveOpenings?: boolean;
  lookupKnownUrls?: (urls: readonly string[]) => Promise<readonly string[]>;
  selectDirectories?: (
    directories: readonly { url: string; label: string }[],
  ) => Promise<readonly string[] | null>;
  decideUndatedPagination?: (input: {
    progress: PaginationProgressFact;
    latestPageCards: readonly { title: string; location?: string }[];
    currentUrl: string;
    nextUrls: readonly string[];
  }) => Promise<{ continue: boolean; reason: string } | null>;
  allowUrl(url: string): boolean;
  onPage(
    cards: ListingCard[],
    progress: {
      visitedUrls: string[];
      pendingUrls: string[];
      finished: boolean;
    },
  ): Promise<void>;
}): Promise<SourceInventory | null> {
  const readDocument: ReadRenderedDocument | null =
    input.readDocument ??
    (input.page
      ? async () => ({
          url: input.page!.url(),
          html: await input.page!.content(),
        })
      : null);
  if (!readDocument) return null;
  const cards = new Map<string, ListingCard>();
  const observedCardDates = new Map<string, string>();
  const visited = new Set<string>();
  const pending = new Map<string, string>();
  const trackers = new Map<
    string,
    ReturnType<typeof createPaginationWindowTracker>
  >();
  const trackerFor = (streamKey: string) => {
    let tracker = trackers.get(streamKey);
    if (!tracker) {
      tracker = createPaginationWindowTracker({
        ...(input.postedWithinCutoffMs !== undefined
          ? { postedWithinCutoffMs: input.postedWithinCutoffMs }
          : {}),
        ...(input.postedWithinDays !== undefined
          ? { postedWithinDays: input.postedWithinDays }
          : {}),
        ...(input.depth ? { depth: input.depth } : {}),
        ...(input.listsOnlyActiveOpenings
          ? { listsOnlyActiveOpenings: true }
          : {}),
      });
      trackers.set(streamKey, tracker);
    }
    return tracker;
  };
  const totalOutsideWindow = () => {
    let total = 0;
    for (const tracker of trackers.values())
      total += tracker.outsideWindowCount;
    return total;
  };
  let currentStream: string | null = input.page ? input.page.url() : null;
  let appendedBatch = false;
  let pagesRead = 0;
  let stoppedAtBoundary = false;
  const stopNotes: string[] = [];
  const partial = (reason: string): SourceInventory => {
    const outsideWindowCount = totalOutsideWindow();
    return {
      cards: [...cards.values()],
      lane: "browser",
      pagesRead,
      complete: false,
      ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
      ...(stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
      ...(input.listsOnlyActiveOpenings
        ? { listsOnlyActiveOpenings: true }
        : {}),
      notes: [
        reason +
          " Saved listings are kept; Continue unfinished sites checks remaining results.",
        ...stopNotes,
      ],
    };
  };
  while (true) {
    input.signal?.throwIfAborted();
    const observation = await input.hands.observe();
    const { url, html } = await readDocument();
    currentStream ??= url;
    visited.add(url);
    pending.delete(url);
    const inventory = readInventoryHtml(html, url, input.source);
    if (observation.blocker || observation.loading)
      return cards.size ? partial("The next batch is not readable yet.") : null;
    if (!inventory.cards.length)
      return cards.size || totalOutsideWindow() > 0
        ? partial("The next page has no readable vacancy cards.")
        : null;
    pagesRead++;

    let pageCards = input.listsOnlyActiveOpenings
      ? inventory.cards.map((card) => ({
          ...card,
          listsOnlyActiveOpenings: true,
        }))
      : inventory.cards;
    let selectedDirectories = inventory.directories.filter(
      (next) => !visited.has(next) && input.allowUrl(next),
    );
    let deferMultiDirectoryHub = false;
    if (inventory.directoryEntries.length > 1) {
      if (input.selectDirectories) {
        const chosen = await input.selectDirectories(
          inventory.directoryEntries,
        );
        if (chosen !== null) {
          const allowed = new Set(chosen);
          selectedDirectories = chosen.filter(
            (next) => !visited.has(next) && input.allowUrl(next),
          );
          pageCards = pageCards.filter((card) => {
            const dirs = inventory.cardDirectories.get(card.url);
            return !dirs || dirs.some((dir) => allowed.has(dir));
          });
        }
      } else {
        deferMultiDirectoryHub = true;
        selectedDirectories = [];
      }
    }

    const freshRaw = pageCards.filter((card) => {
      const key = postingUrlKey(card.url);
      if (cards.has(key)) return false;
      const dateSig = card.postedAt ?? card.postedAtText ?? "";
      return observedCardDates.get(key) !== dateSig;
    });
    for (const card of freshRaw)
      observedCardDates.set(
        postingUrlKey(card.url),
        card.postedAt ?? card.postedAtText ?? "",
      );

    let keepFresh = freshRaw;
    let streamStopped = false;
    if (pageCards.length > 0) {
      // On Load more (DOM-appended batch), evaluate only the newly appended slice
      // so earlier DOM rows are not double-counted; on linked/navigated pages,
      // evaluate all observed cards on the page so mixed repeated-dated + fresh-undated
      // pages retain their true date composition.
      const evalCards =
        appendedBatch && freshRaw.length > 0 ? freshRaw : pageCards;
      const freshKeySet = new Set(
        freshRaw.map((card) => postingUrlKey(card.url)),
      );
      let knownSet: Set<string> | undefined;
      if (input.depth === "quick" && input.lookupKnownUrls) {
        knownSet = new Set(
          await input.lookupKnownUrls(evalCards.map((card) => card.url)),
        );
      }
      const evaluation = trackerFor(currentStream).evaluatePage(
        evalCards,
        knownSet,
      );
      keepFresh =
        freshRaw.length > 0
          ? evaluation.keepCards.filter((card) =>
              freshKeySet.has(postingUrlKey(card.url)),
            )
          : [];
      let stopNote = evaluation.stopReason ? evaluation.stopNote : null;
      if (evaluation.stopReason) {
        streamStopped = true;
      } else if (
        evaluation.isUndatedPage &&
        (inventory.next.length > 0 || inventory.needsInteraction) &&
        input.decideUndatedPagination &&
        evaluation.progress.consecutiveUndatedPages >=
          UNDATED_PAGINATION_CHECK_CADENCE &&
        evaluation.progress.consecutiveUndatedPages %
          UNDATED_PAGINATION_CHECK_CADENCE ===
          0
      ) {
        const decision = await input.decideUndatedPagination({
          progress: evaluation.progress,
          latestPageCards: evalCards.slice(0, 30).map((card) => ({
            title: card.title,
            ...(card.locationHint ? { location: card.locationHint } : {}),
          })),
          currentUrl: url,
          nextUrls: inventory.next,
        });
        if (decision && !decision.continue) {
          streamStopped = true;
          stopNote = `Stopped undated pagination after ${evaluation.progress.undatedPagesEvaluated} undated pages (${evaluation.progress.undatedUniqueCards} undated cards scanned): ${decision.reason}`;
        }
      }
      if (streamStopped) {
        stoppedAtBoundary = true;
        if (stopNote) stopNotes.push(stopNote);
        for (const [pendingUrl, streamKey] of [...pending.entries()]) {
          if (streamKey === currentStream) pending.delete(pendingUrl);
        }
      }
    }

    for (const card of keepFresh) cards.set(postingUrlKey(card.url), card);

    if (!streamStopped) {
      for (const next of inventory.next)
        if (!visited.has(next) && !pending.has(next) && input.allowUrl(next))
          pending.set(next, currentStream);
    }
    for (const dir of selectedDirectories)
      if (!visited.has(dir) && !pending.has(dir) && input.allowUrl(dir))
        pending.set(dir, dir);

    // The caller can retain collected facts while deferring the checkpoint
    // until this rendered page no longer has unresolved inventory.
    await input.onPage(keepFresh, {
      visitedUrls: [...visited],
      pendingUrls: [...pending.keys()],
      finished:
        !deferMultiDirectoryHub &&
        !inventory.unlinked &&
        !inventory.unread &&
        (streamStopped || !inventory.needsInteraction),
    });

    if (deferMultiDirectoryHub) {
      return cards.size || totalOutsideWindow() > 0
        ? partial(
            `Multiple category directories were found at ${url}; browser navigation must choose which ones fit the person's goals.`,
          )
        : null;
    }
    if (inventory.unlinked)
      return partial(
        `${inventory.unlinked} published vacancies on ${url} have no address of their own; read them from the page.`,
      );
    if (inventory.unread)
      return partial(
        `${inventory.unread} linked ${inventory.unread === 1 ? "card" : "cards"} on ${url} could not be read from the page markup; read them from the page.`,
      );
    if (inventory.needsInteraction && !streamStopped) {
      const problem = await openMoreListings(
        input,
        readDocument,
        inventory,
        observation,
        cards.size,
      );
      if (problem) return partial(problem);
      appendedBatch = true;
      continue;
    }
    const nextEntry = pending.entries().next().value;
    if (nextEntry) {
      const [nextUrl, nextStream] = nextEntry;
      input.signal?.throwIfAborted();
      const outcome = await input.hands.navigate(nextUrl);
      if (!outcome.ok)
        return partial("The observed next page could not be opened.");
      // The next observation may land at a different canonical address.
      pending.delete(nextUrl);
      visited.add(nextUrl);
      currentStream = nextStream;
      appendedBatch = false;
      continue;
    }
    const outsideWindowCount = totalOutsideWindow();
    return {
      cards: [...cards.values()],
      lane: "browser",
      pagesRead,
      complete: true,
      ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
      ...(stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
      ...(input.listsOnlyActiveOpenings
        ? { listsOnlyActiveOpenings: true }
        : {}),
      notes: [
        `${cards.size} listings collected from ${pagesRead} rendered batches; ${stoppedAtBoundary ? "pagination stopped early" : "every observed forward control is exhausted"}.`,
        ...stopNotes,
      ],
    };
  }
}
