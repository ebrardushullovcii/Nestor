import { reportSelfLimitHit } from "@nestor/core";
import type { Frame, Locator, Page } from "playwright";
import type { ListsBefore } from "../../listbox-relation";
import type { ControlRequests } from "../../control-requests";
import {
  STABLE_MS,
  STATIC_PICKER_STABLE_MS,
  EMPTY_PICKER_GRACE_MS,
  POLL_MS,
  pause,
  lookupTiming,
} from "../timing";
import { normalizeOptionLabel } from "../labels";
import type { ListReport } from "../option-choice-results";
import {
  type ListState,
  type ListProbeOptions,
  type ListProbe,
  EMPTY_PROBE,
  probeList,
  probeListUnlessAborted,
} from "./read-list";

/**
 * Waits for the list to show the choice or finish drawing without it. After a
 * search, rows that do not answer it may be the previous results still on
 * screen, so give a pending lookup time to replace them. A search that
 * leaves the list open and empty is "empty".
 */
export async function settle(
  scope: Frame | Page,
  locator: Locator,
  before: ListsBefore,
  wanted: string | null,
  idleMs: number,
  searched: boolean,
  query: string,
  requests: ControlRequests,
  report: ListReport = () => undefined,
  signal?: AbortSignal,
  openedAt?: number,
  firstProbe: ListProbe | null = null,
): Promise<
  | { kind: "found"; list: Locator; text: string }
  | {
      kind: "settled";
      list: Locator;
      state: ListState;
      /** The control's own value at the settling read. */
      inputValue: string;
    }
  | { kind: "empty" }
  | { kind: "unbound" }
  | { kind: "unsettled" }
> {
  let lastKey = "";
  let stableSince = Date.now();
  let bound = false;
  const probeOptions: ListProbeOptions = {
    before,
    freshOnly: true,
    allowChanged: searched,
    readState: true,
  };
  // A read taken just before settling (right after the list opened) is the
  // first observation; later ones come from the page.
  let pending: ListProbe | null = firstProbe;
  for (;;) {
    signal?.throwIfAborted();
    requests.checkPage();
    // One page evaluation resolves the bound list and reads its rows.
    const resolved =
      pending ?? (await probeList(scope, locator, probeOptions)) ?? EMPTY_PROBE;
    pending = null;
    const list = resolved.list;
    signal?.throwIfAborted();
    const state = list ? resolved.state : null;
    const busy = (state?.loading ?? false) || resolved.ariaBusy === "true";
    signal?.throwIfAborted();
    const key = JSON.stringify({ state, busy });
    if (key !== lastKey) {
      lastKey = key;
      stableSince = Date.now();
    }
    const { stableFor, quiet, idleAfter } = lookupTiming(
      requests,
      stableSince,
      idleMs,
      busy,
    );
    if (list && state) {
      bound = true;
      report({ ...state, loading: busy });
      const text = state.options.find(
        (option) => normalizeOptionLabel(option) === wanted,
      );
      if (text && state.visible) return { kind: "found", list, text };
      const activity = requests.activity();
      const staticListReady =
        wanted === null &&
        !searched &&
        state.options.length > 0 &&
        !activity.pending &&
        (openedAt === undefined || activity.lastAt < openedAt) &&
        stableFor >= STATIC_PICKER_STABLE_MS;
      if (
        state.visible &&
        !busy &&
        (stableFor >= STABLE_MS || staticListReady)
      ) {
        if (wanted === null && !searched) {
          // Visible choices can settle while unrelated requests in the same
          // frame are still active. Give empty lists time to populate.
          if (
            state.options.length > 0 ||
            (stableFor >= EMPTY_PICKER_GRACE_MS && quiet) ||
            idleAfter !== null
          ) {
            return {
              kind: "settled",
              list,
              state,
              inputValue: resolved.inputValue,
            };
          }
        } else {
          const answersSearch =
            !searched ||
            state.noResults ||
            state.options.some((text) => {
              const option = normalizeOptionLabel(text);
              return option.includes(query) || query.includes(option);
            });
          if (
            (state.options.length > 0 || state.noResults) &&
            ((answersSearch && quiet) || idleAfter !== null)
          ) {
            return {
              kind: "settled",
              list,
              state,
              inputValue: resolved.inputValue,
            };
          }
        }
      }
      if (
        searched &&
        state.visible &&
        !busy &&
        state.options.length === 0 &&
        stableFor >= STABLE_MS &&
        idleAfter !== null
      )
        return { kind: "empty" };
    }
    if (idleAfter !== null) {
      reportSelfLimitHit({
        limit: "custom_option_idle",
        kind: "idle",
        value: idleAfter,
        where: "browser-runtime/settle",
      });
      return bound ? { kind: "unsettled" } : { kind: "unbound" };
    }
    if (list && state) {
      // A static list (visible, not busy, has choices, no lookup traffic since
      // it opened) only needs to stay unchanged for the rest of its window.
      // Watch it in the page instead of polling: any DOM change wakes the
      // read early, so a list still drawing is re-read as soon as it changes.
      const activity = requests.activity();
      const remaining = STATIC_PICKER_STABLE_MS - (Date.now() - stableSince);
      if (
        wanted === null &&
        !searched &&
        state.visible &&
        !busy &&
        state.options.length > 0 &&
        !activity.pending &&
        (openedAt === undefined || activity.lastAt < openedAt) &&
        remaining > 0
      ) {
        pending =
          (await probeListUnlessAborted(
            scope,
            locator,
            { ...probeOptions, waitMs: remaining, minWakeMs: POLL_MS },
            signal,
          )) ?? EMPTY_PROBE;
        continue;
      }
    }
    await pause(POLL_MS, signal);
  }
}
