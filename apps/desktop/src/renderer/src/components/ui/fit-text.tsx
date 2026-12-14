import { memo, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@renderer/lib/cn";

/**
 * Shared ResizeObserver across all FitText instances so 50+ list rows use one
 * observer instead of allocating 100 separate observers.
 */
const resizeListeners = new WeakMap<Element, Set<() => void>>();
const observedWidths = new WeakMap<Element, number>();
const activeResizeListeners = new Set<() => void>();
let sharedResizeObserver: ResizeObserver | null = null;
let sharedResizeObserverCtor: typeof ResizeObserver | undefined;

function observeElementResize(element: Element, listener: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  // Tests stub global ResizeObserver per test; recreate if the constructor changed.
  if (!sharedResizeObserver || sharedResizeObserverCtor !== ResizeObserver) {
    sharedResizeObserverCtor = ResizeObserver;
    sharedResizeObserver = new ResizeObserver((entries) => {
      const invoked = new Set<() => void>();
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (entry.contentRect && typeof entry.contentRect.width === "number") {
            observedWidths.set(entry.target, entry.contentRect.width);
          }
          const set = resizeListeners.get(entry.target);
          if (!set) continue;
          for (const fn of set) invoked.add(fn);
        }
      } else {
        // Test mocks occasionally invoke the ResizeObserver callback without
        // an entries array; notify all active listeners in that case.
        for (const fn of activeResizeListeners) invoked.add(fn);
      }
      for (const fn of invoked) fn();
    });
  }
  let set = resizeListeners.get(element);
  if (!set) {
    set = new Set();
    resizeListeners.set(element, set);
    sharedResizeObserver.observe(element);
  }
  set.add(listener);
  activeResizeListeners.add(listener);
  const observer = sharedResizeObserver;
  return () => {
    activeResizeListeners.delete(listener);
    const current = resizeListeners.get(element);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      resizeListeners.delete(element);
      observedWidths.delete(element);
      observer.unobserve?.(element);
    }
  };
}

let cachedMeasureCtx: CanvasRenderingContext2D | null | undefined;
function getCanvasMeasureContext(): CanvasRenderingContext2D | null {
  if (cachedMeasureCtx !== undefined) return cachedMeasureCtx;
  if (
    typeof document === "undefined" ||
    (typeof navigator !== "undefined" && /\bjsdom\b/iu.test(navigator.userAgent))
  ) {
    cachedMeasureCtx = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    // Verify real font measurement works (jsdom returns null or 0).
    if (!ctx) {
      cachedMeasureCtx = null;
      return null;
    }
    ctx.font = "13px sans-serif";
    const sample = ctx.measureText("M").width;
    cachedMeasureCtx = sample > 0 ? ctx : null;
  } catch {
    cachedMeasureCtx = null;
  }
  return cachedMeasureCtx;
}

const fontByClassCache = new Map<string, string>();
let lastRootFontSize = "";
const widthCache = new Map<string, number>();
const WIDTH_CACHE_MAX = 4000;
const lastRoomByFn = new WeakMap<object, number>();
const lastRoomByClass = new Map<string, number>();

function syncRootFontCache(): void {
  const rootSize = document.documentElement.style.fontSize;
  if (rootSize !== lastRootFontSize) {
    lastRootFontSize = rootSize;
    fontByClassCache.clear();
    widthCache.clear();
    lastRoomByClass.clear();
  }
}

