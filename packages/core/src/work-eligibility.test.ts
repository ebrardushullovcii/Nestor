import { expect, test } from "vitest";
import { candidateZoneOffsets } from "./work-eligibility";

test("home offsets are dated, including both seasons and non-hour offsets", () => {
  expect(candidateZoneOffsets("America/Chicago", "2026-12-14")).toEqual({
    candidateOffsetsAtUtcNoon: {
      "2026-12-14": "GMT-06:00",
      "2026-01-15": "GMT-06:00",
      "2026-07-15": "GMT-05:00",
    },
  });
  expect(
    candidateZoneOffsets("Asia/Kathmandu", "2025-12-31T23:30:00-05:00")
      .candidateOffsetsAtUtcNoon,
  ).toMatchObject({ "2026-01-01": "GMT+05:45" });
});

test("an unknown or informal zone never becomes the machine's zone", () => {
  for (const zone of [null, undefined, " ", "CET (UTC+1)", "Bad/Zone"]) {
    expect(candidateZoneOffsets(zone, "2026-12-14")).toEqual({});
  }
  expect(candidateZoneOffsets("America/Chicago", "invalid")).toEqual({});
});
