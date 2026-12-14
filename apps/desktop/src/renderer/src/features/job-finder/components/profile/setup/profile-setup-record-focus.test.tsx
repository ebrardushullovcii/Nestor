// @vitest-environment jsdom
import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  ResumeImportFieldCandidateSummarySchema,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProfileSetupScreen } from "./profile-setup-screen";
import type { ProfileSetupReviewItem } from "./profile-setup-screen-helpers";

vi.mock("@renderer/features/job-lists/use-site-page", () => ({
  useSitePage: () => ({ rows: [], total: 0, enabledTotal: 0, loaded: true }),
}));

const uploadedAt = "2026-12-13T00:00:00.000Z";
const school = {
  id: "education_cloud_data_bootcamp",
  schoolName: "Cloud Data bootcamp",
  endDate: "2020",
};
const profile = CandidateProfileSchema.parse({
  id: "test",
  firstName: "Test",
  lastName: "Person",
  yearsExperience: 4,
  baseResume: {
    id: "resume",
    fileName: "resume.pdf",
    uploadedAt,
    extractionStatus: "ready",
  },
  education: [{ id: "first_school", schoolName: "Example College" }, school],
  experiences: [
    { id: "first_job", title: "Engineer", companyName: "First Co" },
    { id: "job", title: "Developer", companyName: "Second Co" },
  ],
  certifications: [{ id: "cert", name: "Analytics" }],
  projects: [
    { id: "first_project", name: "First" },
    { id: "app", name: "App" },
  ],
  links: [
    {
      id: "site",
      label: "Portfolio",
      url: "https://example.com/",
      kind: "portfolio",
    },
  ],
  spokenLanguages: [{ id: "lang", language: "English" }],
  proofBank: [{ id: "proof", title: "Report", claim: "Automated reporting" }],
});

const candidate = ResumeImportFieldCandidateSummarySchema.parse({
  id: "import_education_3",
  target: { section: "education", key: "record", recordId: "education_3" },
  label: "Education",
  value: {
    schoolName: school.schoolName,
    endDate: school.endDate,
    summary: "not finished",
  },
  valuePreview:
    "School Name: Cloud Data bootcamp · End: 2020 · Summary: not finished",
  confidence: 0.9,
  resolution: "needs_review",
});

const scroll = vi.fn();
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = scroll;
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  scroll.mockClear();
  vi.unstubAllGlobals();
});

function renderReview(
  domain: ProfileSetupReviewItem["target"]["domain"],
  recordId: string,
  label: string,
) {
  const step = domain === "proof_point" ? "extras" : "background";
  const education = domain === "education";
  const save =
    vi.fn<React.ComponentProps<typeof ProfileSetupScreen>["onSaveSetupStep"]>();
  const apply = vi.fn();
  render(
    <MemoryRouter>
      <ProfileSetupScreen
        actionState={{ message: null }}
        importResumeGuardMessage={null}
        isImportResumePending={false}
        isProfileSetupPending={false}
        isReviewItemPending={() => false}
        latestResumeImportReviewCandidates={education ? [candidate] : []}
        latestResumeImportRun={null}
        resumeImportProgress={null}
        onApplyProfileSetupReviewAction={apply}
        onContinueToProfile={vi.fn()}
        onImportResume={vi.fn()}
        onCancelImportResume={vi.fn()}
        onProfileSurfaceDirtyChange={vi.fn()}
        onResumeSetup={vi.fn()}
        onSaveSetupStep={save}
        profile={profile}
        profileSetupState={{
          status: "in_progress",
          currentStep: step,
          completedAt: null,
          lastResumedAt: null,
          reviewItems: [
            {
              id: "review",
              step,
              target: { domain, key: "record", recordId },
              label,
              reason: "Check the imported details.",
              severity: "recommended",
              status: "pending",
              proposedValue: education ? candidate.valuePreview : null,
              sourceSnippet: null,
              sourceCandidateId: education ? candidate.id : null,
              sourceRunId: "run",
              createdAt: uploadedAt,
              resolvedAt: null,
            },
          ],
        }}
        searchPreferences={JobSearchPreferencesSchema.parse({
          workModes: ["remote"],
          minimumSalaryUsd: null,
          approvalMode: "review_before_submit",
          tailoringMode: "balanced",
        })}
      />
    </MemoryRouter>,
  );
  const edit = screen.getByRole("button", { name: /^Edit this / });
  scroll.mockClear();
  edit.focus();
  fireEvent.click(edit);
  return { edit, save, apply };
}

it("reveals the saved Highlights field once, then saves one correction on that school", async () => {
  const { edit, save, apply } = renderReview(
    "education",
    school.id,
    "Education",
  );
  const card = screen.getByRole("group", { name: school.schoolName });
  expect(edit.getAttribute("aria-controls")).toBe(card.id);
  const field = await within(card).findByRole("textbox", {
    name: "Highlights",
  });
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(scroll.mock.contexts).toEqual([field]);
  expect(scroll).toHaveBeenCalledWith({ behavior: "instant", block: "center" });
  expect(document.getElementById("education-record-education_3")).toBeNull();
  expect(
    document.querySelectorAll("details[id^=education-record-]"),
  ).toHaveLength(2);

  fireEvent.click(card.querySelector("summary")!);
  expect(card.hasAttribute("open")).toBe(false);
  edit.focus();
  fireEvent.click(edit);
  expect(document.activeElement).toBe(field);
  expect(scroll.mock.contexts).toEqual([field, field]);
  const degree = within(card).getByRole("textbox", { name: "Degree" });
  degree.focus();
  fireEvent.change(degree, { target: { value: "Course" } });
  await new Promise(requestAnimationFrame);
  expect(document.activeElement).toBe(degree);
  expect(scroll).toHaveBeenCalledTimes(2);
  fireEvent.change(field, { target: { value: "Incomplete" } });
  expect(screen.queryByRole("button", { name: /^Edit this / })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Save and continue to Job targets" }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const [saved, , , options] = save.mock.calls[0]!;
  expect(saved.education).toEqual([
    profile.education[0],
    { ...profile.education[1], degree: "Course", summary: "Incomplete" },
  ]);
  expect(options?.resolvedReviewItems).toEqual([
    { id: "review", status: "edited" },
  ]);
  expect(apply).not.toHaveBeenCalled();
});

it.each([
  ["experience", "job", "Work mode", "experience-record-job-work-mode-remote"],
  ["certification", "cert", "Issuer", "certification-record-cert-issuer"],
  ["project", "app", "Project URL", "project-record-app-project-url"],
  ["link", "site", "Link type", "link-record-site-kind"],
  ["language", "lang", "Proficiency", "language-record-lang-proficiency"],
  ["proof_point", "proof", "Hero metric", "proof-record-proof-hero-metric"],
] as const)(
  "opens a collapsed %s and centers its editable control with reduced motion",
  async (domain, id, label, targetId) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    renderReview(domain, id, label);
    await waitFor(() => expect(document.activeElement?.id).toBe(targetId));
    expect(document.activeElement?.closest("details:not([open])")).toBeNull();
    expect(scroll.mock.contexts).toEqual([document.activeElement]);
    expect(scroll).toHaveBeenCalledWith({
      behavior: "instant",
      block: "center",
    });
  },
);
