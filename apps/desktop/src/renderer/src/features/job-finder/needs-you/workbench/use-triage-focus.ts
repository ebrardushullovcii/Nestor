import type { NeedsYouTriage } from "@nestor/contracts";
import type { Dispatch, MouseEvent, RefObject, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { WorkbenchItem } from "../answers/role-answers/employer-review-card";
import type { TriageUnit } from "./cards/triage-card-order";
import { cardOrder } from "./cards/triage-card-order";
const CARD_SETTLE_MS = 500;

export function useTriageFocus({
  all,
  selected,
  focusNext,
  setFocusNext,
  triage,
  writes,
  inputs,
}: {
  all: TriageUnit[];
  selected: ReadonlySet<number>;
  focusNext: { from: string; to: string | null } | null;
  setFocusNext: Dispatch<
    SetStateAction<{ from: string; to: string | null } | null>
  >;
  triage: NeedsYouTriage;
  writes: WorkbenchItem[];
  inputs: RefObject<Map<string, HTMLElement>>;
}) {
  // Only ignore a second press where the first one landed. A different
  // choice, an unrelated refresh and keyboard input are immediately usable.
  const lastPress = useRef<{
    card: Element;
    button: DOMRect;
    at: number;
  } | null>(null);
  const settling = useCallback((event: MouseEvent) => {
    const button = (event.target as Element).closest("button");
    if (!button || !event.detail) {
      lastPress.current = null;
      return false;
    }
    const previous = lastPress.current;
    const now = performance.now();
    // The second press of a double press, where the first one was, while
    // the cards settle: either a replacement card moved under the pointer,
    // or the same card now answers for another role (a shared question
    // whose one remaining employer is picked by itself once the first
    // answer saves). Either way it was meant for the first press's answer.
    if (
      previous &&
      now - previous.at < CARD_SETTLE_MS &&
      (!previous.card.isConnected ||
        (event.detail > 1 && button.getAttribute("role") !== "checkbox"))
    ) {
      const { left, right, top, bottom } = previous.button;
      if (
        event.clientX >= left &&
        event.clientX <= right &&
        event.clientY >= top &&
        event.clientY <= bottom
      )
        return true;
    }
    lastPress.current = {
      card: event.currentTarget,
      button: button.getBoundingClientRect(),
      at: now,
    };
    return false;
  }, []);
  // Items that closed since they were picked are no longer selected.
  const open = useMemo(() => new Set(all.flatMap((unit) => unit.ids)), [all]);
  const chosen = useMemo(
    () => [...selected].filter((id) => open.has(id)),
    [selected, open],
  );
  useEffect(() => {
    if (!focusNext) return;
    setFocusNext(null);
    // A card still waiting on other roles keeps the person where they are.
    if (cardOrder(triage, writes).includes(focusNext.from)) return;
    // The next card, or the first one left when it closed too (a linked
    // question answered along with this one).
    const first = cardOrder(triage, writes).find((key) =>
      inputs.current.has(key),
    );
    const target =
      (focusNext.to ? inputs.current.get(focusNext.to) : undefined) ??
      (first ? inputs.current.get(first) : undefined);
    target?.focus();
  }, [focusNext, triage, writes]);
  return { settling, chosen };
}
