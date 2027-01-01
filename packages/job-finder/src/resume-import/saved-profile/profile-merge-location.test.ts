import { describe, expect, test } from "vitest";

import { parseLocationParts } from "../profile-merge";

describe("parseLocationParts", () => {
  test.each([
    ["Portland, Oregon", "Portland", "Oregon", "United States"],
    ["New York, NY", "New York", "NY", "United States"],
    ["Cedar Park, TX 78613", "Cedar Park", "TX", "United States"],
    ["Austin, Texas 78701-1234", "Austin", "Texas", "United States"],
    ["Toronto, ON M5V 3L9", "Toronto", "ON", "Canada"],
    ["San Juan, Puerto Rico", "San Juan", "Puerto Rico", "United States"],
    ["Hagatna, Guam", "Hagatna", "Guam", "United States"],
    ["Toronto, Ontario", "Toronto", "Ontario", "Canada"],
  ])(
    "derives structured country only from a recognized administrative area: %s",
    (location, currentCity, currentRegion, currentCountry) => {
      expect(parseLocationParts(location)).toEqual({
        currentCity,
        currentRegion,
        currentCountry,
      });
    },
  );

  test.each([
    ["Copenhagen, Denmark", "Copenhagen", null, "Denmark"],
    ["Łódź, Poland", "Łódź", null, "Poland"],
    ["Dublin, Ireland", "Dublin", null, "Ireland"],
    ["São Paulo, Brazil", "São Paulo", null, "Brazil"],
  ])(
    "recognizes an explicitly written country name without dumping it into region: %s",
    (location, currentCity, currentRegion, currentCountry) => {
      expect(parseLocationParts(location)).toEqual({
        currentCity,
        currentRegion,
        currentCountry,
      });
    },
  );

  test.each([
    ["Tbilisi, Georgia", "Tbilisi", "Georgia"],
    ["Portland", "Portland", null],
    ["Springfield, Central", "Springfield", "Central"],
  ])(
    "does not fabricate a country from ambiguous free text: %s",
    (location, currentCity, currentRegion) => {
      expect(parseLocationParts(location)).toEqual({
        currentCity,
        currentRegion,
        currentCountry: null,
      });
    },
  );
});
