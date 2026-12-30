import { useLayoutEffect, useRef, useState } from "react";
import { type EventOutcomeTarget } from "./event-outcome";

export function useTimelineFocus() {
  // One timeline entry is edited at a time.
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [outcomeTarget, setOutcomeTarget] = useState<EventOutcomeTarget | null>(
    null,
  );
  // An entry deleted with the keyboard (or pointer) on it takes the focus
  // with it; it goes to the entry now in its place, or the Timeline heading.
  const historyRef = useRef<HTMLOListElement>(null);
  const timelineHeadingRef = useRef<HTMLHeadingElement>(null);
  const refocusAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = refocusAt.current;
    if (at === null) return;
    refocusAt.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const items = [...(historyRef.current?.children ?? [])];
    const order = [...items.slice(at), ...items.slice(0, at).reverse()];
    const next = order
      .map((item) =>
        item.querySelector<HTMLElement>("[data-timeline-actions] button"),
      )
      .find((button) => button !== null);
    (next ?? timelineHeadingRef.current)?.focus({ preventScroll: true });
  });

  return {
    setOutcomeTarget,
    timelineHeadingRef,
    historyRef,
    editingEventId,
    refocusAt,
    setEditingEventId,
    outcomeTarget,
  };
}
