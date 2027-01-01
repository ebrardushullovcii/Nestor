import { type JobSearchRecord, type SourceInventory } from "@nestor/contracts";
import { abortable } from "../discovery/search-concurrency";
import { lookupKnownPostingsInStore } from "../known-postings/known-postings";
import type { createSearchPipeline } from "../pipeline";
import { createCollectionHealth } from "./search-run-collection-health";
import type {
  RunnerSession,
  RunnerStores,
  RunSourceProgress,
  SourceDispatchEffects,
} from "./search-runner-context";
import { settledState, sourceSettings, type SourceWork } from "./source-work";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

export function createSourceCollector(
  input: {
    deps: JobSearchRunnerDeps;
    context: JobSearchContext;
    settings: JobSearchRecord["settings"];
    session: Pick<RunnerSession, "siteDirty">;
    stores: Pick<RunnerStores, "siteRows" | "access">;
  },
  pipeline: Pick<
    ReturnType<typeof createSearchPipeline>,
    "accept" | "finishCollection"
  >,
  progress: Pick<RunSourceProgress, "current" | "write">,
  dispatch: Pick<
    SourceDispatchEffects,
    "browserTask" | "markDone" | "needsAccess" | "failedSource"
  >,
) {
  const { deps, context, settings, session, stores } = input;
  const { current, write } = progress;
  const { browserTask, markDone, needsAccess, failedSource } = dispatch;
  const collectInventory = (
    source: SourceWork,
    lane: "http" | "browser",
    readSignal: AbortSignal,
    recordAccess: (count: number) => void,
  ) =>
    abortable(
      deps.engine.collectSource({
        target: source.target,
        lane,
        context,
        settings: sourceSettings(settings, source),
        signal: readSignal,
        indexPages: source.indexPages,
        ...(source.pageLog ? { pageLog: source.pageLog } : {}),
        ...(source.navigation ? { navigation: source.navigation } : {}),
        knownUrls: (urls) => deps.store.findKnownUrls(urls),
        lookupKnownPostings: (queries) =>
          Promise.resolve(lookupKnownPostingsInStore(deps.store, queries)),
        seenUrls: (cards, key) =>
          deps.store.lookupSeenCards(cards, key).map((card) => card.url),
        collectedUrls: (urls) => urls.filter((url) => source.urls.has(url)),
        screeningProgress: () => ({
          screened: source.screened,
          related: source.row.related,
          unrelated: source.row.unrelated,
          seen: source.row.seen,
        }),
        onCards: async (cards) => {
          await pipeline.accept(source, cards);
          recordAccess(cards.length);
          readSignal.throwIfAborted();
        },
        message: (message) => {
          if (
            current(source) &&
            !source.counted &&
            !settledState(source.row.state)
          ) {
            source.row.message = message;
            write(source);
          }
        },
      }),
      readSignal,
    );
  const collect = async (
    source: SourceWork,
    lane: "http" | "browser",
    parentSignal: AbortSignal,
  ) => {
    const readSignal = parentSignal;

    const { recordAccess, completeCollectionHealth } = createCollectionHealth(
      source,
      lane,
      stores,
      { session, current },
    );
    const inventory = await collectInventory(
      source,
      lane,
      readSignal,
      recordAccess,
    );
    readSignal.throwIfAborted();
    await pipeline.accept(source, inventory.cards);
    if (inventory.outsideWindowCount) {
      source.row.outsideWindow =
        (source.row.outsideWindow ?? 0) + inventory.outsideWindowCount;
      write(source);
    }
    recordAccess(inventory.cards.length + (inventory.outsideWindowCount ?? 0));
    readSignal.throwIfAborted();

    applyCollectionOutcome(source, inventory, lane);
    if (lane === "http" && inventory.requiresBrowser) {
      browserTask(source, async (browserSignal) => {
        await collect(source, "browser", browserSignal);
      });
      return;
    }
    // Quick browser coverage can finish at familiar history without
    // repeating every open card. Only a fresh full list proves absence.
    const fresh =
      inventory.complete &&
      !inventory.needsYou &&
      !inventory.blockedBy &&
      (source.row.lane !== "browser" ||
        sourceSettings(settings, source).depth === "thorough") &&
      !inventory.resumed &&
      !inventory.stoppedAtBoundary &&
      !inventory.outsideWindowCount;
    await pipeline.finishCollection(
      source,
      fresh ? new Set(inventory.cards.map((card) => card.url)) : undefined,
      { listsOnlyActiveOpenings: inventory.listsOnlyActiveOpenings === true },
    );
    source.collected = true;

    finishSourceCollection(source, inventory, completeCollectionHealth);
    write(source);
    markDone(source);
  };
  const finishSourceCollection = (
    source: SourceWork,
    inventory: SourceInventory,
    completeCollectionHealth: (inventory: SourceInventory) => void,
  ) => {
    if (inventory.needsYou || inventory.blockedBy)
      needsAccess(
        source,
        `${source.target.label}: ${inventory.notes.join(" ") || (inventory.blockedBy === "security_check" ? "A browser security check blocked the search." : "The site's sign-in or verification attempt still needs you on the open page.")}`,
        inventory.blockedBy,
        inventory.needsYou === true,
      );
    else if (!inventory.complete) {
      // Cards collected before a restart or by an earlier attempt count:
      // the site was read, not completely.
      if (source.row.cards) source.row.state = "partial";
      else
        failedSource(
          source,
          "No listings found; this site could not be read completely.",
        );
    } else if (
      source.row.state !== "needs_you" &&
      source.row.state !== "failed"
    ) {
      completeCollectionHealth(inventory);
    }
  };
  return collect;
}

function applyCollectionOutcome(
  source: SourceWork,
  inventory: SourceInventory,
  lane: "http" | "browser",
) {
  source.accessBlocked = inventory.complete
    ? false
    : source.accessBlocked || Boolean(inventory.accessBlocked);
  // This is the current collection outcome, replacing the earlier HTTP
  // attempt when browser navigation recovered the source. An attempt
  // that read nothing does not erase what an earlier one found and said.
  const readNothing = !inventory.complete && !source.row.cards;
  const later = `${inventory.cutShort && source.row.cards ? "The last attempt to read this site failed" : "A later attempt did not finish"}: ${inventory.notes.join(" ")}`;
  if (!inventory.complete && !inventory.cards.length && source.notesRead)
    source.notes = [...source.notes, later];
  else if (!inventory.complete && !inventory.cards.length && source.row.cards)
    source.notes = [later];
  else {
    source.notes = inventory.notes;
    source.notesRead = !readNothing;
  }
  // Cut short by an error or outage, the source is tried again on resume.
  source.failure = inventory.cutShort
    ? inventory.notes.join(" ") || "The collection stopped before it finished."
    : null;
  source.row.lane = inventory.lane ?? lane;
}
