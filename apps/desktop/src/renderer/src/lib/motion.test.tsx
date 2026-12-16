// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  animateOut,
  DETAIL_SWITCH_FROM,
  glideSegmentThumb,
  useDetailSwitchMotion,
  useListMoveMotion,
} from "./motion";

function List(props: { ids: readonly string[] }) {
  const ref = useRef<HTMLUListElement | null>(null);
  useListMoveMotion(ref, props.ids);
  return (
    <ul ref={ref}>
      {props.ids.map((id) => (
        <li key={id}>
          <button data-collection-item-id={id} type="button">
            {id}
          </button>
        </li>
      ))}
    </ul>
  );
}

const animate = vi.fn();
function setReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({ matches: reduce }),
  );
}
function animatedRows() {
  return (animate.mock.contexts as Element[]).map((element) =>
    element.tagName === "UL" ? "list" : element.textContent,
  );
}

describe("useListMoveMotion", () => {
  beforeEach(() => {
    animate.mockClear();
    Element.prototype.animate = animate as unknown as Element["animate"];
    setReducedMotion(false);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("slides the rows under a decided row up by one slot each", () => {
    const { rerender } = render(<List ids={["a", "b", "c", "d"]} />);
    expect(animate).not.toHaveBeenCalled();

    rerender(<List ids={["a", "c", "d"]} />);

    expect(animatedRows()).toEqual(["c", "d"]);
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: "translateY(100%)" },
      { transform: "none" },
    ]);
  });

  test("fades a row that comes back and slides the rows under it down", () => {
    const { rerender } = render(<List ids={["a", "c", "d"]} />);

    rerender(<List ids={["a", "b", "c", "d"]} />);

    expect(animatedRows()).toEqual(["b", "c", "d"]);
    expect(animate.mock.calls[1]?.[0]).toEqual([
      { transform: "translateY(-100%)" },
      { transform: "none" },
    ]);
  });

  test("fades the whole list in when the page changes", () => {
    const first = Array.from({ length: 10 }, (_, index) => `p1-${index}`);
    const second = Array.from({ length: 10 }, (_, index) => `p2-${index}`);
    const { rerender } = render(<List ids={first} />);

    rerender(<List ids={second} />);

    expect(animatedRows()).toEqual(["list"]);
  });

  test("does nothing when the person asks for reduced motion", () => {
    setReducedMotion(true);
    const { rerender } = render(<List ids={["a", "b", "c"]} />);

    rerender(<List ids={["a", "c"]} />);

    expect(animate).not.toHaveBeenCalled();
  });
});

function Detail(props: { id: number | null }) {
  const ref = useRef<HTMLElement | null>(null);
  useDetailSwitchMotion(ref, props.id);
  return <section ref={ref}>{props.id}</section>;
}

