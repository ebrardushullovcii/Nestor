#!/usr/bin/env node
// Look closely at a screenshot without Python's PIL, numpy or ImageMagick,
// none of which are installed on the machines this repo is developed on.
// Pure Node, no dependencies, so it also runs before `pnpm install`.

import fs from "node:fs";
import { decodePng, encodePng, ImageError } from "./lib/png.mjs";

const usage = `Usage: node scripts/agent/img.mjs <command> ... [--json]

  info <file.png>                         size and pixel format
  pixel <file.png> <x,y> [<x,y> ...]      colour at each point
  crop <file.png> <x,y,w,h> <out.png> [--scale N]
                                          cut a region out, enlarged N times (1-16)
  contrast <file.png> <x,y> <x,y>         WCAG contrast ratio between two points
  diff <a.png> <b.png> [--tolerance N] [--out <diff.png>]
                                          how many pixels differ, and where

Coordinates are in image pixels from the top left. A screenshot taken at 2x
has twice the CSS size, so multiply CSS positions by the scale first.

Reads PNG only. For other inputs, make a PNG first:
  a frame of a video   ffmpeg -ss 2 -i clip.mp4 -frames:v 1 frame.png
  a JPEG or WebP       sips -s format png in.jpg --out out.png   (macOS)
  a PDF page           pdftoppm -png -r 100 -f 1 -l 1 file.pdf page
`;

function fail(message) {
  console.error(`img: ${message}`);
  process.exit(2);
}

function load(file) {
  if (!file) fail("no file given. Run with --help for the commands.");
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    fail(`cannot read ${file} (${error.code ?? error.message}).`);
  }
  try {
    return decodePng(bytes);
  } catch (error) {
    if (error instanceof ImageError) fail(`${file}: ${error.message}`);
    fail(`${file}: the PNG could not be decoded (${error.message}).`);
  }
}

function numbers(text, count, what) {
  const parts = String(text ?? "")
    .split(",")
    .map((part) => Number(part.trim()));
  if (parts.length !== count || parts.some((part) => !Number.isInteger(part))) {
    fail(
      `expected ${what} as ${count} whole numbers separated by commas, got "${text ?? ""}".`,
    );
  }
  return parts;
}

