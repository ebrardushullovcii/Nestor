import { CandidateProfileSchema } from "./profile";
import { intendedAccountEmail } from "./profile-contacts";
import { describe, expect, it } from "vitest";
import {
  BrowserAgentPermissionsSchema,
  NEW_PROFILE_BROWSER_PERMISSIONS,
  browserAgentPermissionsOf,
} from "./browser-permissions";
import { JobFinderSettingsSchema } from "./workspace";

const off = {
  solveCaptchas: false,
  signIn: false,
  googleSignIn: false,
  createAccounts: false,
};
const on = {
  solveCaptchas: true,
  signIn: true,
  googleSignIn: true,
  createAccounts: true,
};

describe("browser agent permissions", () => {
  it("read as the new-profile defaults (all on) when nothing was saved", () => {
    expect(on).toEqual(NEW_PROFILE_BROWSER_PERMISSIONS);
    expect(browserAgentPermissionsOf(undefined)).toEqual(on);
    expect(browserAgentPermissionsOf(null)).toEqual(on);
    expect(browserAgentPermissionsOf({})).toEqual(on);
    expect(BrowserAgentPermissionsSchema.parse({})).toEqual(on);
  });

  it("let a workspace saved before the permissions existed inherit the defaults instead of reading all off", () => {
    const older = JobFinderSettingsSchema.parse({
      allowAutoSubmitOverride: false,
      fontPreset: "inter_requisite",
      humanReviewRequired: true,
      resumeFormat: "pdf",
      resumeTemplateId: "classic_ats",
      aiBehavior: { jobSearch: { remoteCountsAsAnyLocation: false } },
    });
    expect(older.aiBehavior?.browserPermissions).toEqual(on);
    expect(browserAgentPermissionsOf(older)).toEqual(on);
    // A file that stored some permissions but not later ones.
    expect(
      browserAgentPermissionsOf({
        aiBehavior: { browserPermissions: { solveCaptchas: false } },
      }),
    ).toEqual({ ...on, solveCaptchas: false });
  });

  it("keep each saved off separate", () => {
    expect(
      browserAgentPermissionsOf({
        aiBehavior: { browserPermissions: { createAccounts: false } },
      }),
    ).toEqual({ ...on, createAccounts: false });
    expect(browserAgentPermissionsOf({ aiBehavior: { browserPermissions: off } })).toEqual(
      off,
    );
  });

  it("reject a permission the app does not know", () => {
    expect(
      BrowserAgentPermissionsSchema.safeParse({ submitApplications: true })
        .success,
    ).toBe(false);
  });
});

it("uses the existing application email before primary email, without a new permission field", () => {
  const profile = CandidateProfileSchema.parse({
    id: "synthetic-google",
    yearsExperience: 1,
    baseResume: {
      id: "synthetic",
      fileName: "synthetic.txt",
      uploadedAt: "2026-11-03T18:00:00Z",
      extractionStatus: "ready",
      textContent: "Fictional identity",
    },
    email: "primary@example.test",
    applicationIdentity: { preferredEmail: "  Intended@Example.test  " },
  });
  expect(intendedAccountEmail(profile)).toBe("Intended@Example.test");
  expect(
    intendedAccountEmail({
      ...profile,
      applicationIdentity: {
        ...profile.applicationIdentity,
        preferredEmail: null,
      },
    }),
  ).toBe("primary@example.test");
  for (const preferredEmail of ["", " ", "not-an-email"]) {
    expect(
      intendedAccountEmail({
        ...profile,
        applicationIdentity: { ...profile.applicationIdentity, preferredEmail },
      }),
    ).toBeNull();
  }
  expect(
    BrowserAgentPermissionsSchema.safeParse({
      googleEmail: "target@example.test",
    }).success,
  ).toBe(false);
});
