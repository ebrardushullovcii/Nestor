// Failure mode: agents reviewing screenshots reach for Python's PIL/numpy or
// ImageMagick to sample a pixel, zoom into a region, measure contrast or
// compare before/after. None of those exist on the owner's machines, so the
// first attempt fails and each agent improvises. These cases replay those
// jobs with only what the repo ships.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const mode = "media-tooling-missing";
const fixtures = path.join(import.meta.dirname, "..", "fixtures");
const before = path.join(fixtures, "screen-before.png"); // RGBA, blue band
const after = path.join(fixtures, "screen-after.png"); // RGB, red band

function img(context, args) {
  const tool = context.tool("scripts/agent/img.mjs");
  const result = context.run(context.node, [tool, ...args, "--json"]);
  assert.equal(result.status, 0, result.output.trim().slice(0, 200));
  return JSON.parse(result.stdout);
}

export default [
  {
    id: "img.size-and-pixel",
    mode,
    title: "read a screenshot's size and sample pixel colours without PIL",
    async run(context) {
      assert.deepEqual(
        (({ width, height }) => ({ width, height }))(
          img(context, ["info", before]),
        ),
        { width: 64, height: 48 },
      );
      const colours = img(context, [
        "pixel",
        before,
        "0,0",
        "10,10",
        "40,10",
        "20,36",
      ]);
      assert.deepEqual(
        colours.pixels.map((pixel) => pixel.hex),
        ["#ffffff", "#000000", "#777777", "#1a73e8"],
      );
      // The second fixture has no alpha channel and uses every PNG row filter.
      assert.equal(
        img(context, ["pixel", after, "20,36"]).pixels[0].hex,
        "#d93025",
      );

      // A file it cannot read fails in one line that says what to do.
      const jpeg = path.join(context.tmp("jpeg"), "shot.jpg");
      fs.writeFileSync(jpeg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
      const tool = context.tool("scripts/agent/img.mjs");
      const refused = context.run(context.node, [tool, "info", jpeg]);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /PNG/u);
      assert.doesNotMatch(
        refused.stderr,
        /\n\s+at /u,
        "no stack trace for a user error",
      );
    },
  },
  {
    id: "img.crop-and-zoom",
    mode,
    title: "cut a region out of a screenshot and enlarge it",
    async run(context) {
      const out = path.join(context.tmp("crop"), "grey.png");
      img(context, ["crop", before, "32,8,24,16", out, "--scale", "3"]);
      assert.equal(
        fs.readFileSync(out).subarray(1, 4).toString("latin1"),
        "PNG",
      );
      assert.deepEqual(
        (({ width, height }) => ({ width, height }))(
          img(context, ["info", out]),
        ),
        { width: 72, height: 48 },
      );
      const corners = img(context, ["pixel", out, "0,0", "71,47"]);
      assert.deepEqual(
        corners.pixels.map((pixel) => pixel.hex),
        ["#777777", "#777777"],
      );

      // A region that straddles an edge keeps both sides in the right place.
      const edge = path.join(context.tmp("crop"), "edge.png");
      img(context, ["crop", before, "4,4,8,8", edge]);
      const sides = img(context, ["pixel", edge, "0,0", "7,7"]);
      assert.deepEqual(
        sides.pixels.map((pixel) => pixel.hex),
        ["#ffffff", "#000000"],
      );
    },
  },
  {
    id: "img.contrast",
    mode,
    title: "measure the contrast between two points on a screenshot",
    async run(context) {
      const blackOnWhite = img(context, ["contrast", before, "10,10", "0,0"]);
      assert.equal(blackOnWhite.ratio, 21);
      const greyOnWhite = img(context, ["contrast", before, "40,10", "0,0"]);
      assert.ok(
        greyOnWhite.ratio > 4.4 && greyOnWhite.ratio < 4.6,
        `#777777 on white should be about 4.48, got ${greyOnWhite.ratio}`,
      );
    },
  },
  {
    id: "img.before-after-diff",
    mode,
    title: "find what changed between a before and an after screenshot",
    async run(context) {
      const out = path.join(context.tmp("diff"), "marked.png");
      const changed = img(context, ["diff", before, after, "--out", out]);
      assert.equal(
        img(context, ["pixel", out, "0,0"]).pixels[0].hex,
        "#ffffff",
      );
      assert.equal(changed.changedPixels, 48 * 12);
      assert.deepEqual(changed.box, { x: 8, y: 32, width: 48, height: 12 });
      const same = img(context, ["diff", before, before]);
      assert.equal(same.changedPixels, 0);
      assert.equal(same.box, null);
    },
  },
];
