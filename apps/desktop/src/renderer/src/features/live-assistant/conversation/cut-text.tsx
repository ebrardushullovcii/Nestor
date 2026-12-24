import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { cn } from "@renderer/lib/utils";

/** As many whole lines as fit, once the rest of its card has its place. */
function fit(box: HTMLElement, height: number) {
  const card = box.closest<HTMLElement>("[data-asked-by]");
  const rest = card ? card.offsetHeight - box.offsetHeight : 0;
  const line = parseFloat(getComputedStyle(box).lineHeight);
  const lines = Math.max(1, Math.floor((height - rest) / line));
  box.style.maxHeight = lines * line + "px";
}

/**
 * Where the last word that fits ends, from the left. Null when all of it fits.
 * Checked again as the words or the room change. `height` is what the whole card
 * may take, in px; without it the box has its own.
 */
export function useCut(shown: string, height?: number) {
  const words = useRef<HTMLSpanElement>(null);
  const [end, setEnd] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = words.current;
    const box = node?.parentElement;
    if (!node || !box) return;
    const measure = () => {
      if (height !== undefined) fit(box, height);
      const { left, bottom } = box.getBoundingClientRect();
      if (node.offsetHeight <= box.clientHeight + 2) return setEnd(null);
      const lines = [...node.getClientRects()];
      const last = lines.findLast((line) => line.bottom <= bottom + 2);
      setEnd(last ? last.right - left : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(box);
    // A picture or a problem in the card leaves less for the words.
    const card = box.closest("[data-asked-by]");
    if (card && height !== undefined) observer.observe(card);
    return () => observer.disconnect();
  }, [shown, height]);
  return { words, end };
}

/** Text that keeps its beginning and is cut after a whole word, once its height ends. */
export function CutText(props: {
  words: RefObject<HTMLSpanElement | null>;
  /** From `useCut`, or null to show no "…". */
  end: number | null;
  text: string;
  /** Has the height. */
  className: string;
}) {
  const { words, end, text, className } = props;
  return (
    <span
      className={cn(
        // Always room for the "…", so nothing moves when it comes.
        "relative block min-w-0 flex-1 pr-[1em] text-left whitespace-pre-line",
        className,
      )}
    >
      <span ref={words}>{text}</span>
      {end === null ? null : (
        <span aria-hidden className="absolute bottom-0" style={{ left: end }}>
          …
        </span>
      )}
    </span>
  );
}

/** One line of it. The whole text has to be a tooltip or a press away. */
export function OneLine(props: { text: string; className?: string }) {
  const { text } = props;
  const cut = useCut(text);
  return (
    <CutText
      {...cut}
      text={text}
      className={cn("max-h-[1lh] overflow-hidden", props.className)}
    />
  );
}
