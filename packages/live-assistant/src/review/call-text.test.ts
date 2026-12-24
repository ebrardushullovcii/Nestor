import { describe, expect, test } from "vitest";
import { fitTexts, splitCall, type CallRow } from "./call-text";

const row = (speaker: CallRow["speaker"], n: number): CallRow => ({
  speaker,
  text: speaker + n + "x".repeat(8),
});

describe("a call too long for one request", () => {
  test("loses no line, and keeps a question with its reply", () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row(i % 3 ? "me" : "them", i),
    );
    const parts = splitCall(rows, 100);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flat()).toEqual(rows);
    for (const [first] of parts) expect(first?.speaker).toBe("them");
  });

  test("shortens only the longest text beside it", () => {
    const fitted = fitTexts({ cv: "c".repeat(20), file: "f".repeat(500) }, 100);
    expect(fitted.cv).toHaveLength(20);
    expect(fitted.file).toMatch(/^f{80}\n\(The rest was cut off\.\)$/u);
  });
});
