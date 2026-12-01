import { describe, expect, test } from "vitest";

import {
  deduplicateInstructionLines,
  normalizeInstructionLine,
} from "./source-instruction-filtering";

describe("source instruction filtering", () => {
  test("scrubs literal 404 routes while preserving valid route templates", () => {
    expect(
      normalizeInstructionLine(
        "Direct path guesses like https://example.com/404 are broken and should be ignored.",
      ),
    ).toBe("Direct path guesses like that route are broken and should be ignored.");
    expect(
      normalizeInstructionLine(
        "SEO list routes are stable and repeatable: /at/{company}/{slug}, /jobs/for/{skill}, /jobs/:id.",
      ),
    ).toBe(
      "SEO list routes are stable and repeatable: /at/{company}/{slug}, /jobs/for/{skill}, /jobs/:id.",
    );
    expect(
      normalizeInstructionLine(
        "Detail routes follow https://board.example/at/{company}/{slug} consistently.",
      ),
    ).toBe(
      "Detail routes follow https://board.example/at/{company}/{slug} consistently.",
    );
  });

  test("deduplicates near-duplicate instruction lines without mutating meaning", () => {
    expect(
      deduplicateInstructionLines([
        "SEO list routes are stable: /jobs/for/{skill}.",
        "  seo list routes are stable: /jobs/for/{skill}  ",
        "Filter note: Location dropdown updates results inline.",
        "Location dropdown updates results inline",
      ]),
    ).toEqual([
      "SEO list routes are stable: /jobs/for/{skill}.",
      "Location dropdown updates results inline.",
    ]);
  });
});
