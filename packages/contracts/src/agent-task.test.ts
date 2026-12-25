import { describe, expect, test } from "vitest";

import { AgentTaskProgressSchema } from "./agent-task";

describe("agent task contracts", () => {
  test("keeps progress semantic instead of exposing a fixed step budget", () => {
    const progress = AgentTaskProgressSchema.parse({
      phase: "source_check",
      message: "12 of 40 sources checked",
      completedUnits: 12,
      totalUnits: 40,
      distinctResults: 18,
      validationIssuesRemaining: 0,
      elapsedMs: 1_200,
      updatedAt: "2026-08-12T12:00:00.000Z",
    });

    expect(progress).not.toHaveProperty("stepCount");
  });
});
