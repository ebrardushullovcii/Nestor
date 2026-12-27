import type { LiveTurn } from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

type Pane = RefObject<HTMLDivElement | null>;
const MARGIN = 8;
export const NEAR = 24;
/** Of the words people read here (`reading-text`): 1, unless they chose another. */
export const readingSize = () =>
  Number(document.documentElement.style.getPropertyValue("--reading-size")) ||
  1;
/** Room for about three lines of an answer. */
const answerRoom = () => 72 * readingSize();

const askedHeight = (item: Element) =>
  item.querySelector<HTMLElement>("[data-asked-by]")?.offsetHeight ?? 0;

/** What an answer needs to stay under its question at the top of the pane. */
const readingRoom = (item: Element) => askedHeight(item) + answerRoom();

/**
 * Where the pane rests: the newest question at the top. Its message is made at
 * least as tall as the pane, so it can be there before the answer has any length.
 * That height is the pane's own in CSS (`100%`), never one measured before: a
 * card that is gone for a moment makes the pane taller, and with too little
 * below, the browser would move it, which looks as if they had scrolled. And
 * not `100cqh`: Chromium can lay out a size container without its messages,
 * and then the pane stays empty.
 */
function restingPlace(pane: HTMLElement, id: string | undefined) {
  const item = id
    ? pane.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
    : null;
  if (!item) {
    const end = pane.scrollHeight - pane.clientHeight;
    return { end, target: end, offset: 0, resting: false };
  }
  const offset =
    item.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  // Too small for both: the answer is what they need to see.
  const start =
    readingRoom(item) > pane.clientHeight ? askedHeight(item) + MARGIN : 0;
  pane.style.setProperty("--rest", start - 2 * MARGIN + "px");
  const end = pane.scrollHeight - pane.clientHeight;
  const target = Math.min(offset + start + pane.scrollTop - MARGIN, end);
  return { end, target: Math.max(0, target), offset, resting: true };
}

/** What is below the pane of the answer in front of them: more of it, or only its buttons. */
function restOf(pane: HTMLElement, id: string | undefined) {
  const turn =
    id && pane.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(id)}"]`);
  if (!turn) return null;
  // While it is written, no line shows where the sign comes a moment later.
  // After that, only its buttons may be out of view.
  const written = turn.dataset.turnStatus !== "streaming";
  const spare = written ? MARGIN + NEAR : NEAR - SIGN;
  const { top, height, bottom } = pane.getBoundingClientRect();
  const own = turn.getBoundingClientRect();
  const over = own.bottom - bottom;
  if (own.top >= top + height / 2 || over <= Math.min(spare, 0)) return null;
  return over > spare ? "words" : "buttons";
}

/** Below that answer is a sign's place without covering a word of it. */
function hasSpare(pane: HTMLElement, id: string | undefined) {
  const turn = id && pane.querySelector(`[data-turn-id="${CSS.escape(id)}"]`);
  if (!turn) return false;
  const { bottom } = pane.getBoundingClientRect();
  return turn.getBoundingClientRect().bottom <= bottom - SIGN;
}

/** Its next part. The last lines stay, so the eye finds its place. */
export const readOn = (pane: HTMLElement | null) =>
  pane?.scrollBy({
    top: Math.max(pane.clientHeight - answerRoom(), answerRoom()),
  });

/**
 * Lines cut by an edge fade out; a question resting at the top keeps its box
 * sharp, and so does the last line of an answer with only its buttons below.
 */
function paintEdges(
  pane: HTMLElement,
  place: ReturnType<typeof restingPlace>,
  { id, behind }: { id: string | undefined; behind: boolean },
) {
  const rest = restOf(pane, id);
  const more = rest === "words";
  const sign = more || behind;
  const at = pane.scrollTop;
  const resting = place.resting && Math.abs(at - place.target) < 2;
  const top = at > MARGIN && !resting;
  const bottom = place.end - at > MARGIN;
  const fade = (cut: boolean, length = 20) => (cut ? length + "px" : "0px");
  pane.style.setProperty("--fade-top", fade(top));
  pane.style.setProperty("--fade-bottom", fade(bottom && !sign, rest ? 4 : 20));
  pane.style.setProperty("--below", sign ? roomForSign(pane) + "px" : "0px");
  // A mask takes a lot of graphics memory, also where it hides nothing.
  pane.toggleAttribute("data-fades", top || bottom || sign);
  return more;
}

