import { describe, expect, it } from "vitest";
import {
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  type NeedsYouTask,
} from "@nestor/contracts";
import { distinctRoleLabels, eligibilityScopeLine } from "./triage-format";

const task = (
  continuation?: NeedsYouTask["eligibilityContinuation"],
  kind: "work_authorization" | "language" | "other" = "work_authorization",
) =>
  ({
    options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
    askReason: {
      kind: "no_source",
      detail: "Requirement.",
      eligibilityConflict: { kind, requirement: "Requirement." },
    },
    ...(continuation ? { eligibilityContinuation: continuation } : {}),
  }) as unknown as NeedsYouTask;

describe("eligibilityScopeLine", () => {
  it("names this job, later picks and the Settings path", () => {
    expect(eligibilityScopeLine(task())).toBe(
      "“Always” continues this job. Jobs you pick later with any residence, work-permit or language requirement you don’t meet continue too. Change it in Settings › Applying.",
    );
  });

  it("counts the waiting jobs of the same kind and those needing another step", () => {
    expect(
      eligibilityScopeLine(
        task({ applicationIds: [1, 2, 3], companies: ["Acme", "Globex"], ready: 2 }, "language"),
      ),
    ).toMatch(/^“Always” continues 3 waiting language jobs \(Acme, Globex; 1 needs another step\)\. /u);
    expect(
      eligibilityScopeLine(
        task({ applicationIds: [1, 2], companies: ["Acme"], ready: 2 }, "other"),
      ),
    ).toMatch(/^“Always” continues 2 waiting jobs \(Acme\)\. /u);
  });
});

describe("distinctRoleLabels", () => {
  it("never shows internal numbers and numbers only labels that read the same", () => {
    const labels = distinctRoleLabels([
      { id: 5, parts: ["Acme", "Engineer", "Remote"] },
      { id: 9, parts: ["Acme", "Engineer", "Remote"] },
      { id: 7, parts: ["Globex", "Designer", ""] },
    ]);
    expect([...labels.values()]).toEqual([
      "Acme · Engineer · Remote",
      "Acme · Engineer · Remote (2)",
      "Globex · Designer",
    ]);
  });
});
