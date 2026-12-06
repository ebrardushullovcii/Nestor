import { describe, expect, test } from "vitest";
import {
  evaluateMonolithRatchet,
  isProductionSourceFile,
  parseNumstat,
} from "./check-structure.mjs";

describe("check-structure monolith anti-ratchet", () => {
  test("fails when an existing production file > 2000 lines grows by > +100 net lines without extracting a module", () => {
    const result = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set<string>(),
      getBaseLineCount: () => 3700,
    });

    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      path: "packages/browser-agent/src/apply/apply-agent.ts",
      baseLines: 3700,
      netDelta: 120,
    });
  });

  test("passes when a new production module is extracted in the same package", () => {
    const result = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 140,
          deleted: 20,
          netDelta: 120,
        },
      ],
      addedFiles: new Set([
        "packages/browser-agent/src/apply/apply-upload-policy.ts",
      ]),
      getBaseLineCount: () => 3700,
    });

    expect(result.violations).toHaveLength(0);
    expect(result.excusedByExtraction).toHaveLength(1);
  });

  test("ignores <= +100 net growth, files <= 2000 base lines, and test files", () => {
    const result = evaluateMonolithRatchet({
      diffEntries: [
        {
          path: "packages/browser-agent/src/apply/apply-agent.ts",
          added: 100,
          deleted: 0,
          netDelta: 100,
        },
        {
          path: "packages/job-finder/src/job-search/pipeline.ts",
          added: 250,
          deleted: 10,
          netDelta: 240,
        },
        {
          path: "packages/browser-agent/src/apply/apply-agent.test.ts",
          added: 300,
          deleted: 0,
          netDelta: 300,
        },
      ],
      addedFiles: new Set<string>(),
      getBaseLineCount: (filePath: string) =>
        filePath.endsWith("pipeline.ts") ? 1450 : 3700,
    });

    expect(result.violations).toHaveLength(0);
    expect(
      isProductionSourceFile(
        "packages/browser-agent/src/apply/apply-agent.test.ts",
      ),
    ).toBe(false);
    expect(
      isProductionSourceFile("packages/browser-agent/src/apply/apply-agent.ts"),
    ).toBe(true);
  });

  test("parses git diff --numstat cleanly and skips binary rows", () => {
    const parsed = parseNumstat(
      "12\t4\tpackages/job-finder/src/job-search/fit-queue.ts\n-\t-\tassets/logo.png\n",
    );
    expect(parsed).toEqual([
      {
        path: "packages/job-finder/src/job-search/fit-queue.ts",
        added: 12,
        deleted: 4,
        netDelta: 8,
      },
    ]);
  });
});
