// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  ProfileSetupStateSchema,
  ResumeImportRunSchema,
} from "@nestor/contracts";
import { ProfileSetupImportNotice } from "./profile-setup-import-notice";
import { ProfileSetupPathCard } from "./profile-setup-screen-sections";
import {
  hasProfileSetupStepReadinessBlocker,
  type ProfileSetupPathStepReadiness,
} from "./profile-setup-screen-helpers";

afterEach(cleanup);

const NOT_A_RESUME =
  "No resume details were found in this file. Choose another file.";

const readyReadiness: ProfileSetupPathStepReadiness = {
  hasContactPath: true,
  hasCoreIdentity: true,
  hasDiscoverySource: true,
  hasEligibilityPreferences: true,
  hasMeaningfulBackground: true,
  hasNarrative: true,
  hasWorkEligibilityAnswers: true,
  hasWorkModePreference: true,
};

describe("a rejected upload says so once", () => {
  test("the upload's own error and the run's reason are one notice, not two", () => {
    // Desktop (profile-v25 notresume): "Could not import your resume. No
    // resume details…" sat above the same sentence again.
    render(
      <ProfileSetupImportNotice
        importDisabledReason={null}
        importError={`Could not import your resume. ${NOT_A_RESUME}`}
        isAnalyzeProfilePending={false}
        isImportResumePending={false}
        latestResumeImportRun={ResumeImportRunSchema.parse({
          id: "resume_import_grocery",
          sourceResumeId: "resume_grocery",
          sourceResumeFileName: "grocery.pdf",
          status: "failed",
          failureKind: "invalid_document",
          errorMessage: NOT_A_RESUME,
          startedAt: "2026-12-13T10:00:00.000Z",
        })}
        profile={CandidateProfileSchema.parse({
          id: "candidate_1",
          yearsExperience: 0,
          baseResume: {
            id: "resume_none",
            fileName: "No resume imported yet",
            uploadedAt: "2026-12-13T10:00:00.000Z",
          },
        })}
      />,
    );
    expect(screen.getAllByText(/No resume details were found/)).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not import your resume.",
    );
  });
});

describe("Job targets is not ticked while it still needs a site or work rights", () => {
  const props = {
    currentStep: "extras" as const,
    hasImportedResume: true,
    onGoToStep: vi.fn(),
    profileSetupState: ProfileSetupStateSchema.parse({
      status: "in_progress",
      currentStep: "extras",
      reviewedSteps: ["essentials", "background", "targeting"],
    }),
  };
  const targets = () =>
    screen.getByRole("button", { name: /Job targets/ }).textContent ?? "";

  test("a saved step with footer blockers stays open; with none it is complete", () => {
    // Desktop (profile-v25 p19-messy 40/61): "Job targets Complete" beside
    // "Still needed to finish: Add a job site · Say where you can work".
    const { rerender } = render(
      <ProfileSetupPathCard
        {...props}
        readiness={{
          ...readyReadiness,
          hasDiscoverySource: false,
          hasWorkEligibilityAnswers: false,
        }}
      />,
    );
    expect(targets()).not.toContain("Complete");
    expect(
      screen.getByRole("button", { name: /Basics/ }).textContent,
    ).toContain("Complete");

    rerender(<ProfileSetupPathCard {...props} readiness={readyReadiness} />);
    expect(targets()).toContain("Complete");
  });

  test("blockers belong to the step the footer names", () => {
    const missingSite = { ...readyReadiness, hasDiscoverySource: false };
    expect(hasProfileSetupStepReadinessBlocker(missingSite, "targeting")).toBe(
      true,
    );
    expect(hasProfileSetupStepReadinessBlocker(missingSite, "essentials")).toBe(
      false,
    );
    expect(hasProfileSetupStepReadinessBlocker(missingSite, "extras")).toBe(
      false,
    );
    expect(hasProfileSetupStepReadinessBlocker(null, "targeting")).toBe(false);
  });
});
