import type { JobChange } from "@nestor/contracts";
import type { RefObject } from "react";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import { createStorePageRead } from "./read-store-list-page";
import type { StoreListOptions, StoreListState } from "./store-list-state";

/** Changes arrive in bursts during a search; refetch at most this often. */
const REFRESH_GAP_MS = 400;
export interface StoreListReader {
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  resume: () => void;
}
interface ReadSession<
  Row extends { id: number },
  Counts,
  Extra extends object,
> {
  latest: RefObject<StoreListOptions<Row, Counts, Extra>>;
  current: RefObject<StoreListState<Row, Counts, Extra>>;
  revision: RefObject<number>;
  loadedKey: RefObject<string | null>;
  dirtyWhileHidden: RefObject<"rows" | "counts" | null>;
  onShownChange: RefObject<((change: JobChange) => void) | null>;
  reader: RefObject<StoreListReader | null>;
  key: string;
  publish: (state: StoreListState<Row, Counts, Extra>) => void;
  endHold: () => void;
}
export function useStoreListReader<
  Row extends { id: number },
  Counts,
  Extra extends object,
>(session: ReadSession<Row, Counts, Extra>) {
  const { key, publish, endHold } = session;
  useEffectWhileKeptRouteShown(
    () => openStoreListReader(session),
    [key, publish, endHold],
  );
}
function openStoreListReader<
  Row extends { id: number },
  Counts,
  Extra extends object,
>(session: ReadSession<Row, Counts, Extra>) {
  const {
    latest,
    current,
    revision,
    loadedKey,
    dirtyWhileHidden,
    onShownChange,
    reader,
    key,
  } = session;
  let live = true;
  let pending: "rows" | "counts" | null = null;
  let more = false;
  let paging = false;
  let running: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastChangeRead = 0;

  const read = createStorePageRead(session, (start) => {
    if (!live || start !== revision.current) return false;
    if (!latest.current.pauseUpdates) return true;
    pending = "rows";
    return false;
  });
  // At most one read and one trailing invalidation. A scroll during a
  // refresh uses its new cursor. A refresh during a scroll keeps that page.
  function drain(): Promise<void> {
    if (running) return running;
    if (!live || latest.current.key !== key || latest.current.pauseUpdates)
      return Promise.resolve();
    const kind =
      more && current.current.nextCursor ? "more" : timer ? null : pending;
    more = false;
    if (!kind) return Promise.resolve();
    paging = kind === "more";
    if (!paging) {
      pending = null;
      if (!current.current.loading) lastChangeRead = Date.now();
    }
    running = read(kind).then(() => {
      running = null;
      paging = false;
      return drain();
    });
    return running;
  }

  const refresh = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = "rows";
    return drain();
  };
  reader.current = {
    refresh,
    loadMore: () => {
      if (
        !paging &&
        current.current.nextCursor &&
        !current.current.stale &&
        !latest.current.pauseUpdates
      )
        more = true;
      return drain();
    },
    resume: () => void drain(),
  };
  onShownChange.current = (change) => {
    const scope =
      latest.current.refreshOn?.(change) ?? change.stages.length > 0;
    if (!scope) return;
    if (scope === "immediate") {
      if (running && !paging) revision.current++;
      void refresh();
      return;
    }
    if (pending) {
      if (scope === true) pending = "rows";
      return;
    }
    pending = scope === true ? "rows" : "counts";
    if (latest.current.pauseUpdates) return;
    timer = setTimeout(
      () => {
        timer = null;
        void drain();
      },
      Math.max(0, lastChangeRead + REFRESH_GAP_MS - Date.now()),
    );
  };
  const dirty = dirtyWhileHidden.current;
  dirtyWhileHidden.current = null;
  if (
    loadedKey.current !== key ||
    current.current.error !== null ||
    dirty === "rows"
  ) {
    void refresh();
  } else if (dirty === "counts") {
    pending = "counts";
    void drain();
  }
  return () => {
    live = false;
    if (running || pending === "rows") dirtyWhileHidden.current = "rows";
    else if (pending === "counts" && dirtyWhileHidden.current === null)
      dirtyWhileHidden.current = "counts";
    onShownChange.current = null;
    reader.current = null;
    if (timer) clearTimeout(timer);
  };
}
