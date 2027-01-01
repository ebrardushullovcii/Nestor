import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { UNDO_MS } from "../use-triage";

/** A card that just left the Workbench, held in place for a moment. */
export type Settled = {
  label: string;
  undoId: number | null;
  /** The card's height when it left, so nothing below it moves. */
  height: number;
  bucket: string;
  index: number;
  at: number;
};

type Entry =
  | { kind: "active"; key: string; index: number }
  | { kind: "settled"; key: string; settled: Settled };

/** A click this recent means the person is still clicking through cards. */
const ACTIVE_CLICKING_MS = 1_500;

/**
 * Answered, skipped and declined cards stay where they were as a quiet
 * settled row of the same height until the person stops clicking, so the
 * next card never slides up under a second click.
 */
export function useSettledCards() {
  const [items, setItems] = useState<ReadonlyMap<string, Settled>>(
    () => new Map(),
  );
  const orders = useRef(new Map<string, string[]>());
  const lastPointerDown = useRef(0);
  useEffect(() => {
    const note = () => {
      lastPointerDown.current = Date.now();
    };
    document.addEventListener("pointerdown", note, true);
    return () => document.removeEventListener("pointerdown", note, true);
  }, []);
  useEffect(() => {
    if (!items.size) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now - lastPointerDown.current < ACTIVE_CLICKING_MS) return;
      setItems((prev) => {
        const next = new Map(
          [...prev].filter(([, entry]) => now - entry.at < UNDO_MS),
        );
        return next.size === prev.size ? prev : next;
      });
    }, 500);
    return () => window.clearInterval(timer);
  }, [items]);

  const settle = useCallback(
    (key: string, info: { label: string; undoId: number | null }) => {
      let bucket = "";
      let index = -1;
      for (const [name, keys] of orders.current) {
        const at = keys.indexOf(key);
        if (at >= 0) {
          bucket = name;
          index = at;
          break;
        }
      }
      if (index < 0) return;
      const card = [
        ...document.querySelectorAll<HTMLElement>("[data-card-key]"),
      ].find((element) => element.dataset.cardKey === key);
      const height =
        card?.getBoundingClientRect().height || card?.offsetHeight || 0;
      setItems((prev) =>
        new Map(prev).set(key, {
          ...info,
          bucket,
          index,
          height,
          at: Date.now(),
        }),
      );
    },
    [],
  );
  /** Whether `key` is a card on screen that can settle in place. */
  const canSettle = useCallback(
    (key: string) =>
      [...orders.current.values()].some((keys) => keys.includes(key)),
    [],
  );
  const forget = useCallback(
    (key: string) =>
      setItems((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      }),
    [],
  );
  /** The bucket's cards in order, settled rows kept where their card was. */
  const arrange = (bucket: string, keys: readonly string[]): Entry[] => {
    const live = new Set(keys);
    const entries: Entry[] = keys.map((key, index) => ({
      kind: "active",
      key,
      index,
    }));
    const held = [...items]
      .filter(([key, entry]) => entry.bucket === bucket && !live.has(key))
      .sort((a, b) => a[1].index - b[1].index);
    for (const [key, entry] of held)
      entries.splice(Math.min(entry.index, entries.length), 0, {
        kind: "settled",
        key,
        settled: entry,
      });
    orders.current.set(
      bucket,
      entries.map((entry) => entry.key),
    );
    return entries;
  };
  return { settle, canSettle, forget, arrange };
}

/** The settled row: what happened, and its Undo right where the card was. */
export function SettledCard(props: {
  settled: Settled;
  onUndo: (undoId: number) => void;
}) {
  const { settled } = props;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 surface-panel-shell rounded-(--radius-panel) border border-dashed border-(--surface-panel-border) px-5 py-4 text-sm text-foreground-soft"
      data-settled-card
      role="status"
      style={settled.height ? { minHeight: `${settled.height}px` } : undefined}
    >
      <span className="inline-flex min-w-0 items-center gap-2 break-words">
        <Check aria-hidden className="size-4 shrink-0" />
        {settled.label}
      </span>
      {settled.undoId ? (
        <Button
          aria-label={`Undo: ${settled.label}`}
          onClick={() => props.onUndo(settled.undoId!)}
          size="sm"
          variant="ghost"
        >
          Undo
        </Button>
      ) : null}
    </div>
  );
}
