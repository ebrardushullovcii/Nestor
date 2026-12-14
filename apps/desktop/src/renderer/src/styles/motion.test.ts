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
  it.each(["route-enter", "route-enter-fade", "disclosure-reveal"])(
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

  it("turns all of it off under reduced motion", () => {
    expect(reduced).toMatch(
      /\[data-job-finder-route-container\] > \*,\s*\[data-slot="disclosure"\]\[open\] > \[data-slot="disclosure-content"\] \{\s*animation: none !important;/,
    );
    expect(reduced).toMatch(
      /\[data-slot="button"\]:active \{\s*scale: none !important;/,
    );
  });
});
