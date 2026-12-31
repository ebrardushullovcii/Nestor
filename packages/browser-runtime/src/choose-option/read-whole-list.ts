import type { Locator, Page } from "playwright";

import {
  normalizeOptionLabel,
  PLACEHOLDER,
  LOADING_ROW,
  NO_RESULTS_ROW,
} from "./labels";
import { OPTION_ROW_SELECTOR, withOptionReaders } from "./option-readers";
import { evaluatePresent } from "../present-control/evaluate-present";

export interface ReadWholeListOptions {
  allowRemotePagination?: boolean | undefined;
  filterHint?: string | null | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: (() => void) | undefined;
}

const READ_LIST_PROGRESS_BINDING = "__nestorReadListProgress";

const progressDispatchers = new WeakMap<
  Page,
  { listeners: Map<string, () => void>; ready: Promise<boolean> }
>();

async function registerReadListProgress(
  page: Page,
  onProgress: () => void,
): Promise<{ token: string; dispose: () => void } | null> {
  let dispatcher = progressDispatchers.get(page);
  if (!dispatcher) {
    const listeners = new Map<string, () => void>();
    const ready = page
      .exposeFunction(READ_LIST_PROGRESS_BINDING, (token: string) => {
        try {
          listeners.get(token)?.();
        } catch {
          // Progress reporting must never interrupt list scanning.
        }
      })
      .then(() => true)
      .catch((error: unknown) => {
        if (
          error instanceof Error &&
          /has been already registered/iu.test(error.message)
        ) {
          return true;
        }
        return false;
      });
    dispatcher = { listeners, ready };
    progressDispatchers.set(page, dispatcher);
  }
  if (!(await dispatcher.ready)) return null;
  const token = Math.random().toString(36).slice(2);
  dispatcher.listeners.set(token, onProgress);
  return {
    token,
    dispose: () => {
      dispatcher.listeners.delete(token);
    },
  };
}

/**
 * Reads a list to its end, scrolling the ones that draw only what is in view,
 * and stops early at the wanted choice.
 */
