import { describe, expect, it } from "vitest";
import {
  countRequiredRemaining,
  getSectionProgressState,
} from "./profile-screen-progress";
import { buildProfileScreenViewModel } from "./profile-screen-view-model";

function createBaseInput(
  overrides: Partial<Parameters<typeof buildProfileScreenViewModel>[0]> = {},
): Parameters<typeof buildProfileScreenViewModel>[0] {
  return {
    applicationIdentityValues: undefined,
    readiness: { hasCoreIdentity: true, hasContactPath: true },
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

it("only marks Job sites as missing after the site list confirms it", () => {
  const remaining = (siteCounts: { all: number; enabled: number } | null) => {
    const { sections } = buildProfileScreenViewModel(
      createBaseInput({ siteCounts }),
    );
    const sites = sections.find((section) => section.id === "sources")!;
    return countRequiredRemaining(sites.progress);
  };
  expect(remaining(null)).toBe(0);
  expect(remaining({ all: 20, enabled: 20 })).toBe(0);
  expect(remaining({ all: 20, enabled: 0 })).toBe(1);
  expect(remaining({ all: 0, enabled: 0 })).toBe(1);
});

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

  it("does not ask for optional details or split names when setup is ready", () => {
    const view = buildProfileScreenViewModel(
      createBaseInput({
        identityValues: undefined,
        summaryValues: undefined,
        targetRoles: "",
        jobFamilies: "",
        experienceValues: [],
      }),
    );
    expect(
      view.sections.map((section) => countRequiredRemaining(section.progress)),
    ).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("counts only the missing name and contact in Basics", () => {
    const view = buildProfileScreenViewModel(
      createBaseInput({
        readiness: { hasCoreIdentity: true, hasContactPath: false },
      }),
    );
    expect(countRequiredRemaining(view.sections[0]!.progress)).toBe(1);
  });
});
