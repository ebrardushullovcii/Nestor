import { expect, test } from "vitest";
import { emptyFitReason } from "./empty-fit";

test("a board location does not tell us whether work permission is missing", () => {
  expect(
    emptyFitReason(
      {
        total: 60,
        checking: 0,
        limits: [
          { kind: "eligibility_unconfirmed", countries: ["DE"], count: 60 },
        ],
        workCountries: [],
      },
      65,
    ),
  ).toEqual({
    eligibility: false,
    unconfirmed: true,
    detail: "60 saved jobs score below 65. Eligibility unclear (60)",
  });
});

test("mixed limits keep unresolved cases separate, even for the same country", () => {
  expect(
    emptyFitReason(
      {
        total: 60,
        checking: 0,
        limits: [
          { kind: "eligibility", countries: ["DE"], count: 30 },
          { kind: "eligibility_unconfirmed", countries: ["DE"], count: 14 },
          { kind: "role", countries: [], count: 10 },
          { kind: "eligibility_unconfirmed", countries: [], count: 4 },
        ],
        workCountries: ["Germany"],
      },
      65,
    ),
  ).toEqual({
    eligibility: true,
    unconfirmed: true,
    detail:
      "60 saved jobs score below 65. Eligibility conflict (30) · eligibility unclear (18) · role (10)",
  });
});

test("a score with no stated limitation does not get an invented explanation", () => {
  expect(emptyFitReason({ total: 1, checking: 0, limits: [] }, 85)).toEqual({
    eligibility: false,
    unconfirmed: false,
    detail: "1 saved job scores below 85.",
  });
});

test("surfaces unscored saved jobs when the filtered list is empty", () => {
  expect(emptyFitReason({ total: 0, checking: 4, limits: [] }, 65)).toEqual({
    eligibility: false,
    unconfirmed: false,
    detail: "4 saved jobs haven’t been scored yet.",
  });
  expect(emptyFitReason({ total: 2, checking: 3, limits: [] }, 65)).toEqual({
    eligibility: false,
    unconfirmed: false,
    detail: "2 saved jobs score below 65. · 3 still unscored",
  });
});