export async function readWholeList(
  list: Locator,
  wanted: string | null,
  options?: ReadWholeListOptions,
): Promise<{ options: string[]; complete: boolean; found: string | null }> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  signal?.throwIfAborted();
  const allowRemotePagination = options?.allowRemotePagination ?? true;
  const targetPage = typeof list.page === "function" ? list.page() : null;
  const progressBinding =
    onProgress && targetPage
      ? await registerReadListProgress(targetPage, onProgress)
      : null;
  const cancelKey = signal
    ? `__nestorReadListCancel_${Math.random().toString(36).slice(2)}`
    : null;
  const onAbort = () => {
    if (!cancelKey) return;
    // The list's own locator evaluates in the frame the scan runs in.
    void list
      .evaluateAll((_elements, key: string) => {
        const scope = globalThis as Record<string, unknown>;
        scope[key] = true;
        const wake = scope[`${key}_wake`];
        if (typeof wake === "function") (wake as () => void)();
      }, cancelKey)
      .catch(() => undefined);
  };
  if (signal && cancelKey) {
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  }
  try {
    // Exactly one connected list, read in a single page evaluation.
    const result = await evaluatePresent(
      list,
      withOptionReaders(
        async (
          element,
          input: {
            wanted: string | null;
            filterHint: string;
            loadingSource: string;
            placeholderSource: string;
            noResultsRowSource: string;
            rowSelector: string;
            allowRemotePagination: boolean;
            cancelKey: string | null;
            progressToken: string | null;
            progressBinding: string;
          },
          nodes,
          label,
          rowElements,
          rowLabelFn,
          optionLabels,
        ) => {
          const normalize = (value: string) =>
            value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
          const loadingRow = new RegExp(input.loadingSource, "iu");
          const placeholder = new RegExp(input.placeholderSource, "iu");
          const noResultsRow = new RegExp(input.noResultsRowSource, "iu");
          const isCancelled = () =>
            Boolean(
              input.cancelKey &&
              (globalThis as Record<string, unknown>)[input.cancelKey],
            );
          let wakeCancel: (() => void) | null = null;
          let wakeMutation: (() => void) | null = null;
          if (input.cancelKey) {
            (globalThis as Record<string, unknown>)[`${input.cancelKey}_wake`] =
              () => {
                wakeCancel?.();
              };
          }
          const wait = (ms: number) =>
            new Promise<void>((resolve) => {
              if (isCancelled()) {
                resolve();
                return;
              }
              let settled = false;
              const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (wakeCancel === finish) wakeCancel = null;
                resolve();
              };
              const timer = setTimeout(finish, ms);
              wakeCancel = finish;
            });
          const nextTick = () =>
            new Promise<void>((resolve) => {
              if (isCancelled()) {
                resolve();
                return;
              }
              let settled = false;
              let rafId: number | null = null;
              const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (
                  rafId !== null &&
                  typeof cancelAnimationFrame === "function"
                ) {
                  cancelAnimationFrame(rafId);
                }
                if (wakeCancel === finish) wakeCancel = null;
                resolve();
              };
              const timer = setTimeout(finish, 16);
              if (
                !document.hidden &&
                typeof requestAnimationFrame === "function"
              ) {
                rafId = requestAnimationFrame(finish);
              } else {
                setTimeout(finish, 0);
              }
              wakeCancel = finish;
            });
          const drawn = (node: Element) => {
            if (node.getClientRects().length === 0) return false;
            const style = getComputedStyle(node);
            return (
              !["hidden", "collapse"].includes(style.visibility) &&
              style.opacity !== "0"
            );
          };
          const scrollable = (node: Element | null): node is HTMLElement =>
            node instanceof HTMLElement &&
            node.scrollHeight > node.clientHeight + 4 &&
            /auto|scroll/u.test(getComputedStyle(node).overflowY);
          // Observe only the list (plus open shadow roots and referenced
          // aria-labelledby targets) so unrelated document/highlight churn
          // never forces O(N^2) style and label re-scans across scroll steps.
          let structureChanged = true;
          let labelsChanged = false;
          let domMutated = false;
          let revision = 0;
          let descendants: Element[] = [];
          let rows: Element[] = [];
          let rowSet = new Set<Element>();
          const labels = new WeakMap<Element, string>();
          let names = new Map<Element, string>();
          const observers = new Map<Node, MutationObserver>();
          const linkedObservers = new Map<Node, MutationObserver>();
          const linkedToRows = new Map<Element, Set<Element>>();
          const ATTRIBUTE_FILTER = [
            "role",
            "hidden",
            "inert",
            "disabled",
            "aria-disabled",
            "aria-hidden",
            "aria-label",
            "aria-labelledby",
            "aria-setsize",
            "aria-posinset",
            "aria-busy",
            "style",
            "class",
          ];
          const invalidateNodeLabels = (target: Node) => {
            const el =
              target instanceof Element ? target : target.parentElement;
            if (!el) return;
            const row = el.closest(input.rowSelector);
            if (row) labels.delete(row);
            const labelAncestor = el.closest("label");
            if (labelAncestor) {
              for (const inp of labelAncestor.querySelectorAll(
                "input[type='checkbox'], input[type='radio']",
              )) {
                labels.delete(inp);
              }
            }
            for (
              let cur: Element | null = el;
              cur && cur !== element;
              cur = cur.parentElement
            ) {
              if (cur.shadowRoot) {
                for (const r of rows) {
                  if (cur.shadowRoot.contains(r)) labels.delete(r);
                }
              }
            }
            if (labels.has(el)) labels.delete(el);
          };
          const handleListRecords = (records: MutationRecord[]) => {
            for (const record of records) {
              if (record.type === "childList") {
                structureChanged = true;
                domMutated = true;
                invalidateNodeLabels(record.target);
                continue;
              }
              if (record.type === "characterData") {
                labelsChanged = true;
                domMutated = true;
                invalidateNodeLabels(record.target);
                continue;
              }
              if (record.type === "attributes") {
                const attr = record.attributeName;
                if (attr === "aria-label" || attr === "aria-labelledby") {
                  labelsChanged = true;
                  domMutated = true;
                  invalidateNodeLabels(record.target);
                  if (attr === "aria-labelledby") structureChanged = true;
                  continue;
                }
                if (attr === "style" || attr === "class") {
                  if (
                    record.target instanceof Element &&
                    rowSet.has(record.target)
                  ) {
                    // Highlight/active-row class churn on a still-visible row
                    // does not alter its label or the rest of the list.
                    if (!drawn(record.target)) {
                      structureChanged = true;
                      domMutated = true;
                    }
                    continue;
                  }
                  structureChanged = true;
                  domMutated = true;
                  continue;
                }
                structureChanged = true;
                domMutated = true;
              }
            }
            if (domMutated) wakeMutation?.();
          };
          const watch = (root: Node) => {
            if (observers.has(root)) return;
            const observer = new MutationObserver(handleListRecords);
            observer.observe(root, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ATTRIBUTE_FILTER,
              characterData: true,
            });
            observers.set(root, observer);
          };
          const watchLinked = (target: Element) => {
            if (linkedObservers.has(target)) return;
            const observer = new MutationObserver(() => {
              const affected = linkedToRows.get(target);
              if (affected) {
                for (const row of affected) labels.delete(row);
              }
              labelsChanged = true;
              domMutated = true;
              wakeMutation?.();
            });
            observer.observe(target, {
              childList: true,
              subtree: true,
              attributes: true,
              characterData: true,
            });
            linkedObservers.set(target, observer);
          };
          const syncLinkedLabels = (currentRows: Element[]) => {
            for (const row of currentRows) {
              const ids = (row.getAttribute("aria-labelledby") ?? "")
                .trim()
                .split(/\s+/u)
                .filter(Boolean);
              if (!ids.length) continue;
              const root = row.getRootNode();
              for (const id of ids) {
                const target =
                  (root instanceof Document || root instanceof ShadowRoot
                    ? root.getElementById(id)
                    : null) ?? row.ownerDocument.getElementById(id);
                if (!target) continue;
                let mapped = linkedToRows.get(target);
                if (!mapped) {
                  mapped = new Set<Element>();
                  linkedToRows.set(target, mapped);
                }
                mapped.add(row);
                watchLinked(target);
              }
            }
          };
          const drainMutations = () => {
            for (const observer of observers.values()) {
              const records = observer.takeRecords();
              if (records.length) handleListRecords(records);
            }
            for (const [target, observer] of linkedObservers.entries()) {
              if (observer.takeRecords().length) {
                const affected = linkedToRows.get(target as Element);
                if (affected) {
                  for (const row of affected) labels.delete(row);
                }
                labelsChanged = true;
                domMutated = true;
              }
            }
            // Attaching a shadow root itself emits no mutation record.
            if (
              !structureChanged &&
              descendants.some(
                (node) => node.shadowRoot && !observers.has(node.shadowRoot),
              )
            ) {
              structureChanged = true;
              domMutated = true;
            }
          };
          watch(element);
          const refresh = () => {
            drainMutations();
            if (!structureChanged && !labelsChanged) return;
            if (structureChanged) {
              descendants = nodes(element, watch);
              rows = rowElements(descendants, input.rowSelector, drawn);
              rowSet = new Set(rows);
              syncLinkedLabels(rows);
              structureChanged = false;
            }
            names = optionLabels(rows, label, rowLabelFn, labels);
            labelsChanged = false;
            revision++;
          };
          const rowLabel = (option: Element) => names.get(option)!;
          try {
            refresh();
            const scroller =
              descendants.find(scrollable) ??
              [
                element.parentElement,
                element.parentElement?.parentElement ?? null,
              ].find(scrollable) ??
              null;
            const isLoading = () =>
              element.getAttribute("aria-busy") === "true" ||
              (scroller !== null &&
                scroller !== element &&
                scroller.getAttribute("aria-busy") === "true") ||
              descendants.some(
                (node) =>
                  node.matches("[aria-busy='true'], [role='progressbar']") &&
                  drawn(node),
              ) ||
              rows.some((option) => loadingRow.test(rowLabel(option)));
            const waitForMutation = (ms: number) =>
              new Promise<void>((resolve) => {
                if (isCancelled() || domMutated || isLoading()) {
                  resolve();
                  return;
                }
                let settled = false;
                const finish = () => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timer);
                  if (wakeCancel === finish) wakeCancel = null;
                  if (wakeMutation === finish) wakeMutation = null;
                  resolve();
                };
                const timer = setTimeout(finish, ms);
                wakeCancel = finish;
                wakeMutation = finish;
              });
            const seen = new Map<string, string>();
            const choices = new Map<string, string>();
            let collectedRevision = -1;
            let lastFound: string | null = null;
            const collect = (): string | null => {
              refresh();
              if (collectedRevision === revision) return lastFound;
              collectedRevision = revision;
              let found: string | null = null;
              const visibleRows: {
                option: Element;
                text: string;
                disabled: boolean;
                notice: boolean;
              }[] = [];
              for (const option of rows) {
                if (option.getClientRects().length === 0) continue;
                const text = rowLabel(option);
                if (!text || loadingRow.test(text)) continue;
                visibleRows.push({
                  option,
                  text,
                  disabled:
                    option.closest("[aria-disabled='true'], [disabled]") !==
                    null,
                  notice:
                    option.matches(
                      "[role='status'], [role='alert'], [class*='empty' i], [class*='no-result' i], [class*='noresult' i], [class*='no-option' i], [class*='nooption' i], [class*='message' i]",
                    ) ||
                    option.closest(
                      "[role='status'], [role='alert'], [class*='empty' i], [class*='no-result' i], [class*='noresult' i], [class*='no-option' i], [class*='nooption' i]",
                    ) !== null,
                });
              }
              const enabledRows = visibleRows.filter(
                (row) => !row.disabled && !placeholder.test(row.text),
              );
              const matchesHint = (row: { text: string; notice: boolean }) =>
                !row.notice &&
                Boolean(input.filterHint) &&
                normalize(row.text).includes(input.filterHint);
              const allEmptySentinels =
                seen.size === 0 &&
                enabledRows.length > 0 &&
                enabledRows.every(
                  (row) => noResultsRow.test(row.text) && !matchesHint(row),
                );
              for (const row of visibleRows) {
                if (
                  noResultsRow.test(row.text) &&
                  (row.disabled ||
                    row.notice ||
                    (allEmptySentinels && !matchesHint(row)))
                )
                  continue;
                const key = normalize(row.text);
                if (!seen.has(key)) seen.set(key, row.text);
                if (placeholder.test(row.text) || row.disabled) continue;
                if (!choices.has(key)) choices.set(key, row.text);
                if (key === input.wanted) found ??= row.text;
              }
              lastFound = found;
              return found;
            };
            // A list that draws only some of its rows says how many it has
            // (aria-setsize) or where a row sits (aria-posinset).
            const windowed = () =>
              rows.some(
                (option) =>
                  option.getAttribute("aria-setsize") === "-1" ||
                  Number(option.getAttribute("aria-setsize") ?? 0) >
                    seen.size ||
                  Number(option.getAttribute("aria-posinset") ?? 0) > seen.size,
              );
            const isVirtualizedScroller = (): boolean => {
              if (!scroller || rows.length === 0) return false;
              if (windowed()) return true;
              const vr = scroller.getBoundingClientRect();
              if (vr.height < scroller.clientHeight - 2) return false;
              let minTop = Infinity;
              let maxBottom = -Infinity;
              let sumHeights = 0;
              let measuredRows = 0;
              for (const row of rows) {
                const rect = row.getBoundingClientRect();
                if (rect.height <= 0) continue;
                measuredRows++;
                sumHeights += rect.height;
                if (rect.top < minTop) minTop = rect.top;
                if (rect.bottom > maxBottom) maxBottom = rect.bottom;
              }
              if (
                measuredRows === 0 ||
                !Number.isFinite(minTop) ||
                !Number.isFinite(maxBottom)
              )
                return false;
              const avgRowHeight = sumHeights / measuredRows;
              const renderedSpan = Math.max(maxBottom - minTop, sumHeights);
              const scrollerStyle = getComputedStyle(scroller);
              const paddingY =
                (parseFloat(scrollerStyle.paddingTop) || 0) +
                (parseFloat(scrollerStyle.paddingBottom) || 0);
              const unrenderedGap =
                scroller.scrollHeight - paddingY - renderedSpan;
              return unrenderedGap > Math.max(avgRowHeight * 0.65, 8);
            };
            const viewportCovered = (): boolean => {
              if (!scroller) return true;
              if (rows.length === 0) return false;
              const vr = scroller.getBoundingClientRect();
              if (vr.height <= 0) return true;
              let minTop = Infinity;
              let maxBottom = -Infinity;
              let count = 0;
              for (const row of rows) {
                const rect = row.getBoundingClientRect();
                if (rect.height <= 0) continue;
                if (rect.bottom > vr.top + 1 && rect.top < vr.bottom - 1) {
                  count++;
                  if (rect.top < minTop) minTop = rect.top;
                  if (rect.bottom > maxBottom) maxBottom = rect.bottom;
                }
              }
              if (count === 0) return false;
              const fitsWithoutScroll =
                scroller.scrollHeight <= scroller.clientHeight + 2;
              if (fitsWithoutScroll) return true;
              const gapLimit = Math.min(vr.height * 0.35, 90);
              if (maxBottom < vr.bottom - gapLimit) return false;
              if (scroller.scrollTop > 40 && minTop > vr.top + gapLimit)
                return false;
              return true;
            };
            let virtualized = false;
            let sawUncoveredGap = false;
            let consecutiveStaticVirtualSteps = 0;
            const done = (complete: boolean, found: string | null) => ({
              options: [...choices.values()],
              complete:
                found === null && complete && !windowed() && !sawUncoveredGap,
              found,
            });
            let lastProgressSeen = 0;
            let scrollSteps = 0;
            let lastProgressStep = 0;
            const emitProgressIfAdvanced = () => {
              if (!input.progressToken || seen.size <= lastProgressSeen) return;
              lastProgressSeen = seen.size;
              lastProgressStep = scrollSteps;
              const reportProgress = (globalThis as Record<string, unknown>)[
                input.progressBinding
              ];
              if (typeof reportProgress === "function") {
                void Promise.resolve(
                  (reportProgress as (token: string) => unknown)(
                    input.progressToken,
                  ),
                ).catch(() => undefined);
              }
            };
            const settleScrollStep = async () => {
              await nextTick();
              if (isCancelled()) return;
              drainMutations();
              refresh();
              virtualized ||= isVirtualizedScroller();
              if (!input.allowRemotePagination && isLoading()) return;
              if (virtualized) {
                const needsCoverageWait = !viewportCovered();
                if (
                  !domMutated &&
                  !isLoading() &&
                  (needsCoverageWait || consecutiveStaticVirtualSteps < 2)
                ) {
                  await waitForMutation(260);
                  if (isCancelled()) return;
                  drainMutations();
                  refresh();
                }
                if (!domMutated && !isLoading() && !viewportCovered()) {
                  await waitForMutation(750);
                  if (isCancelled()) return;
                  drainMutations();
                  refresh();
                }
                if (domMutated && !isLoading()) {
                  consecutiveStaticVirtualSteps = 0;
                  // Allow one frame for layout/ResizeObserver height updates
                  // in dynamic-height virtualized lists.
                  await nextTick();
                  if (isCancelled()) return;
                  drainMutations();
                  refresh();
                } else if (!isLoading()) {
                  consecutiveStaticVirtualSteps++;
                }
                if (!isLoading() && !viewportCovered()) {
                  sawUncoveredGap = true;
                }
              } else if (domMutated || isLoading()) {
                await wait(isLoading() ? 120 : 16);
                if (isCancelled()) return;
                drainMutations();
                refresh();
              }
            };
            let found = collect();
            lastProgressSeen = seen.size;
            if (found !== null || !scroller) return done(!isLoading(), found);
            if (isCancelled()) return done(false, null);
            virtualized ||= isVirtualizedScroller();
            if (scroller.scrollTop !== 0 || rows.length === 0) {
              domMutated = false;
              scroller.scrollTop = 0;
              // Background Chromium coalesces native scroll events until a frame.
              // Notify the virtual list at each position before advancing, so its
              // render callback sees every window rather than only the last one.
              scroller.dispatchEvent(new Event("scroll"));
              await settleScrollStep();
            }
            const initialFirstRow = rows[0] ?? null;
            let endSettledAtScrollTop: number | null = null;
            while (true) {
              if (isCancelled()) return done(false, null);
              found = collect();
              if (found !== null) {
                emitProgressIfAdvanced();
                return done(true, found);
              }
              if (scrollSteps - lastProgressStep >= 5) {
                emitProgressIfAdvanced();
              }
              if (!input.allowRemotePagination && isLoading()) {
                return done(false, null);
              }
              const atEnd =
                scroller.scrollTop + scroller.clientHeight >=
                scroller.scrollHeight - 2;
              if (atEnd) {
                const height = scroller.scrollHeight;
                const size = seen.size;
                if (!input.allowRemotePagination) {
                  if (isLoading()) return done(false, null);
                  if (
                    scrollSteps > 0 &&
                    !domMutated &&
                    endSettledAtScrollTop !== scroller.scrollTop &&
                    (virtualized ||
                      isVirtualizedScroller() ||
                      !viewportCovered())
                  ) {
                    endSettledAtScrollTop = scroller.scrollTop;
                    await waitForMutation(260);
                    if (isCancelled()) return done(false, null);
                    drainMutations();
                    refresh();
                    if (isLoading() || scroller.scrollHeight > height + 4) {
                      return done(false, null);
                    }
                    found = collect();
                    if (found !== null) {
                      emitProgressIfAdvanced();
                      return done(true, found);
                    }
                    if (
                      scroller.scrollTop + scroller.clientHeight <
                      scroller.scrollHeight - 2
                    ) {
                      continue;
                    }
                  }
                  return done(true, null);
                }
                // A list that loads more at its end gets a moment to do so.
                for (let waited = 0; waited < 1_000; waited += 200) {
                  await wait(200);
                  if (isCancelled()) return done(false, null);
                  found = collect();
                  if (found !== null) {
                    emitProgressIfAdvanced();
                    return done(true, found);
                  }
                  if (scroller.scrollHeight > height || seen.size > size) break;
                }
                if (scroller.scrollHeight <= height && seen.size <= size) {
                  return done(!isLoading(), null);
                }
                emitProgressIfAdvanced();
              }
              const beforeScroll = scroller.scrollTop;
              const beforeHeight = scroller.scrollHeight;
              const beforeRowCount = rows.length;
              const wasNearEnd =
                beforeScroll + scroller.clientHeight >=
                beforeHeight - Math.max(scroller.clientHeight * 0.5, 40);
              domMutated = false;
              scroller.scrollTop += Math.max(scroller.clientHeight * 0.8, 40);
              scrollSteps++;
              scroller.dispatchEvent(new Event("scroll"));
              await settleScrollStep();
              if (isCancelled()) return done(false, null);
              if (!input.allowRemotePagination) {
                if (isLoading()) return done(false, null);
                const hitEndAfterScroll =
                  scroller.scrollTop + scroller.clientHeight >=
                  beforeHeight - 4;
                if (
                  (wasNearEnd || hitEndAfterScroll) &&
                  initialFirstRow !== null &&
                  initialFirstRow.isConnected &&
                  rows.length > beforeRowCount &&
                  scroller.scrollHeight >
                    beforeHeight + Math.max(scroller.clientHeight * 0.5, 40)
                ) {
                  return done(false, null);
                }
              }
              if (scroller.scrollTop === beforeScroll) {
                // The requested scroll did not move. Return the observed options
                // as incomplete so the model can choose another interaction.
                return done(false, collect());
              }
            }
          } finally {
            for (const observer of observers.values()) observer.disconnect();
            for (const observer of linkedObservers.values())
              observer.disconnect();
            if (input.cancelKey) {
              const scope = globalThis as Record<string, unknown>;
              delete scope[input.cancelKey];
              delete scope[`${input.cancelKey}_wake`];
            }
          }
        },
      ),
      {
        wanted,
        filterHint: options?.filterHint
          ? normalizeOptionLabel(options.filterHint)
          : (wanted ?? ""),
        loadingSource: LOADING_ROW.source,
        placeholderSource: PLACEHOLDER.source,
        noResultsRowSource: NO_RESULTS_ROW.source,
        rowSelector: OPTION_ROW_SELECTOR,
        allowRemotePagination,
        cancelKey,
        progressToken: progressBinding?.token ?? null,
        progressBinding: READ_LIST_PROGRESS_BINDING,
      },
    );
    signal?.throwIfAborted();
    return result;
  } finally {
    progressBinding?.dispose();
    if (signal && cancelKey) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
