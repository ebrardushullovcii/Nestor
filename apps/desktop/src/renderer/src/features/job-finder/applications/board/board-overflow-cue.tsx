import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

/**
 * A right-edge fade over the board while more columns sit past the visible
 * edge, so the last column reads as "scroll for more" instead of clipped.
 * It never takes pointer events and disappears at the scroll end.
 */
export function BoardOverflowCue() {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent) return undefined;
    let board: HTMLElement | null = null;
    const measure = () => {
      if (!board) return;
      setMore(board.scrollLeft + board.clientWidth < board.scrollWidth - 1);
    };
    const resize = new ResizeObserver(measure);
    const attach = () => {
      const next = parent.querySelector<HTMLElement>(
        '[role="region"][aria-label="Applications by stage"]',
      );
      if (next === board) return;
      board?.removeEventListener("scroll", measure);
      if (board) resize.unobserve(board);
      board = next;
      if (board) {
        board.addEventListener("scroll", measure, { passive: true });
        resize.observe(board);
      }
      measure();
      if (!board) setMore(false);
    };
    // Columns page in and the board swaps for its empty state; follow both.
    const mutations = new MutationObserver(() => {
      attach();
      measure();
    });
    mutations.observe(parent, { childList: true, subtree: true });
    attach();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      board?.removeEventListener("scroll", measure);
    };
  }, []);
  return (
    <div
      aria-hidden
      // Solid behind the chevron, so no half-readable words show around it,
      // then wide enough that a clipped column fades out before its cut edge.
      className={`pointer-events-none absolute inset-y-0 right-0 flex w-24 items-center justify-end bg-linear-to-l from-background from-50% to-transparent pr-2 text-foreground-muted transition-opacity duration-(--duration-fast) ${more ? "opacity-100" : "opacity-0"}`}
      data-board-overflow-cue={more || undefined}
      ref={ref}
    >
      <span className="inline-flex size-8 items-center justify-center rounded-full border border-(--control-border) bg-(--surface-panel)/95 text-foreground shadow-xs">
        <ChevronRight className="size-4" />
      </span>
    </div>
  );
}
