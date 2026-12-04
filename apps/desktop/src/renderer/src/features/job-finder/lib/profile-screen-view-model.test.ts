import type { CandidateProfile } from "@nestor/contracts";
import { describe, expect, it } from "vitest";
import {
  countRequiredRemaining,
  formatSectionProgressLabel,
  getSectionProgressState,
} from "./profile-screen-progress";
import { buildProfileScreenViewModel } from "./profile-screen-view-model";

function createBaseInput(
  overrides: Partial<Parameters<typeof buildProfileScreenViewModel>[0]> = {},
): Parameters<typeof buildProfileScreenViewModel>[0] {
  return {
    applicationIdentityValues: undefined,
    certificationValues: [],
    companyBlacklist: "",
    companyWhitelist: "",
    educationValues: [],
    siteCounts: { all: 1, enabled: 1 },
    eligibilityValues: undefined,
    employmentTypes: "",
    excludedLocations: "",
    experienceValues: [
      {
        id: "exp_1",
        companyName: "Northstar",
        companyUrl: "",
        title: "Staff Engineer",
        employmentType: "",
        location: "Remote",
        workMode: [],
        startDate: "2022-01",
        endDate: "",
        isCurrent: true,
        summary: "",
        achievements: "",
        skills: "",
        domainTags: "",
        peopleManagementScope: "",
        ownershipScope: "",
      },
    ],
    identityValues: {
      firstName: "Alex",
      middleName: "",
      lastName: "Morgan",
      preferredDisplayName: "",
      headline: "Staff Engineer",
      yearsExperience: "8",
      email: "alex@example.test",
      phone: "",
      backupPhone: "",
      currentCity: "Berlin",
      currentRegion: "",
      currentCountry: "Germany",
      currentLocation: "Berlin, Germany",
      streetAddress: "",
      postalCode: "",
      dateOfBirth: "",
      citizenshipCountries: "",
      linkedinUrl: "",
      personalWebsiteUrl: "",
      portfolioUrl: "",
      githubUrl: "",
      resumeText: "",
      secondaryEmail: "",
      summary: "",
      timeZone: "",
    },
    jobFamilies: "",
    languageValues: [],
    linkValues: [],
    locations: "",
    minimumSalaryUsd: "",
    narrativeValues: undefined,
    profile: {
      fullName: "Alex Morgan",
      preferredDisplayName: null,
      headline: "Staff Engineer",
      currentLocation: "Berlin, Germany",
      yearsExperience: 8,
    } as CandidateProfile,
    profileSkillValues: "",
    proofBankValues: [],
    projectValues: [],
    seniorityLevels: "",
    skillGroupValues: undefined,
    summaryValues: {
      careerThemes: "",
      shortValueProposition: "Builds reliable web systems.",
      fullSummary: "",
      strengths: "",
      leadershipSummary: "",
      domainFocusSummary: "",
    },
    tailoringMode: "balanced",
    targetCompanyStages: "",
    targetIndustries: "",
    targetRoles: "Staff Engineer",
    targetSalaryUsd: "",
    workModes: [],
    ...overrides,
  };
}

describe("buildProfileScreenViewModel preferences progress", () => {
  it("treats Preferences as complete after Guided Setup even when workModes is empty", () => {
    const viewModel = buildProfileScreenViewModel(
      createBaseInput({
        targetRoles: "Staff Engineer",
        jobFamilies: "",
        workModes: [],
      }),
    );
    const preferences = viewModel.sections.find(
      (section) => section.id === "preferences",
    );

    expect(preferences).toBeDefined();
    expect(preferences!.progress.required).toEqual({ filled: 1, total: 1 });
    expect(countRequiredRemaining(preferences!.progress)).toBe(0);
    expect(getSectionProgressState(preferences!.progress)).toBe("complete");

    // workModes still contributes to optional overall fill progress.
    const withWorkModes = buildProfileScreenViewModel(
      createBaseInput({
        targetRoles: "Staff Engineer",
        workModes: ["remote"],
      }),
    ).sections.find((section) => section.id === "preferences")!;
    expect(withWorkModes.progress.filled).toBe(
      preferences!.progress.filled + 1,
    );
  });

  it("shows 1 to fill in Preferences only when both targetRoles and jobFamilies are empty", () => {
    const viewModel = buildProfileScreenViewModel(
      createBaseInput({
        targetRoles: "",
        jobFamilies: "",
        workModes: ["remote"],
      }),
    );
    const preferences = viewModel.sections.find(
      (section) => section.id === "preferences",
    )!;

    expect(preferences.progress.required).toEqual({ filled: 0, total: 1 });
    expect(countRequiredRemaining(preferences.progress)).toBe(1);
    expect(getSectionProgressState(preferences.progress)).toBe("remaining");
    expect(
      formatSectionProgressLabel("preferences", preferences.progress),
    ).toBe("1 to fill");
  });
});