function readFontForElement(el: HTMLElement, className: string | undefined): string {
  syncRootFontCache();
  const cacheKey = className ?? "";
  const cached = fontByClassCache.get(cacheKey);
  if (cached) return cached;
  const style = getComputedStyle(el);
  const font =
    style.font ||
    `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  fontByClassCache.set(cacheKey, font);
  return font;
}

function pickCandidateIndex(
  ctx: CanvasRenderingContext2D,
  font: string,
  list: readonly string[],
  room: number,
): number {
  const limit = Math.floor(room) - 1;
  for (let i = 0; i < list.length; i += 1) {
    if (measureCandidateWidth(ctx, font, list[i]!) <= limit) {
      return i;
    }
  }
  return list.length;
}

function measureCandidateWidth(
  ctx: CanvasRenderingContext2D,
  font: string,
  text: string,
): number {
  const key = `${font}\0${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;
  if (ctx.font !== font) ctx.font = font;
  const width = Math.ceil(ctx.measureText(text).width);
  if (widthCache.size >= WIDTH_CACHE_MAX) {
    // Evict oldest half in O(n) only every 4,000 unique strings.
    let drop = WIDTH_CACHE_MAX / 2;
    for (const oldKey of widthCache.keys()) {
      widthCache.delete(oldKey);
      if (--drop <= 0) break;
    }
  }
  widthCache.set(key, width);
  return width;
}

export function observedElementWidth(
  el: Element | null | undefined,
): number {
  if (!el) return 0;
  return (
    observedWidths.get(el) ?? (el instanceof HTMLElement ? el.clientWidth : 0)
  );
}

const boxClassCache = new Map<string, string>();
const DEFAULT_FIT_BOX_CLASS = "relative block overflow-hidden min-w-0 flex-1";
function getFitBoxClassName(boxClassName: string | undefined): string {
  if (!boxClassName) return DEFAULT_FIT_BOX_CLASS;
  let merged = boxClassCache.get(boxClassName);
  if (merged === undefined) {
    merged = cn("relative block overflow-hidden", boxClassName);
    if (boxClassCache.size < 64) boxClassCache.set(boxClassName, merged);
  }
  return merged;
}

const lineClassCache = new Map<string, string>();
const DEFAULT_FIT_LINE_CLASS = "block whitespace-nowrap";
function getFitLineClassName(className: string | undefined): string {
  if (!className) return DEFAULT_FIT_LINE_CLASS;
  let merged = lineClassCache.get(className);
  if (merged === undefined) {
    merged = cn("block whitespace-nowrap", className);
    if (lineClassCache.size < 64) lineClassCache.set(className, merged);
  }
  return merged;
}

/**
 * Estimates the remaining horizontal room for a flex sibling next to a
 * half-line `FitText` (e.g. a row's fit reason beside its employer/location),
 * so newly mounted scrolled rows pick the right candidate on initial render
 * instead of triggering a second React render and layout inside ResizeObserver.
 */
export function estimateRemainingFitRoom(
  siblingRoomFn: (box: HTMLElement) => number,
  siblingCandidates: readonly string[],
  className: string | undefined,
  separatorPaddingPx = 8,
): number | undefined {
  const ctx = getCanvasMeasureContext();
  if (!ctx) return undefined;
  syncRootFontCache();
  const font = fontByClassCache.get(className ?? "");
  const halfRoom = lastRoomByFn.get(siblingRoomFn);
  if (!font || !halfRoom || halfRoom <= 0) return undefined;
  const idx = pickCandidateIndex(ctx, font, siblingCandidates, halfRoom);
  const chosen = siblingCandidates[idx];
  const siblingWidth = chosen
    ? Math.min(halfRoom, measureCandidateWidth(ctx, font, chosen))
    : 0;
  const sepWidth = measureCandidateWidth(ctx, font, "·") + separatorPaddingPx;
  return Math.max(0, halfRoom * 2 - siblingWidth - sepWidth);
}

/**
 * A line that is shown whole or in shorter words, never cut mid-word ("Last
 * sea…"): the first of `candidates` (longest first) that fits the room on
 * one line. When even the shortest does not fit, the line is empty and the
 * box carries `data-fit-none` (a button around it can hide itself); the
 * full text stays its tooltip and its accessible text, so nothing is lost
 * to a screen reader. Spans only, so it fits inside a row's button.
 */
export const FitText = memo(function FitText(props: {
  candidates: readonly string[];
  /** Keep essential text visible when no candidate fits the preferred room.
   * The box can use data-fit-overflow to take more space in that case. */
  keepShortest?: boolean;
  /** The words' type: size, colour. */
  className?: string;
  /** The box's own sizing in its row; `min-w-0 flex-1` by default. */
  boxClassName?: string;
  /**
   * The room the line may take, when that is not the box's own width (a
   * box sized to its words, capped at half the line). It must not depend on
   * the line's own width, or each choice would change the room it is
   * measured against.
   */
  room?: (box: HTMLElement) => number;
  /**
   * Optional initial room hint (px) used only on mount before ResizeObserver
   * reports the element's real width.
   */
  initialRoom?: (() => number | undefined) | undefined;
  /**
   * The elements whose size changes the room, watched as well as the box;
   * with `room`, the box's parent and grandparent by default.
   */
  watch?: (box: HTMLElement) => readonly (Element | null | undefined)[];
  /** The tooltip; the full text by default. Null for none. */
  title?: string | null;
  /** Extra props for the visible line (role, aria-live, data attributes). */
  lineProps?: React.HTMLAttributes<HTMLSpanElement> &
    Record<`data-${string}`, string | boolean | undefined>;
}) {
  const { candidates } = props;
  const useCanvas = getCanvasMeasureContext() !== null;
  const boxRef = useRef<HTMLSpanElement>(null);
  const lineRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const roomRef = useRef(props.room);
  roomRef.current = props.room;
  const watchRef = useRef(props.watch);
  watchRef.current = props.watch;
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;
  const classNameRef = useRef(props.className);
  classNameRef.current = props.className;
  const [shown, setShown] = useState(() => {
    const ctx = getCanvasMeasureContext();
    if (!ctx) return 0;
    syncRootFontCache();
    const font = fontByClassCache.get(props.className ?? "");
    const roomHint =
      props.initialRoom?.() ??
      (props.room
        ? lastRoomByFn.get(props.room)
        : lastRoomByClass.get(props.className ?? ""));
    if (!font || !roomHint || roomHint <= 0) return 0;
    return pickCandidateIndex(ctx, font, candidates, roomHint);
  });
  const key = candidates.join("\u0000");

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const ctx = getCanvasMeasureContext();
    const pick = () => {
      const room = roomRef.current
        ? roomRef.current(box)
        : (observedWidths.get(box) ?? box.clientWidth);
      // jsdom and a hidden box measure nothing: keep the line as it is (the
      // full text until a real measure). Resetting here would let a room
      // that collapses with its line bring the full text back in a loop.
      if (room <= 0) return;
      const list = candidatesRef.current;
      let next: number;
      if (ctx && lineRef.current) {
        const font = readFontForElement(lineRef.current, classNameRef.current);
        if (roomRef.current) lastRoomByFn.set(roomRef.current, room);
        else lastRoomByClass.set(classNameRef.current ?? "", room);
        next = pickCandidateIndex(ctx, font, list, room);
      } else {
        const limit = Math.floor(room) - 1;
        const measure = measureRef.current;
        if (!measure) return;
        const widths = [...measure.children].map(
          (child) => (child as HTMLElement).scrollWidth,
        );
        // Nothing measured (a hidden line): no choice to make yet.
        if (widths.every((width) => width === 0)) return;
        const fits = widths.findIndex((width) => width <= limit);
        next = fits === -1 ? list.length : fits;
      }
      setShown((previous) => (previous === next ? previous : next));
    };
    // In a real browser with ResizeObserver, let the shared observer invoke
    // `pick` once right after layout (before paint) in a single batched pass
    // across all rows instead of forcing N interleaved Read->Write layouts on
    // mount. Keep synchronous `pick()` when ResizeObserver is absent or when
    // using the DOM-measuring fallback (jsdom).
    if (typeof ResizeObserver === "undefined") {
      pick();
      return undefined;
    }
    if (!ctx) pick();
    const cleanups: (() => void)[] = [observeElementResize(box, pick)];
    // A box sized by its words measures its room elsewhere: watch the boxes
    // the row resizes.
    if (roomRef.current) {
      const watched = watchRef.current
        ? watchRef.current(box)
        : [box.parentElement, box.parentElement?.parentElement];
      for (const element of watched) {
        if (element) cleanups.push(observeElementResize(element, pick));
      }
    }
    return () => {
      for (const stop of cleanups) stop();
    };
    // `key` stands for the candidates' words.
  }, [key]);
  const full = candidates[0] ?? "";
  const overflow = props.keepShortest && candidates[shown] === undefined;
  const text = overflow ? candidates.at(-1) : candidates[shown];
  return (
    <span
      className={getFitBoxClassName(props.boxClassName)}
      data-fit-none={text === undefined ? "" : undefined}
      data-fit-overflow={overflow ? "" : undefined}
      ref={boxRef}
    >
      {useCanvas ? null : (
        <span
          aria-hidden="true"
          // Each candidate at its own width (a grid column would stretch them
          // all to the longest).
          className="invisible absolute top-0 left-0 flex w-max flex-col items-start"
          ref={measureRef}
        >
          {/* Measured through generated content, so the words are on the
              page once (find in page, tests and copy see only the line). */}
          {candidates.map((candidate) => (
            <span
              className={cn(
                "whitespace-nowrap after:content-[attr(data-text)]",
                props.className,
              )}
              data-text={candidate}
              key={candidate}
            />
          ))}
        </span>
      )}
      <span
        {...props.lineProps}
        className={getFitLineClassName(props.className)}
        ref={lineRef}
        {...(props.title === null ? {} : { title: props.title ?? full })}
      >
        {text ?? <span className="sr-only">{full}</span>}
      </span>
    </span>
  );
});

