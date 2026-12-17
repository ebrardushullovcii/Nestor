import type { ApplicationAfterPressObservation } from "@nestor/contracts";
import { expect, test } from "vitest";
import { retainAfterPressObservations } from "./response-text";

const read = (
  tool: ApplicationAfterPressObservation["tool"],
  pageText: string,
): ApplicationAfterPressObservation => ({
  tool,
  requests: [],
  headings: [],
  sendControlPresent: null,
  pageText,
});

test("keeps every press read and every later page read that shows something new, however many", () => {
  const press = read("submit_application", "Submitting your application");
  // Twelve distinct statuses: an older 8-read cap dropped the middle ones.
  const reads = Array.from({ length: 12 }, (_, i) =>
    read("observe", `Processing step ${i}`),
  );
  const continuation = read("click", "Verify your application");
  const kept = retainAfterPressObservations([
    press,
    ...reads.slice(0, 6),
    continuation,
    ...reads.slice(6),
  ]);
  expect(kept[0]).toBe(press);
  expect(kept).toContain(continuation);
  expect(kept.filter((entry) => entry.tool === "observe")).toEqual(reads);
});

test("a confirmation shown only between repeated waiting reads is never dropped", () => {
  const waiting = () => read("observe", "Please wait while we process");
  const confirmation = read(
    "observe",
    "Thank you! Your application for Platform Engineer was received.",
  );
  const kept = retainAfterPressObservations([
    read("submit_application", "Submitting"),
    ...Array.from({ length: 10 }, waiting),
    confirmation,
    ...Array.from({ length: 10 }, waiting),
  ]);
  expect(kept).toContain(confirmation);
  // An unchanged spinner read repeated back to back adds nothing.
  expect(kept.map((entry) => entry.pageText)).toEqual([
    "Submitting",
    "Please wait while we process",
    "Thank you! Your application for Platform Engineer was received.",
    "Please wait while we process",
  ]);
});

test("a later read whose requests or errors changed is kept even with the same page text", () => {
  const first = read("observe", "Application form");
  const withError = {
    ...read("observe", "Application form"),
    validationErrors: ["Email is required"],
  };
  expect(retainAfterPressObservations([first, withError])).toEqual([
    first,
    withError,
  ]);
});

test("leaves a short afterPress list unchanged", () => {
  const entries = [
    read("submit_application", "Application scheduled"),
    read("observe", "Applied"),
  ];
  expect(retainAfterPressObservations(entries)).toEqual(entries);
});
