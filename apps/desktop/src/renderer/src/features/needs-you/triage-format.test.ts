import { describe, expect, it } from "vitest";
import {
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  type NeedsYouTask,
} from "@nestor/contracts";
import {
  DAY_MS,
  briefText,
  distinctRoleLabels,
  eligibilityScopeLine,
  isOlderItem,
  stillNeedsLines,
  waitingBadge,
} from "./triage-format";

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

describe("waitingBadge", () => {
  const roles = [
    { id: 1, company: "Acme", title: "Engineer" },
    { id: 2, company: "Globex", title: "Designer" },
    { id: 3, company: "Initech", title: "Analyst" },
  ];
  const question = (id: number) => ({
    id,
    kind: "question" as const,
    prompt: `Question ${id}`,
  });
  it("says how close co-blocked roles are instead of a bare 0", () => {
    const one = stillNeedsLines(
      [{ applicationId: 1, items: [question(9)] }],
      roles,
    );
    expect(waitingBadge(1, 0, one)).toBe(
      "1 application waits · 1 more answer after this",
    );
    const many = stillNeedsLines(
      [
        { applicationId: 1, items: [question(9)] },
        { applicationId: 2, items: [question(9), question(10)] },
      ],
      roles,
    );
    expect(waitingBadge(2, 0, many)).toBe(
      "2 applications wait · 1–2 more answers each after this",
    );
    expect(waitingBadge(3, 1, many)).toBe(
      "Continues 1 of 3 · others need 1–2 more answers each",
    );
  });
  it("calls a sign-in or upload a step, not an answer", () => {
    const lines = stillNeedsLines(
      [{ applicationId: 1, items: [{ id: 4, kind: "sign_in", prompt: "" }] }],
      roles,
    );
    expect(waitingBadge(2, 1, lines)).toBe(
      "Continues 1 of 2 · 1 other needs 1 more step",
    );
  });
  it("keeps the plain count when the answer continues everything", () => {
    expect(waitingBadge(3, 3, [])).toBe("Continues 3 applications");
    expect(waitingBadge(0, 0, [])).toBe("No application waiting now");
  });
});

describe("briefText and isOlderItem", () => {
  it("cuts Apply's narration to its first sentence without control handles", () => {
    const text =
      "The prior-employment question (c3) is required and the form will not continue without it. I looked for a saved answer, checked the resume and the profile, and found nothing that settles whether you worked here before.";
    expect(briefText(text)).toBe(
      "The prior-employment question is required and the form will not continue without it.",
    );
    expect(briefText("Sign in to continue")).toBe("Sign in to continue");
  });
  it("treats a card as older only from 4 days", () => {
    const now = Date.parse("2026-12-15T12:00:00.000Z");
    expect(isOlderItem(new Date(now - 4 * DAY_MS).toISOString(), now)).toBe(true);
    expect(isOlderItem(new Date(now - 3.9 * DAY_MS).toISOString(), now)).toBe(false);
    expect(isOlderItem("not a date", now)).toBe(false);
  });
});