describe("useDetailSwitchMotion", () => {
  beforeEach(() => {
    animate.mockClear();
    Element.prototype.animate = animate as unknown as Element["animate"];
    setReducedMotion(false);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("draws the first job at once and settles the next one in", () => {
    const { rerender } = render(<Detail id={1} />);
    expect(animate).not.toHaveBeenCalled();

    rerender(<Detail id={1} />);
    expect(animate).not.toHaveBeenCalled();

    rerender(<Detail id={2} />);
    expect(animate).toHaveBeenCalledTimes(1);
    // Never blank, never more than 2 px off its place.
    expect(animate.mock.calls[0]?.[0]).toEqual([
      DETAIL_SWITCH_FROM,
      { opacity: 1, transform: "none" },
    ]);
    expect(DETAIL_SWITCH_FROM.opacity).toBeGreaterThanOrEqual(0.6);
    expect(DETAIL_SWITCH_FROM.transform).toBe("translateY(2px)");
    expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 140 });
  });

  test("stays still under reduced motion", () => {
    setReducedMotion(true);
    const { rerender } = render(<Detail id={1} />);
    rerender(<Detail id={2} />);
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("glideSegmentThumb", () => {
  function segments() {
    document.body.innerHTML =
      '<div><button data-a></button><button data-b></button></div>';
    const [a, b] = [...document.querySelectorAll("button")] as HTMLElement[];
    for (const [element, left, width] of [
      [a, 4, 60],
      [b, 70, 90],
    ] as const) {
      Object.defineProperty(element, "offsetLeft", { value: left });
      Object.defineProperty(element, "offsetWidth", { value: width });
    }
    return { a: a!, b: b! };
  }
  let finish: (() => void) | undefined;
  beforeEach(() => {
    animate.mockReset();
    animate.mockImplementation(() => ({
      addEventListener: (type: string, listener: () => void) => {
        if (type === "finish") finish = listener;
      },
      cancel: vi.fn(),
    }));
    Element.prototype.animate = animate as unknown as Element["animate"];
    setReducedMotion(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  test("moves the new thumb from the old segment's box by transform", () => {
    const { a, b } = segments();
    glideSegmentThumb(a, b);
    expect(b.hasAttribute("data-thumb-glide")).toBe(true);
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: `translateX(-66px) scaleX(${60 / 90})` },
      { transform: "none" },
    ]);
    expect(animate.mock.calls[0]?.[1]).toMatchObject({
      duration: 160,
      pseudoElement: "::before",
    });
    finish?.();
    expect(b.hasAttribute("data-thumb-glide")).toBe(false);
  });

  test("a choice made mid-glide moves the one thumb on, never two", () => {
    const { a, b } = segments();
    glideSegmentThumb(a, b);
    const first = animate.mock.results[0]?.value as { cancel: () => void };
    // Back to the first segment while the thumb is still on its way.
    glideSegmentThumb(b, a);
    expect(first.cancel).toHaveBeenCalledTimes(1);
    expect(b.hasAttribute("data-thumb-glide")).toBe(false);
    expect(a.hasAttribute("data-thumb-glide")).toBe(true);
  });

  test("holds the segments' own fill still from the glide's start to its end", () => {
    const { a, b } = segments();
    const track = a.parentElement!;
    // A fade the choice's class change already started on the old segment
    // jumps to its end; its label's colour keeps easing.
    const fill = { transitionProperty: "background-color", finish: vi.fn() };
    const words = { transitionProperty: "color", finish: vi.fn() };
    a.getAnimations = (() => [fill, words]) as unknown as Element["getAnimations"];
    glideSegmentThumb(a, b);
    expect(track.hasAttribute("data-thumb-handoff")).toBe(true);
    expect(fill.finish).toHaveBeenCalledTimes(1);
    expect(words.finish).not.toHaveBeenCalled();
    finish?.();
    expect(track.hasAttribute("data-thumb-handoff")).toBe(false);
  });

  test("keeps the hand-off through a choice made mid-glide until the last glide ends", () => {
    const { a, b } = segments();
    const track = a.parentElement!;
    const listeners: Record<string, () => void>[] = [];
    animate.mockImplementation(() => {
      const own: Record<string, () => void> = {};
      listeners.push(own);
      return {
        addEventListener: (type: string, listener: () => void) => {
          own[type] = listener;
        },
        cancel: vi.fn(() => own.cancel?.()),
      };
    });
    glideSegmentThumb(a, b);
    glideSegmentThumb(b, a);
    expect(track.hasAttribute("data-thumb-handoff")).toBe(true);
    listeners[1]?.finish?.();
    expect(track.hasAttribute("data-thumb-handoff")).toBe(false);
  });

  test("does nothing under reduced motion or without an old segment", () => {
    const { a, b } = segments();
    glideSegmentThumb(undefined, b);
    setReducedMotion(true);
    glideSegmentThumb(a, b);
    expect(animate).not.toHaveBeenCalled();
    expect(b.hasAttribute("data-thumb-glide")).toBe(false);
    expect(b.parentElement?.hasAttribute("data-thumb-handoff")).toBe(false);
  });
});

describe("animateOut", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("goes at once under reduced motion", () => {
    setReducedMotion(true);
    const done = vi.fn();
    animateOut(document.createElement("div"), { opacity: 0 }, 120, done);
    expect(done).toHaveBeenCalledTimes(1);
  });

  test("goes once, no later than its own length", () => {
    vi.useFakeTimers();
    setReducedMotion(false);
    const element = document.createElement("div");
    let finish: (() => void) | undefined;
    element.animate = vi.fn(() => ({
      addEventListener: (type: string, listener: () => void) => {
        if (type === "finish") finish = listener;
      },
    })) as unknown as Element["animate"];
    const done = vi.fn();
    animateOut(element, { opacity: 0 }, 120, done);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(160);
    expect(done).toHaveBeenCalledTimes(1);
    finish?.();
    expect(done).toHaveBeenCalledTimes(1);
  });
});
