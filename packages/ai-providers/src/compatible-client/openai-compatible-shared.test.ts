import { tailoringModeValues } from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";
import {
  completeTailoredResumeDraft,
  logFallbackError,
} from "../resume-response/resume-draft-completion";
import {
  createJobPosting,
  createPreferences,
  createProfile,
  createSettings,
} from "../test-fixtures";

describe("logFallbackError", () => {
  test("never interrupts the fallback path when the logging pipe is broken", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      throw Object.assign(new Error("broken pipe"), { code: "EPIPE" });
    });

    try {
      expect(() =>
        logFallbackError(
          "Resume import stage experience",
          new Error("offline"),
        ),
      ).not.toThrow();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("completeTailoredResumeDraft", () => {
  test.each(tailoringModeValues)(
    "preserves model-written bullets above prior caps across experience, projects, and highlights in %s mode",
    (tailoringMode) => {
      const profile = createProfile();
      profile.experiences = [
        {
          id: "exp_1",
          companyName: "Northwind Systems",
          companyUrl: null,
          title: "Staff Workflow Engineer",
          employmentType: "Full-time",
          location: "London, UK",
          workMode: ["remote"],
          startDate: "2022-01",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary: "Leads browser automation and orchestration.",
          achievements: Array.from(
            { length: 8 },
            (_, idx) => `Canonical experience achievement ${idx + 1}.`,
          ),
          skills: ["TypeScript", "React"],
          domainTags: ["automation"],
          peopleManagementScope: null,
          ownershipScope: null,
        },
      ];
      profile.projects = [
        {
          id: "proj_1",
          name: "Workflow Runner",
          projectType: "work",
          role: "Lead Engineer",
          skills: ["TypeScript"],
          outcome: "Reduced batch latency by 40%.",
          summary: "Distributed orchestration runtime for browser workflows.",
          projectUrl: null,
          repositoryUrl: null,
          caseStudyUrl: null,
        },
      ];

      const writtenExperienceBullets = Array.from(
        { length: 8 },
        (_, idx) => `Tailored experience bullet ${idx + 1} for Northwind.`,
      );
      const writtenProjectBullets = Array.from(
        { length: 5 },
        (_, idx) => `Tailored project bullet ${idx + 1} for Workflow Runner.`,
      );
      const writtenHighlights = Array.from(
        { length: 5 },
        (_, idx) => `Tailored highlight ${idx + 1} for the target role.`,
      );

      const draft = completeTailoredResumeDraft(
        {
          experienceHighlights: writtenHighlights,
          experienceEntries: [
            {
              profileRecordId: "exp_1",
              bullets: writtenExperienceBullets,
            },
          ],
          projectEntries: [
            {
              profileRecordId: "proj_1",
              bullets: writtenProjectBullets,
            },
          ],
        },
        {
          profile,
          job: createJobPosting(),
          settings: createSettings(),
          searchPreferences: {
            ...createPreferences(),
            tailoringMode,
          },
          resumeText: null,
        },
      );

      expect(draft.experienceEntries[0]?.bullets).toEqual(
        writtenExperienceBullets,
      );
      expect(draft.projectEntries[0]?.bullets).toEqual(writtenProjectBullets);
      expect(draft.experienceHighlights).toEqual(writtenHighlights);
    },
  );
});
