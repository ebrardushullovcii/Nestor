import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { cn } from "@renderer/lib/utils";

/** Between the words and the button that follows them, beside or below, in px. */
const GAP = 8;
/** The shortest line that still reads well, in the size of its letters. */
const SHORTEST = 6;

interface Place {
  readonly width: number;
  /** The lines it takes there, and how many of them there is room for. */
  readonly lines: number;
  readonly fits: number;
  /** Too narrow for its longest word, or for more than one word a line. */
  readonly narrow: boolean;
}
const shown = ({ lines, fits }: Place) => Math.min(lines, fits);
const whole = (place: Place) => place.lines <= place.fits;

/** Beside its words, unless that makes the question more than one line longer. */
function standsBeside(beside: Place, below: Place) {
  if (beside.width <= 0 || beside.narrow) return false;
  if (whole(beside) && beside.lines <= below.lines + 1) return true;
  if (whole(beside) || whole(below)) return !whole(below);
  return shown(beside) * beside.width >= shown(below) * below.width;
}

/** What stands around the words: their card, their row in it, what holds them there, and the button. */
function partsAround(box: HTMLElement) {
  const card = box.closest<HTMLElement>("[data-asked-by]");
  const row = box.closest<HTMLElement>("[data-words]");
  const holder = row?.firstElementChild;
  if (!card || !row || !(holder instanceof HTMLElement)) return null;
  // Always measured from the same state, or the two places would take turns.
  row.toggleAttribute("data-beside", false);
  // In a row: a label over the words, and beside them the sign that it opens.
  const label =
    holder === box ? 0 : box.parentElement!.offsetHeight - box.offsetHeight;
  const signs = holder.offsetWidth - box.offsetWidth;
  const button = row.querySelector<HTMLElement>("[data-answer]");
  const wide = button?.querySelector<HTMLElement>("[data-wide]");
  // A picture beside it, or its edit field, takes the whole width.
  const alone = !wide?.offsetWidth;
  return { card, row, labelled: holder === box, label, signs, button, alone };
}

/**
 * Puts the button beside or below the words, and shows as many whole lines as
 * fit in the height the card may take. `data-beside` on their row says where.
 */
function fit(box: HTMLElement, words: HTMLElement, height: number) {
  const parts = partsAround(box);
  if (!parts) return;
  const { card, row, button, label, signs } = parts;
  const { lineHeight, fontSize } = getComputedStyle(box);
  const line = parseFloat(lineHeight);
  const size = parseFloat(fontSize);
  const free = height - (card.offsetHeight - row.offsetHeight) - label;
  const place = (room: number, taken: number): Place => {
    const width = room - signs;
    box.style.width = width + "px";
    return {
      width,
      lines: words.getClientRects().length,
      fits: Math.floor((free - taken) / line),
      narrow:
        width < SHORTEST * size ||
        [...words.getClientRects()].some((rect) => rect.width > width),
    };
  };
  // How much taller the button is than a line, on each side: they have one middle.
  const level = button && parts.labelled ? (button.offsetHeight - line) / 2 : 0;
  const full = row.clientWidth;
  const below = place(full, button ? button.offsetHeight + GAP : 0);
  const beside =
    button &&
    parts.alone &&
    place(full - button.offsetWidth - GAP, 2 * Math.max(0, level));
  const goes = !!beside && standsBeside(beside, below);
  const taken = goes ? beside : below;
  row.toggleAttribute("data-beside", goes);
  row.style.setProperty("--level", level + "px");
  box.style.width = "";
  box.style.maxHeight = whole(taken)
    ? ""
    : Math.max(1, taken.fits) * line + "px";
}

/**
 * How much of the words shows. Checked again as they or the room change.
 * `height` is what the whole card may take, in px; without it the box has its
 * own.
 */
export function useCut(text: string, height?: number) {
  const words = useRef<HTMLSpanElement>(null);
  /** Where the last word that fits ends, from the left. Null when all of it fits. */
  const [end, setEnd] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = words.current;
    const box = node?.parentElement;
    if (!node || !box) return;
    const measure = () => {
      if (height !== undefined) fit(box, node, height);
      const { left, bottom } = box.getBoundingClientRect();
      const last = [...node.getClientRects()].findLast(
        (line) => line.bottom <= bottom + 2,
      );
      const all = node.offsetHeight <= box.clientHeight + 2;
      setEnd(all ? null : last ? last.right - left : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(box);
    // A picture or a problem in the card leaves less for the words.
    const card = box.closest("[data-asked-by]");
    if (card && height !== undefined) observer.observe(card);
    return () => observer.disconnect();
  }, [text, height]);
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
  const { words, end } = useCut(text);
  return (
    <CutText
      words={words}
      end={end}
      text={text}
      className={cn("max-h-[1lh] overflow-hidden", props.className)}
    />
  );
}