interface Asked {
  /** They pressed for it, though it was coming by itself. */
  readonly pressed: boolean;
  /** The last question of their own. One that is still on its way can stand below it. */
  readonly own: string | undefined;
  /** An answer keeps its place when the other side asks meanwhile. */
  readonly keeps: (id: string) => boolean;
}

/** What moves the pane for this one, and what doesn't. */
function comes(
  newest: LiveTurn | undefined,
  { pressed }: Pick<Asked, "pressed">,
) {
  const alone = newest?.trigger === "detected_question" && !pressed;
  return {
    id: newest?.id,
    // They asked for it, so they want to see it.
    mine: !!newest && !alone,
    waits: alone && !!newest.update,
  };
}

const START = {
  following: true,
  /** Not moving for this one: they may be saying the answer before it. */
  held: false,
  atEnd: true,
  placed: 0,
  seen: "",
  /** The one that came while an answer kept its place. */
  beside: "",
  own: "",
  /** The newest one, and all that ever were. */
  last: "",
  had: [] as readonly string[],
};
type View = typeof START;

/** They moved, so nothing holds the pane any more. */
function release(view: View) {
  view.held = false;
  view.beside = "";
}

/** What they asked themselves is in front of them. */
const besideOwn = (view: View, id: string, keeps: Asked["keeps"]) =>
  view.seen !== id && keeps(view.seen);

/** Whether the pane goes to this one. */
function arrive(
  view: View,
  { id = "", mine, waits }: ReturnType<typeof comes>,
  keeps: Asked["keeps"],
) {
  // What came after it needed no answer, or stands above it now.
  const back = id !== view.last && view.had.includes(id);
  view.last = id;
  view.had = [...view.had, id];
  if (!mine) {
    if (besideOwn(view, id, keeps)) view.beside = id;
  } else if (!back) release(view);
  view.held = waits || (!!id && view.beside === id);
  if (!back && (mine || (view.atEnd && !view.held))) view.following = true;
}

/** Their own question, above one that was on its way before it. */
function restOnOwn(pane: HTMLElement | null, view: View, own: string) {
  if (!pane?.clientHeight) return;
  pane.scrollTop = restingPlace(pane, own).target;
  view.placed = pane.scrollTop;
  view.seen = own;
}

function recordMove(pane: HTMLElement, state: View, id: string | undefined) {
  if (Math.abs(pane.scrollTop - state.placed) <= 1) return;
  const { target, end } = restingPlace(pane, id);
  const away = Math.abs(pane.scrollTop - target);
  // The first small step away already counts; only coming back settles.
  state.following = away < NEAR && away < Math.abs(state.placed - target);
  release(state);
  state.placed = pane.scrollTop;
  state.atEnd = end - pane.scrollTop < NEAR;
  return true;
}

/**
 * Shows the start of the newest answer under its question and holds it there
 * while text streams in, so the reader never chases moving words. Someone who
 * scrolled away to read is left alone, and `behind` says there is a new answer.
 * So is an answer they may be reading out when more words came by themselves,
 * and the answer to what they asked
 * themselves when the other side asks meanwhile. `more`: the answer in front of
 * them goes on below the pane. `spare`: it ends well above the pane's end.
 */
