// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  fitWidthScale,
  forgetResumeZoom,
  previewTargetAt,
  ResumePaper,
  ResumePaperSkeleton,
  stepZoom,
} from "./resume-preview";

// jsdom has no layout; the desk reports this content box.
let deskWidth = 900;

beforeAll(() => {
  globalThis.ResizeObserver = class {
    constructor(
      private readonly callback: (
        entries: { contentRect: { width: number } }[],
      ) => void,
    ) {}
    observe() {
      this.callback([{ contentRect: { width: deskWidth } }]);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  deskWidth = 900;
  forgetResumeZoom();
});

const zoom = () =>
  document
    .querySelector("[data-resume-zoom]")
    ?.getAttribute("data-resume-zoom");

describe("resume zoom", () => {
  it("steps through the zoom ladder and stops at either end", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(0.69, 1)).toBe(0.75);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.5, -1)).toBe(0.5);
  });

  it("fits the page to the desk's width inside its 12 px padding", () => {
    expect(fitWidthScale(816 + 24)).toBe(1);
    expect(fitWidthScale(432)).toBeCloseTo(0.5);
    expect(fitWidthScale(100)).toBe(0.5);
  });

  it("opens at fit width with the page count, and zooms by button and key", () => {
    render(
      <ResumePaper html="<p>Jamie</p>" label="Tailored resume" pageCount={2} />,
    );

    // A long resume says where the reader is.
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(zoom()).toBe("fit");
    expect(
      screen
        .getByRole("button", { name: "Fit width" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    // A 900 px content box (inside the 12 px padding) over an 816 px page.
    expect(screen.getByText("110%")).toBeTruthy();

    // One current figure: the presets are words, the number is the zoom.
    expect(screen.queryByRole("button", { name: "100%" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actual size" }));
    expect(zoom()).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(zoom()).toBe("1.1");

    // The page is in the tab order and takes the zoom keys.
    const desk = screen.getByRole("region", {
      name: /^Tailored resume, 2 pages/,
    });
    expect(desk.tabIndex).toBe(0);
    fireEvent.keyDown(desk, { key: "-" });
    expect(zoom()).toBe("1");
    fireEvent.keyDown(desk, { key: "0" });
    expect(zoom()).toBe("fit");
    fireEvent.keyDown(desk, { key: "1" });
    expect(zoom()).toBe("1");
  });

  it("keeps the scrolled desk and zoom while the next document loads", () => {
    const { rerender } = render(
      <ResumePaper html="<p>Old</p>" pageCount={2} />,
    );
    const desk = screen.getByRole("region");
    desk.scrollTop = 1100;
    fireEvent.keyDown(desk, { key: "1" });
    fireEvent.scroll(desk);
    rerender(<ResumePaper html="<p>New</p>" pageCount={2} />);
    const [old, next] = document.querySelectorAll("iframe");
    expect(old?.style.visibility).toBe("visible");
    expect(next?.style.visibility).toBe("hidden");
    fireEvent.load(next!);
    expect(document.querySelector("iframe")).toBe(next);
    expect(next?.style.visibility).toBe("visible");
    expect(screen.getByRole("region")).toBe(desk);
    expect(desk.scrollTop).toBe(1100);
    expect(zoom()).toBe("1");
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
  });

  it("fits the full archived page into a narrow application record", () => {
    deskWidth = 350;
    render(
      <ResumePaper fitOnOpen pageCount={2}>
        <canvas />
      </ResumePaper>,
    );
    expect(zoom()).toBe("fit");
    expect(
      document.querySelector<HTMLElement>("[data-resume-paper]")?.style.width,
    ).toBe("350px");
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
  });

  it("opens a narrow desk at a readable 75%, not a fit width too small to read", () => {
    // 560 px of desk: fit width would be 69%, too small to read.
    deskWidth = 560;
    render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    expect(zoom()).toBe("0.75");
    expect(screen.getByText("75%")).toBeTruthy();
    // Fit width is still one press away, and stays chosen once pressed.
    fireEvent.click(screen.getByRole("button", { name: "Fit width" }));
    expect(zoom()).toBe("fit");
    expect(screen.getByText("69%")).toBeTruthy();
  });

  it("opens the next page at the person's own zoom, skeleton included", () => {
    const first = render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Actual size" }));
    first.unmount();
    // The next resume is written: its skeleton paper is the page's size.
    const writing = render(
      <ResumePaperSkeleton label="Writing the Tailored resume…" />,
    );
    const paper = document.querySelector<HTMLElement>(
      "[data-resume-paper-skeleton]",
    );
    expect(paper?.style.width).toBe("816px");
    writing.unmount();
    render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    expect(zoom()).toBe("1");
  });

  it("never opens the next page cropped by a zoom chosen on a wider desk", () => {
    // 150% chosen on a wide desk (fit 135%, one step in).
    deskWidth = 1100;
    const wide = render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(zoom()).toBe("1.5");
    wide.unmount();
    // A narrower desk (fit 110%): whole lines, at fit width.
    deskWidth = 900;
    const narrow = render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    expect(zoom()).toBe("fit");
    expect(screen.getByText("110%")).toBeTruthy();
    narrow.unmount();
    // The choice is still remembered where it fits.
    deskWidth = 1300;
    render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    expect(zoom()).toBe("1.5");
  });

  it("says which page is in the middle of the desk as it scrolls", () => {
    render(<ResumePaper html="<p>Jamie</p>" pageCount={2} />);
    const desk = document.querySelector<HTMLElement>("[data-resume-desk]")!;
    Object.defineProperty(desk, "clientHeight", {
      configurable: true,
      value: 400,
    });
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    // Fit width 110%: page 2 starts at 1056 × 1.1 = 1162 px.
    desk.scrollTop = 1100;
    fireEvent.scroll(desk);
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
    desk.scrollTop = 0;
    fireEvent.scroll(desk);
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
  });

  it("draws the skeleton paper where the loaded page lands, at its scale", () => {
    deskWidth = 612;
    render(<ResumePaperSkeleton label="Writing the Tailored resume…" />);
    const desk = document.querySelector<HTMLElement>("[data-resume-desk]");
    const paper = document.querySelector<HTMLElement>(
      "[data-resume-paper-skeleton]",
    );
    // The loaded page's desk padding, and fit width (612 / 816 = 75%).
    expect(desk?.style.padding).toBe("12px");
    expect(paper?.style.width).toBe("612px");
  });

  it("keeps reading keys on the page, away from the list's keys", () => {
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => heard.push(event.key);
    window.addEventListener("keydown", listen);
    render(<ResumePaper html="<p>Jamie</p>" pageCount={3} />);
    const desk = screen.getByRole("region", { name: /^Resume, 3 pages/ });
    for (const key of ["ArrowDown", "ArrowUp", "PageDown", " ", "End"])
      fireEvent.keyDown(desk, { key });
    fireEvent.keyDown(desk, { key: "j" });
    window.removeEventListener("keydown", listen);
    // J still moves the list; arrows, Page and Space scroll the page.
    expect(heard).toEqual(["j"]);
  });

  it("puts the paper on the desk without the document's own canvas", () => {
    render(
      <ResumePaper
        html="<html><head></head><body class='preview-body'></body></html>"
        pageCount={1}
      />,
    );
    const frame = document.querySelector("iframe");
    expect(frame?.getAttribute("srcdoc")).toContain(
      "html,body.preview-body{background:transparent!important}",
    );
    // The frame never scrolls itself: the wheel over the paper scrolls the desk.
    expect(frame?.getAttribute("srcdoc")).toContain(
      "html,body{overflow:hidden!important}",
    );
    expect(screen.getByText("1 page")).toBeTruthy();
  });
});

/**
 * jsdom draws no srcdoc, so each test writes the renderer's preview markup
 * into the frame's document and fires the load the browser would.
 */
function loadFrame(markup: string) {
  const frame = document.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  doc.body.innerHTML = markup;
  fireEvent.load(frame);
  return { frame, doc };
}

const PAGE = `
  <header><h1 data-resume-target-id="identity:fullName" role="button" tabindex="0">Jamie Rivera</h1></header>
  <section data-resume-section-id="roles" role="button" tabindex="0">
    <h2>Experience</h2>
    <article class="entry-block" data-resume-section-id="roles" data-resume-entry-id="lead" role="button" tabindex="0">
      <h4><span data-resume-section-id="roles" data-resume-entry-id="lead" data-resume-target-id="entry:roles:lead:title" role="button" tabindex="0">Lead <em>analyst</em></span></h4>
      <ul><li data-resume-section-id="roles" data-resume-entry-id="lead" data-resume-target-id="entry:roles:lead:bullet:b1" role="button" tabindex="0">Shipped <a href="https://example.test/">the tool</a></li></ul>
    </article>
  </section>`;

describe("click a line on the page to edit it", () => {
  it("reports the exact field under the click, from a nested node, and an entry's title for the entry itself", () => {
    const onSelectTarget = vi.fn();
    render(
      <ResumePaper
        html="<p>Jamie</p>"
        onSelectTarget={onSelectTarget}
        pageCount={1}
      />,
    );
    const { doc } = loadFrame(PAGE);
    fireEvent.click(doc.querySelector("em")!);
    expect(onSelectTarget).toHaveBeenLastCalledWith({
      targetId: "entry:roles:lead:title",
      sectionId: "roles",
      entryId: "lead",
    });
    fireEvent.click(doc.querySelector("h1")!);
    expect(onSelectTarget).toHaveBeenLastCalledWith({
      targetId: "identity:fullName",
      sectionId: null,
      entryId: null,
    });
    fireEvent.click(doc.querySelector("article")!);
    expect(onSelectTarget).toHaveBeenLastCalledWith({
      targetId: "entry:roles:lead:title",
      sectionId: "roles",
      entryId: "lead",
    });
    fireEvent.click(doc.querySelector("h2")!);
    expect(onSelectTarget).toHaveBeenLastCalledWith({
      targetId: null,
      sectionId: "roles",
      entryId: null,
    });
    expect(onSelectTarget).toHaveBeenCalledTimes(4);
    // The paper says it can be clicked, and the frame takes the pointer.
    expect(screen.getByText("Click any line to edit it")).toBeTruthy();
    expect(document.querySelector("iframe")!.className).not.toContain(
      "pointer-events-none",
    );
  });

  it("keeps focus on the screen and never follows a link in the resume", () => {
    const onSelectTarget = vi.fn();
    render(
      <ResumePaper
        html="<p>Jamie</p>"
        label="Tailored resume"
        onSelectTarget={onSelectTarget}
        pageCount={1}
      />,
    );
    const { doc } = loadFrame(PAGE);
    const link = doc.querySelector("a")!;
    const down = new (doc.defaultView!.MouseEvent)("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    // The page region keeps focus, so its keys (and ⌘Enter) stay with the screen.
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: /^Tailored resume/ }),
    );
    const click = new (doc.defaultView!.MouseEvent)("click", {
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(onSelectTarget).toHaveBeenCalledWith({
      targetId: "entry:roles:lead:bullet:b1",
      sectionId: "roles",
      entryId: "lead",
    });
  });

  it("outlines the field being edited, and follows the selection as it moves", () => {
    const ui = (selectedTargetId: string | null) => (
      <ResumePaper
        html="<p>Jamie</p>"
        onSelectTarget={() => undefined}
        pageCount={1}
        selectedTargetId={selectedTargetId}
      />
    );
    const { rerender } = render(ui("entry:roles:lead:title"));
    const { doc } = loadFrame(PAGE);
    const selected = () =>
      [...doc.querySelectorAll<HTMLElement>("[data-resume-selected]")].map(
        (node) => node.dataset.resumeTargetId,
      );
    expect(selected()).toEqual(["entry:roles:lead:title"]);
    rerender(ui("entry:roles:lead:bullet:b1"));
    expect(selected()).toEqual(["entry:roles:lead:bullet:b1"]);
    rerender(ui(null));
    expect(selected()).toEqual([]);
  });

  it("stays a still picture where nothing can be edited", () => {
    render(<ResumePaper html="<p>Jamie</p>" pageCount={1} />);
    const { doc } = loadFrame(PAGE);
    expect(document.querySelector("iframe")!.className).toContain(
      "pointer-events-none",
    );
    expect(screen.queryByText("Click any line to edit it")).toBeNull();
    const click = new (doc.defaultView!.MouseEvent)("click", {
      bubbles: true,
      cancelable: true,
    });
    doc.querySelector("a")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it("finds nothing to edit outside the marked parts", () => {
    const doc = document.implementation.createHTMLDocument("");
    doc.body.innerHTML = "<p>Plain</p>";
    expect(previewTargetAt(doc.querySelector("p"))).toBeNull();
    expect(previewTargetAt(null)).toBeNull();
  });
});