function colourAt(image, x, y) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) {
    fail(
      `point ${x},${y} is outside the ${image.width}x${image.height} image.`,
    );
  }
  const at = (y * image.width + x) * 4;
  const [r, g, b, a] = image.data.subarray(at, at + 4);
  const hex = `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  return { x, y, hex, r, g, b, a };
}

function luminance({ r, g, b }) {
  const linear = (value) => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

const commands = {
  info([file]) {
    const image = load(file);
    return {
      result: {
        file,
        width: image.width,
        height: image.height,
        format: image.format,
      },
      text: `${image.width}x${image.height} ${image.format}`,
    };
  },

  pixel([file, ...points]) {
    const image = load(file);
    if (points.length === 0) fail("give at least one point as x,y.");
    const pixels = points.map((point) =>
      colourAt(image, ...numbers(point, 2, "a point")),
    );
    return {
      result: { file, pixels },
      text: pixels
        .map(
          (pixel) =>
            `${pixel.x},${pixel.y}  ${pixel.hex}  rgb(${pixel.r}, ${pixel.g}, ${pixel.b})` +
            (pixel.a === 255 ? "" : `  alpha ${pixel.a}`),
        )
        .join("\n"),
    };
  },

  crop([file, region, out], flags) {
    const image = load(file);
    const [x, y, width, height] = numbers(region, 4, "a region x,y,w,h");
    if (!out) fail("give the output file after the region.");
    const scale = flags.scale === undefined ? 1 : Number(flags.scale);
    if (!Number.isInteger(scale) || scale < 1 || scale > 16) {
      fail("--scale must be a whole number from 1 to 16.");
    }
    if (
      width < 1 ||
      height < 1 ||
      x < 0 ||
      y < 0 ||
      x + width > image.width ||
      y + height > image.height
    ) {
      fail(
        `region ${region} does not fit inside the ${image.width}x${image.height} image.`,
      );
    }
    const target = {
      width: width * scale,
      height: height * scale,
      data: new Uint8Array(width * scale * height * scale * 4),
    };
    for (let row = 0; row < target.height; row += 1) {
      const sourceRow = y + Math.floor(row / scale);
      for (let column = 0; column < target.width; column += 1) {
        const from =
          (sourceRow * image.width + x + Math.floor(column / scale)) * 4;
        target.data.set(
          image.data.subarray(from, from + 4),
          (row * target.width + column) * 4,
        );
      }
    }
    fs.writeFileSync(out, encodePng(target));
    return {
      result: { file, out, width: target.width, height: target.height, scale },
      text: `wrote ${out} (${target.width}x${target.height})`,
    };
  },

  contrast([file, first, second]) {
    const image = load(file);
    const a = colourAt(image, ...numbers(first, 2, "the first point"));
    const b = colourAt(image, ...numbers(second, 2, "the second point"));
    const [lighter, darker] = [luminance(a), luminance(b)].sort(
      (x, y) => y - x,
    );
    const ratio = Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
    return {
      result: { file, ratio, colours: [a.hex, b.hex] },
      text:
        `${ratio.toFixed(2)}:1  ${a.hex} against ${b.hex}\n` +
        "WCAG AA needs 4.5:1 for body text and 3:1 for large text and control outlines.",
    };
  },

  diff([firstFile, secondFile], flags) {
    const first = load(firstFile);
    const second = load(secondFile);
    if (first.width !== second.width || first.height !== second.height) {
      fail(
        `the images differ in size (${first.width}x${first.height} and ${second.width}x${second.height}); crop them to the same region first.`,
      );
    }
    const tolerance =
      flags.tolerance === undefined ? 0 : Number(flags.tolerance);
    if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255) {
      fail("--tolerance must be a whole number from 0 to 255.");
    }
    let changedPixels = 0;
    let left = first.width;
    let top = first.height;
    let right = -1;
    let bottom = -1;
    const marked = flags.out ? new Uint8Array(first.data.length) : null;
    for (let y = 0; y < first.height; y += 1) {
      for (let x = 0; x < first.width; x += 1) {
        const at = (y * first.width + x) * 4;
        const changed = [0, 1, 2].some(
          (channel) =>
            Math.abs(first.data[at + channel] - second.data[at + channel]) >
            tolerance,
        );
        if (changed) {
          changedPixels += 1;
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x);
          bottom = Math.max(bottom, y);
        }
        if (marked) {
          // Changed pixels in red on a faded copy of the first image.
          const grey = Math.round(
            (first.data[at] + first.data[at + 1] + first.data[at + 2]) / 3 / 2 +
              128,
          );
          marked.set(changed ? [255, 0, 0, 255] : [grey, grey, grey, 255], at);
        }
      }
    }
    const box =
      changedPixels === 0
        ? null
        : {
            x: left,
            y: top,
            width: right - left + 1,
            height: bottom - top + 1,
          };
    if (marked) {
      fs.writeFileSync(
        flags.out,
        encodePng({ width: first.width, height: first.height, data: marked }),
      );
    }
    const share = (changedPixels / (first.width * first.height)) * 100;
    return {
      result: {
        changedPixels,
        percent: Math.round(share * 100) / 100,
        box,
        out: flags.out ?? null,
      },
      text:
        changedPixels === 0
          ? "identical"
          : `${changedPixels} pixels differ (${share.toFixed(2)}%), inside ${box.x},${box.y} ${box.width}x${box.height}` +
            (flags.out ? `\nwrote ${flags.out}` : ""),
    };
  },
};

const positional = [];
const flags = {};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  if (argument === "--help" || argument === "-h") {
    console.log(usage);
    process.exit(0);
  } else if (argument === "--json") flags.json = true;
  else if (["--scale", "--tolerance", "--out"].includes(argument)) {
    flags[argument.slice(2)] = argv[(index += 1)];
  } else if (argument.startsWith("--"))
    fail(`unknown option ${argument}. Run with --help.`);
  else positional.push(argument);
}

const [name, ...rest] = positional;
if (!name) {
  console.error(usage);
  process.exit(2);
}
if (!Object.hasOwn(commands, name))
  fail(`unknown command "${name}". Run with --help.`);
const { result, text } = commands[name](rest, flags);
console.log(flags.json ? JSON.stringify(result, null, 2) : text);
