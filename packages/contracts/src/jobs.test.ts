import { describe, expect, it } from "vitest";
import {
  JobHideOwnerSchema,
  JobRowSchema,
  jobHideOwnerValues,
} from "./jobs";

describe("JobHideOwnerSchema and JobRowSchema", () => {
  it("accepts all hideOwner values including ineligible_listing", () => {
    expect(jobHideOwnerValues).toEqual([
      "person",
      "age_retention",
      "closed_listing",
      "ineligible_listing",
    ]);
    for (const owner of jobHideOwnerValues) {
      expect(JobHideOwnerSchema.parse(owner)).toBe(owner);
    }
    expect(() => JobHideOwnerSchema.parse("unknown_owner")).toThrow();
  });

  it("parses JobRow with optional hideOwner and eligibility note", () => {
    const base = {
      id: 42,
      stage: "hidden",
      stageChangedAt: "2026-12-15T10:00:00.000Z",
      stageNote: "Not eligible: Requires US work authorization.",
      hideOwner: "ineligible_listing",
      title: "Senior Frontend Engineer",
      company: "Acme",
      location: "Remote, US",
      workModes: ["remote"],
      salaryText: null,
      fitScore: 15,
      fitSummary: "Strong stack match, but US authorization is required.",
      postedAt: null,
      foundAt: "2026-12-15T09:00:00.000Z",
      searchId: null,
      sourceLabel: "Board",
      sourceCount: 1,
    };
    const parsed = JobRowSchema.parse(base);
    expect(parsed.hideOwner).toBe("ineligible_listing");
    expect(parsed.stageNote).toBe(
      "Not eligible: Requires US work authorization.",
    );

    const withoutOwner = JobRowSchema.parse({
      ...base,
      stage: "found",
      stageNote: null,
      hideOwner: undefined,
    });
    expect(withoutOwner.hideOwner).toBeUndefined();
  });
});
