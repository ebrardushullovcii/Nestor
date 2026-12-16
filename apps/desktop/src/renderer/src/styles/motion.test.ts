import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const globalsCss = readFileSync(
  new URL("./globals.css", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

const keyframes = (name: string) =>
  globalsCss.slice(globalsCss.indexOf(`@keyframes ${name}`)).split(/\n}\n/)[0]!;
const reduced = globalsCss.slice(
  globalsCss.indexOf("@media (prefers-reduced-motion: reduce)"),
);

// Small motion on screens, panes, disclosures and presses: compositor-only,
// never blank, never more than 2 px off its place, and none of it under
// reduced motion.
describe("interface motion", () => {
  it.each(["route-enter", "route-enter-fade", "disclosure-reveal", "toast-enter"])(
    "%s moves by opacity and transform only, at most 2 px",
    (name) => {
      const block = keyframes(name);
      expect(block).toMatch(/opacity:/);
      expect(block).not.toMatch(
        /width|height|top|left|margin|padding|background/,
      );
      for (const [, px] of block.matchAll(/translateY\((-?\d+)px\)/g))
        expect(Math.abs(Number(px))).toBeLessThanOrEqual(2);
    },
  );

  it("starts a screen visible, never blank, in under 160 ms", () => {
    expect(keyframes("route-enter")).toMatch(/opacity: 0\.6;/);
    expect(globalsCss).toMatch(
      /> :not\(\[data-kept-route\]\) \{\s*animation: route-enter 140ms /,
    );
  });

  it("only fades a screen while a sheet over the assistant is fixed in it", () => {
    expect(globalsCss).toMatch(
      /:root\[data-reading-over-assistant\][^{]*\{\s*animation-name: route-enter-fade;/,
    );
  });

  it("drifts a toast at most 2 px, the way it came", () => {
    expect(globalsCss).toMatch(/\[data-toast\] \{\s*--toast-enter-y: 2px;\s*animation: toast-enter /);
    expect(globalsCss).toMatch(
      /\[data-toast\]\[data-toast-compact\] \{\s*--toast-enter-y: -2px;\s*\}/,
    );
  });

  it("grows a disclosure open with its content, clipped only while it grows", () => {
    expect(globalsCss).toMatch(
      /\[data-slot="disclosure"\]::details-content \{\s*interpolate-size: allow-keywords;\s*block-size: 0;\s*overflow: visible clip;\s*transition:\s*block-size var\(--duration-base\) ease-in-out/,
    );
    expect(globalsCss).toMatch(
      /\[data-slot="disclosure"\]\[open\]::details-content \{\s*block-size: auto;\s*overflow: visible;/,
    );
  });

  // While the thumb glides, the segments' own fill and outline do not fade:
  // the old one goes the frame the glide starts, the new one is whole the
  // frame it ends (no second thumb, no blank frame).
  it("lets only the labels' colour ease during a thumb hand-off", () => {
    expect(globalsCss).toMatch(
      /\[data-slot="segmented-control"\]\[data-thumb-handoff\]\s*> \[data-slot="segmented-control-segment"\] \{\s*transition-property: color;\s*\}/,
    );
  });

  it("turns all of it off under reduced motion", () => {
    // `animation: none`, not the 0.01ms catch-all: Chromium paints the first
    // frame of even a 0.01ms animation at its start (a dialog at 0 opacity).
    expect(reduced).toMatch(
      /\[data-job-finder-route-container\] > \*,\s*\[data-slot="disclosure"\]\[open\] > \[data-slot="disclosure-content"\],\s*\[data-dialog-motion\],\s*\[data-scrim-motion\],\s*\[data-toast\] \{\s*animation: none !important;/,
    );
    expect(reduced).toMatch(
      /\[data-slot="disclosure"\]::details-content \{\s*transition: none !important;/,
    );
    expect(reduced).toMatch(
      /\[data-slot="button"\]:active \{\s*scale: none !important;/,
    );
  });
});
