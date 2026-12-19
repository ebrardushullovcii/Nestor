import { expect, test } from "vitest";
import { resizedBounds } from "./popup-bounds";

const bounds = { x: -700, y: 40, width: 400, height: 500 };
const minimum = { width: 320, height: 280 };

test("inner edges move only their own side, including on a left display", () => {
  const drag = { dx: 34, dy: 45, minimum };
  expect(resizedBounds(bounds, "e", drag)).toEqual({ ...bounds, width: 434 });
  expect(resizedBounds(bounds, "s", drag)).toEqual({ ...bounds, height: 545 });
  expect(resizedBounds(bounds, "ne", drag)).toEqual({
    x: -700,
    y: 85,
    width: 434,
    height: 455,
  });
  expect(resizedBounds(bounds, "sw", drag)).toEqual({
    x: -666,
    y: 40,
    width: 366,
    height: 545,
  });
});

test("corners stop at the native minimum without moving the opposite corner", () => {
  expect(resizedBounds(bounds, "nw", { dx: 999, dy: 999, minimum })).toEqual({
    x: -620,
    y: 260,
    ...minimum,
  });
  expect(resizedBounds(bounds, "se", { dx: -999, dy: -999, minimum })).toEqual({
    x: -700,
    y: 40,
    ...minimum,
  });
});
