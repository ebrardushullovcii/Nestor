import type { ListingCard, SourceInventory } from "@nestor/contracts";
import type { Page } from "playwright";
import type { ApplyPageHands } from "../apply/types";
import { postingUrlKey } from "./known-listings";
import { readInventoryHtml } from "./listing-html";
import { createPaginationWindowTracker } from "./pagination-exhaustion";

const LISTING_UPDATE_IDLE_MS = 10_000;

/** The same observed pagination labels used by the HTTP inventory reader. */
export const moreListingsLabel = (label: string): boolean =>
  /^(?:(?:load|show|view|see)\s+(?:\d+\s+)?more(?:\s+(?:jobs|roles|positions|vacancies|opportunities|results))?|more\s+(?:jobs|roles|positions|vacancies|opportunities|results)|next(?:\s+(?:page|results|jobs|positions|vacancies))?)(?:\s*[→›»]+)?$/iu.test(
    label.replace(/\s+/gu, " ").trim(),
  );

/** Collect semantic cards as each rendered batch arrives, before model work.
 * Ambiguous pages still go to the browser agent; no board routes are guessed.
 */
export async function collectRenderedInventory(input: {
  page: Pick<Page, "content" | "url">;
  hands: ApplyPageHands;
  source: { id: string; label: string };
  signal?: AbortSignal;
  postedWithinCutoffMs?: number | null;
  postedWithinDays?: number | null;
  depth?: "quick" | "thorough";
  lookupKnownUrls?: (urls: readonly string[]) => Promise<readonly string[]>;
  selectDirectories?: (
    directories: readonly { url: string; label: string }[],
  ) => Promise<readonly string[] | null>;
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
  const cards = new Map<string, ListingCard>();
  const observedCardDates = new Map<string, string>();
  const referenceMs =
    typeof input.postedWithinCutoffMs === "number" &&
    Number.isFinite(input.postedWithinCutoffMs) &&
    typeof input.postedWithinDays === "number" &&
    Number.isFinite(input.postedWithinDays)
      ? input.postedWithinCutoffMs + input.postedWithinDays * 86_400_000
      : Date.now();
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
  let currentStream = input.page.url();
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
    const url = input.page.url();
    visited.add(url);
    pending.delete(url);
    const html = await input.page.content();
    const inventory = readInventoryHtml(html, url, input.source, referenceMs);
    if (observation.blocker || observation.loading)
      return cards.size ? partial("The next batch is not readable yet.") : null;
    if (!inventory.cards.length)
      return cards.size || totalOutsideWindow() > 0
        ? partial("The next page has no readable vacancy cards.")
        : null;
    pagesRead++;

    let pageCards = inventory.cards;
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
      const dateSig = card.postedAt ?? "";
      return observedCardDates.get(key) !== dateSig;
    });
    for (const card of freshRaw)
      observedCardDates.set(postingUrlKey(card.url), card.postedAt ?? "");

    let keepFresh = freshRaw;
    let streamStopped = false;
    if (freshRaw.length > 0) {
      let knownSet: Set<string> | undefined;
      if (input.depth === "quick" && input.lookupKnownUrls) {
        knownSet = new Set(
          await input.lookupKnownUrls(freshRaw.map((card) => card.url)),
        );
      }
      const evaluation = trackerFor(currentStream).evaluatePage(
        freshRaw,
        knownSet,
      );
      keepFresh = evaluation.keepCards;
      if (evaluation.stopReason) {
        streamStopped = true;
        stoppedAtBoundary = true;
        if (evaluation.stopNote) stopNotes.push(evaluation.stopNote);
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
    if (inventory.needsInteraction && !streamStopped) {
      const action = observation.actions.find(
        (action) =>
          action.visible && !action.disabled && moreListingsLabel(action.label),
      );
      if (!action)
        return partial(
          observation.actions.some(
            (action) =>
              action.visible &&
              action.disabled &&
              moreListingsLabel(action.label),
          )
            ? `${cards.size} listings; More is disabled and no loading indicator is present.`
            : "The remaining results control could not be resolved.",
        );
      input.signal?.throwIfAborted();
      const outcome = await input.hands.clickElement(action.ref);
      if (!outcome.ok)
        return partial("The remaining results control did not open its batch.");
      const before = JSON.stringify(
        inventory.cards.map(({ url, text }) => [url, text]),
      );
      const idleSince = performance.now();
      let changed = false;
      while (true) {
        input.signal?.throwIfAborted();
        const next = readInventoryHtml(
          await input.page.content(),
          input.page.url(),
          input.source,
        );
        const view = await input.hands.observe();
        const moreStillPresent = view.actions.some(
          (action) => action.visible && moreListingsLabel(action.label),
        );
        if (
          (!view.loading && !next.needsInteraction && !moreStillPresent) ||
          JSON.stringify(next.cards.map(({ url, text }) => [url, text])) !==
            before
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
            return partial(
              `${cards.size} listings; More is disabled and no loading indicator is present.`,
            );
          break;
        }
        if (performance.now() - idleSince >= LISTING_UPDATE_IDLE_MS) break;
        await input.hands.wait(500);
      }
      if (!changed) {
        return partial(
          "The site showed no new cards after the remaining-results control was clicked.",
        );
      }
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
      notes: [
        `${cards.size} listings collected from ${pagesRead} rendered batches; ${stoppedAtBoundary ? "all in-window batches covered" : "every observed forward control is exhausted"}.`,
        ...stopNotes,
      ],
    };
  }
}
