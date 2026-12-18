import { describe, expect, it } from "vitest";
import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  ResumeImportFieldCandidateSummarySchema,
  type ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import {
  getSavedValueForImportSuggestion,
  NOTHING_SAVED_YET,
} from "./profile-import-suggestion-saved-value";

const profile = CandidateProfileSchema.parse({
  id: "synthetic-profile",
  fullName: "Jordan Rivera",
  middleName: "Ann",
  headline: "Engineer",
  currentLocation: "Lisbon, Portugal",
  currentCity: "Lisbon",
  yearsExperience: 6,
  email: "jordan@example.test",
  skills: ["TypeScript", "SQL"],
  baseResume: {
    id: "resume_1",
    fileName: "resume.pdf",
    uploadedAt: "2026-12-01T00:00:00.000Z",
  },
  workEligibility: { authorizedWorkCountries: ["Portugal"] },
  links: [
    {
      id: "link_portfolio",
      label: "Portfolio",
      kind: "portfolio",
      url: "https://portfolio.example/",
    },
  ],
});
const preferences = JobSearchPreferencesSchema.parse({
  workModes: ["remote"],
  employmentTypes: [],
  approvalMode: "review_before_submit",
  tailoringMode: "balanced",
});

function suggestion(
  section: ResumeImportFieldCandidateSummary["target"]["section"],
  key: string,
  value: ResumeImportFieldCandidateSummary["value"] = "x",
) {
  return ResumeImportFieldCandidateSummarySchema.parse({
    id: `${section}.${key}`,
    target: { section, key, recordId: null },
    label: key,
    value,
    confidence: 0.9,
    resolution: "needs_review",
  });
}

describe("Currently saved on a resume suggestion", () => {
  it.each([
    ["identity", "middleName", "Ann"],
    ["location", "currentCity", "Lisbon"],
    ["contact", "email", "jordan@example.test"],
    ["skill", "skills", "TypeScript, SQL"],
    ["search_preferences", "workModes", "remote"],
    ["work_eligibility", "authorizedWorkCountries", "Portugal"],
  ] as const)("shows the saved %s.%s", (section, key, expected) => {
    expect(
      getSavedValueForImportSuggestion(
        suggestion(section, key),
        profile,
        preferences,
      ),
    ).toBe(expected);
  });

  it("says so when nothing is saved for the field", () => {
    for (const [section, key] of [
      ["search_preferences", "employmentTypes"],
      ["location", "currentRegion"],
      ["contact", "secondaryEmail"],
    ] as const) {
      expect(
        getSavedValueForImportSuggestion(
          suggestion(section, key),
          profile,
          preferences,
        ),
      ).toBe(NOTHING_SAVED_YET);
    }
  });

  it("finds the saved link with the same address", () => {
    expect(
      getSavedValueForImportSuggestion(
        suggestion("link", "record", {
          label: "Portfolio",
          url: "portfolio.example",
        }),
        profile,
        preferences,
      ),
    ).toContain("portfolio.example");
  });

  it("leaves roles and schools to their record-by-record comparison", () => {
    expect(
      getSavedValueForImportSuggestion(
        suggestion("experience", "record", { title: "Engineer" }),
        profile,
        preferences,
      ),
    ).toBeNull();
  });
});