export function useFollowNewest(
  list: Pane,
  newest: LiveTurn | undefined,
  { own = "", keeps, ...asked }: Asked,
) {
  const [behind, setBehind] = useState(false);
  const [more, setMore] = useState(false);
  const [spare, setSpare] = useState(false);
  const view = useRef({ ...START });
  const { id, mine, waits } = comes(newest, asked);

  const settle = useCallback(() => {
    const pane = list.current;
    // A hidden pane has no size; it settles when it is shown again.
    if (!pane?.clientHeight) return;
    const state = view.current;
    const place = restingPlace(pane, id);
    if (state.following && !state.held) {
      pane.scrollTop = place.target;
      state.placed = pane.scrollTop;
      state.seen = id ?? "";
      state.atEnd = place.end - pane.scrollTop < NEAR;
      setMore(paintEdges(pane, place, { id, behind: false }));
      setSpare(hasSpare(pane, id));
      return setBehind(false);
    }
    setSpare(hasSpare(pane, id));
    const below = place.offset > pane.clientHeight - NEAR * 2;
    // It has been in view only below the answer that keeps its place.
    if (!below && state.beside !== id) state.seen = id ?? "";
    const behind = below && state.seen !== id;
    setMore(paintEdges(pane, place, { id, behind }));
    setBehind(behind);
  }, [list, id]);

  useLayoutEffect(() => {
    const state = view.current;
    if (own !== state.own && own !== id && keeps(own))
      restOnOwn(list.current, state, own);
    state.own = own;
    arrive(state, { id, mine, waits }, keeps);
    settle();
  }, [list, id, mine, waits, own, settle]);
  // Its last line may be out of the sign's way now, with no change of size.
  useLayoutEffect(settle, [settle, newest?.status]);

  useEffect(() => {
    const pane = list.current;
    if (!pane) return;
    let size = "";
    const sized = () => {
      size = pane.clientWidth + "x" + pane.clientHeight;
      settle();
    };
    const moved = () => {
      const state = view.current;
      // A resized popup moves its own scroll place; nobody scrolled.
      if (size !== pane.clientWidth + "x" + pane.clientHeight) return sized();
      if (recordMove(pane, state, id)) settle();
    };
    const observer = new ResizeObserver(sized);
    observer.observe(pane);
    const messages = pane.firstElementChild;
    const watch = () => {
      for (const message of messages?.children ?? []) observer.observe(message);
    };
    watch();
    // A question that went by unanswered comes in without a newer one.
    const added = new MutationObserver(watch);
    if (messages) added.observe(messages, { childList: true });
    pane.addEventListener("scroll", moved, { passive: true });
    return () => {
      observer.disconnect();
      added.disconnect();
      pane.removeEventListener("scroll", moved);
    };
  }, [list, id, settle]);

  const catchUp = useCallback(() => {
    view.current.following = true;
    release(view.current);
    settle();
  }, [settle]);
  // A hidden window may not get a scroll event until it comes back.
  const moved = (pane: HTMLElement) => {
    if (recordMove(pane, view.current, id)) settle();
  };
  return { behind, catchUp, more, spare, moved };
}

/** Below the last line: "More", with air around it. */
const SIGN = 38;

/** How much of the pane's end stays empty for the sign, so that a whole line is the last. */
function roomForSign(pane: HTMLElement) {
  const edge = pane.getBoundingClientRect().bottom;
  const limit = edge - SIGN;
  const crosses = ({ top, bottom }: DOMRect) => top < limit && bottom > limit;
  const messages = pane.firstElementChild;
  let end = limit;
  // Looks only into what stands there: a long chat has thousands of texts.
  const texts = document.createTreeWalker(
    pane,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      // As tall as the pane, whatever stands in it.
      if (node === messages) return NodeFilter.FILTER_SKIP;
      const box = node.getBoundingClientRect();
      // A small picture or button is whole or not there, like a line. So is its frame.
      if (node.matches("img,button") && box.height < 2 * SIGN && crosses(box))
        end = Math.min(end, box.top - 2);
      return box.height && !crosses(box)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    },
  );
  const range = document.createRange();
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode);
    for (const line of range.getClientRects())
      if (crosses(line)) end = Math.min(end, line.top);
  }
  return edge - end;
}
