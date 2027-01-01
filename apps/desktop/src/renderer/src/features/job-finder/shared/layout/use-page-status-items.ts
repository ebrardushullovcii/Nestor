import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PageStatusItem, PageStatusTone } from "./page-status-item";
import type { usePageStatusFit } from "./use-page-status-fit";
import type { usePageStatusOverflow } from "./use-page-status-overflow";

const TONE_ORDER: Record<PageStatusTone | "neutral", number> = {
  critical: 0,
  warning: 1,
  info: 2,
  neutral: 3,
};

function sortPageStatusItems(
  items: readonly PageStatusItem[],
): PageStatusItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (left, right) =>
        TONE_ORDER[left.item.tone ?? "neutral"] -
          TONE_ORDER[right.item.tone ?? "neutral"] || left.index - right.index,
    )
    .map(({ item }) => item);
}

export function usePageStatusItems(items: readonly PageStatusItem[]) {
  // Hidden for this visit only: the line lives in the page, so the set is
  // gone when the page is left, and a condition that still holds is shown
  // again on the next visit.
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const shownItems = useMemo(
    () => sortPageStatusItems(items).filter((item) => !hiddenIds.has(item.id)),
    [hiddenIds, items],
  );
  // The first page-level button keeps its button; any later one reads as a
  // link, so the line never holds two buttons.
  const buttonItemId =
    shownItems.find((item) => item.action?.kind === "button")?.id ?? null;

  return { shownItems, buttonItemId, setHiddenIds, items };
}
export function usePageStatusItemDismissal(
  { shownItems, setHiddenIds, items }: ReturnType<typeof usePageStatusItems>,
  {
    lineRef,
    moreRef,
    fitCount,
    signature,
    measuredSignatureRef,
  }: ReturnType<typeof usePageStatusFit>,
  { popoverRef }: ReturnType<typeof usePageStatusOverflow>,
) {
  const hideFocusRef = useRef<{
    nextIds: string[];
    header: HTMLElement | null;
  } | null>(null);

  const hideItem = useCallback(
    (id: string) => {
      const focused = document.activeElement;
      if (
        lineRef.current?.contains(focused) ||
        popoverRef.current?.contains(focused)
      ) {
        hideFocusRef.current = {
          nextIds: shownItems
            .slice(shownItems.findIndex((item) => item.id === id) + 1)
            .map((item) => item.id),
          header:
            lineRef.current
              ?.closest("[data-page-header-stack]")
              ?.querySelector<HTMLElement>("[data-page-header]") ?? null,
        };
      }
      setHiddenIds((current) => new Set([...current, id]));
      items.find((item) => item.id === id)?.onHide?.();
    },
    [items, shownItems],
  );

  useLayoutEffect(() => {
    const pending = hideFocusRef.current;
    if (
      !pending ||
      (shownItems.length > 0 &&
        (fitCount === null || measuredSignatureRef.current !== signature))
    )
      return;
    const nextItem = Array.from(
      lineRef.current?.querySelectorAll<HTMLElement>(
        "[data-page-status-item]",
      ) ?? [],
    ).find((element) =>
      pending.nextIds.includes(element.dataset.pageStatusItem ?? ""),
    );
    const target =
      nextItem?.querySelector<HTMLElement>("button, a") ??
      moreRef.current ??
      pending.header ??
      lineRef.current;
    target?.focus();
    hideFocusRef.current = null;
  }, [fitCount, signature, shownItems.length]);

  return hideItem;
}