/** Words that open a qualifying phrase: a reason may end before one, whole. */
const PHRASE_OPENERS =
  /^(than|but|because|since|while|with|without|for|across|on|in|at|from|compared|via)$/iu;
/** Words a cut line must not end on ("than…", "your…" say nothing). */
const WEAK_ENDINGS =
  /^(a|an|the|and|or|of|to|your|their|its|than|but|with|for|on|in|at|from|by|as|is|are|you|we|they|it)$/iu;

/**
 * Shorter forms of a sentence for {@link FitText}, in order of preference:
 * the whole text, its first clause (to the first ";" or sentence end), then
 * that clause ended whole before a qualifying phrase ("Fewer frontend
 * duties than you want" is "Fewer frontend duties", never "Fewer frontend
 * duties than…"), then, shorter than any whole phrase, the clause cut a
 * word at a time down to two words, marked "…", never ending on a word that
 * says nothing by itself.
 */
export function shorterWords(text: string): string[] {
  const lines = [text];
  const clause = text.split(/;\s|\.\s/u)[0]!.replace(/[.;,\s]+$/u, "");
  if (clause && clause !== text) lines.push(clause);
  const words = clause.split(/\s+/u);
  let shortestWhole = words.length;
  for (let count = words.length - 1; count >= 2; count -= 1)
    if (PHRASE_OPENERS.test(words[count]!)) {
      lines.push(
        words
          .slice(0, count)
          .join(" ")
          .replace(/[,;:·-]+$/u, ""),
      );
      shortestWhole = count;
    }
  for (let count = shortestWhole - 1; count >= 2; count -= 1) {
    const last = words[count - 1]!.replace(/[,;:·-]+$/u, "");
    if (WEAK_ENDINGS.test(last)) continue;
    lines.push(
      `${words
        .slice(0, count)
        .join(" ")
        .replace(/[,;:·-]+$/u, "")}…`,
    );
  }
  return [...new Set(lines)];
}

/** A sentence cut a word at a time down to two words, each marked "…". */
function cutWithEllipsis(text: string): string[] {
  const words = text.replace(/[.;,\s]+$/u, "").split(/\s+/u);
  const lines: string[] = [];
  for (let count = words.length - 1; count >= 2; count -= 1) {
    const last = words[count - 1]!.replace(/[,;:·-]+$/u, "");
    if (WEAK_ENDINGS.test(last)) continue;
    lines.push(
      `${words
        .slice(0, count)
        .join(" ")
        .replace(/[,;:·-]+$/u, "")}…`,
    );
  }
  return lines;
}

/**
 * A fit reason's lines for {@link FitText}: the whole reason, then its
 * short form the fit step wrote ("Less frontend than you want"), then that
 * short form cut with "…". With no short form (older rows) the whole reason
 * is cut with "…". A clause is never dropped and shown as if it were the
 * whole reason: "Fewer frontend duties" lost what it was compared with.
 */
export function reasonLines(text: string, short?: string | null): string[] {
  const shortText = short?.trim();
  const base = shortText && shortText !== text ? shortText : null;
  return [
    ...new Set([
      text,
      ...(base ? [base] : []),
      ...cutWithEllipsis(base ?? text),
    ]),
  ];
}
