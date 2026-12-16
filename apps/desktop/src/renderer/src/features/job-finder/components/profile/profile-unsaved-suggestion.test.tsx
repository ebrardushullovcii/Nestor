// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  type CandidateProfile,
  type ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import {
  buildProfilePayload,
  createProfileEditorValues,
  type ProfileEditorValues,
} from "../../lib/profile-editor";
import { ProfileExperienceTab } from "./profile-experience-tab";
import { ProfileSetupReviewQueueCard } from "./setup/profile-setup-screen-sections";
import {
  buildDraftAwareSetupReviewItems,
  canClearReviewItem,
  getReviewItemEditActionLabel,
  getReviewItemEditHint,
  getReviewItemFormRecordId,
  isUnsavedRecordSuggestion,
  type ProfileSetupReviewItemDisplay,
} from "./setup/profile-setup-screen-helpers";
import { getReviewItemScrollTargetId } from "./setup/profile-setup-review-scroll-targets";

const createTestSearchPreferences = () =>
  JobSearchPreferencesSchema.parse({
    targetRoles: [],
    jobFamilies: [],
    locations: [],
    excludedLocations: [],
    workModes: [],
    seniorityLevels: [],
    targetIndustries: [],
    targetCompanyStages: [],
    employmentTypes: [],
    minimumSalaryUsd: null,
    targetSalaryUsd: null,
    salaryCurrency: "USD",
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
    companyBlacklist: [],
    companyWhitelist: [],
    discovery: { historyLimit: 5, targets: [] },
  });

afterEach(cleanup);

// Synthetic replica of profile-v31 47/62: the person removed the bartender
// role, so the saved profile has these roles only, while the replacement
// document suggests the bartender again under the stale id `experience_1`.
const profile: CandidateProfile = CandidateProfileSchema.parse({
  id: "candidate_v31",
  firstName: "Synthetic",
  lastName: "Person",
  yearsExperience: 8,
  baseResume: {
    id: "resume_v31",
    fileName: "p19-messy-roles.pdf",
    uploadedAt: "2026-12-13T10:00:00.000Z",
    extractionStatus: "ready",
  },
  experiences: [
    {
      id: "experience_senior",
      companyName: "Havenlijn Logistics B.V.",
      title: "Senior Data Engineer (Logistics)",
      startDate: "2022-09",
      isCurrent: true,
    },
    {
      id: "experience_bi",
      companyName: "Brightmoor Retail Group",
      title: "BI Analyst",
      startDate: "2018-01",
      endDate: "2021-02",
    },
  ],
});

const bartender: ResumeImportFieldCandidateSummary = {
  id: "cand_bartender",
  target: { section: "experience", key: "record", recordId: "experience_1" },
  label: "Bartender, De Gouden Kroon",
  value: {
    companyName: "De Gouden Kroon",
    title: "Bartender",
    employmentType: "Part-time",
    startDate: "2014",
    endDate: "2016",
    isCurrent: false,
    workMode: [],
    achievements: [],
    skills: [],
    domainTags: [],
  },
  valuePreview:
    "Company: De Gouden Kroon · Title: Bartender · Employment Type: Part-time · Start: 2014 · End: 2016 · Current role: No",
  confidence: 0.8,
  resolution: "needs_review",
  resolutionReason: "Work-history records stay review-first.",
  evidenceText: "Bartender, De Gouden Kroon (part-time while studying) 2014-2016",
  notes: [],
  visualEvidence: [],
  conflictChoices: [],
};

const bartenderItem: ProfileSetupReviewItemDisplay = {
  id: "review_bartender",
  step: "background",
  target: { domain: "experience", key: "record", recordId: "experience_1" },
  label: "Bartender, De Gouden Kroon",
  reason:
    "Check the employer, title and dates before adding this role to your work history.",
  severity: "recommended",
  status: "pending",
  proposedValue: bartender.valuePreview,
  sourceSnippet: null,
  sourceCandidateId: bartender.id,
  sourceRunId: "run_v31",
  createdAt: "2026-12-13T10:00:00.000Z",
  resolvedAt: null,
  savedStatus: "pending",
  statusSource: "saved",
};

function Harness(props: {
  focusRecordId?: string | null;
  onValues?: (values: () => ProfileEditorValues) => void;
}) {
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: createProfileEditorValues(profile, [bartender]),
  });
  const experienceArray = useFieldArray({
    control: profileForm.control,
    keyName: "fieldKey",
    name: "records.experiences",
  });
  props.onValues?.(() => profileForm.getValues());
  return (
    <ProfileExperienceTab
      experienceArray={experienceArray}
      focusRecordId={props.focusRecordId ?? null}
      focusRecordOpenSignal={
        props.focusRecordId ? `${props.focusRecordId}:1` : null
      }
      profileForm={profileForm}
    />
  );
}

function cardTitles() {
  return [
    ...document.querySelectorAll<HTMLElement>(
      'details[id^="experience-record-"] > summary',
    ),
  ].map((summary) => summary.textContent ?? "");
}

describe("an unsaved imported role is not shown as a saved one", () => {
  it("keeps the suggestion out of Work history until it is asked for", () => {
    render(<Harness />);
    const titles = cardTitles();
    expect(titles).toHaveLength(2);
    expect(titles.join(" ")).not.toContain("Bartender");
    expect(screen.queryByDisplayValue("De Gouden Kroon")).toBeNull();
  });

  it("opens the suggestion for editing when its review item asks, labelled as not saved", () => {
    render(<Harness focusRecordId="experience_1" />);
    const card = document.getElementById("experience-record-experience_1");
    expect(card?.textContent).toContain("Suggestion · not saved yet");
    expect(card?.textContent).toContain(
      "It is not in your work history until you confirm it",
    );
    expect(screen.getByDisplayValue("De Gouden Kroon")).toBeTruthy();
    // Dismiss in the review item removes a suggestion; the card offers no
    // Remove that would only pretend to.
    expect(
      screen.queryByRole("button", { name: "Remove Bartender" }),
    ).toBeNull();
  });

  it("keeps an untouched suggestion out of unrelated saves, and saves one the person edited", () => {
    let read: () => ProfileEditorValues = () => {
      throw new Error("not rendered");
    };
    function Toggle() {
      const [focus, setFocus] = useState<string | null>("experience_1");
      return (
        <>
          <button onClick={() => setFocus(null)} type="button">
            Look elsewhere
          </button>
          <Harness
            focusRecordId={focus}
            onValues={(getValues) => {
              read = getValues;
            }}
          />
        </>
      );
    }
    render(<Toggle />);

    // Unrelated edit to a saved role: the suggestion is not saved with it.
    fireEvent.change(screen.getByDisplayValue("Senior Data Engineer (Logistics)"), {
      target: { value: "Senior Data Engineer" },
    });
    const unrelated = buildProfilePayload(profile, read()).payload;
    expect(unrelated?.experiences.map((entry) => entry.id)).toEqual([
      "experience_senior",
      "experience_bi",
    ]);

    // Editing the suggestion itself is intentional: it saves with the draft
    // and stays shown after the person moves on.
    fireEvent.change(screen.getByDisplayValue("Bartender"), {
      target: { value: "Bartender (part-time)" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Look elsewhere" }));
    expect(screen.getByDisplayValue("Bartender (part-time)")).toBeTruthy();
    const adopted = buildProfilePayload(profile, read()).payload;
    expect(adopted?.experiences.map((entry) => entry.title)).toContain(
      "Bartender (part-time)",
    );
  });
});

describe("review guidance for a suggestion naming a removed record", () => {
  it("treats a stale record id as a new record, not a saved one", () => {
    expect(isUnsavedRecordSuggestion(bartenderItem, profile)).toBe(true);
    expect(getReviewItemEditActionLabel(bartenderItem, profile)).toBe(
      "Edit before adding",
    );
    expect(canClearReviewItem(bartenderItem, profile)).toBe(false);
    expect(getReviewItemEditHint(bartenderItem, profile)).toContain("Compare");
    expect(getReviewItemFormRecordId(bartenderItem)).toBe("experience_1");
    expect(getReviewItemScrollTargetId(bartenderItem)).toBe(
      "experience-record-experience_1-employment-type",
    );

    // A suggestion for a role that is saved keeps the saved-role guidance.
    const linked = {
      ...bartenderItem,
      target: { ...bartenderItem.target, recordId: "experience_bi" },
    };
    expect(isUnsavedRecordSuggestion(linked, profile)).toBe(false);
    expect(getReviewItemEditActionLabel(linked, profile)).toBe("Edit this");
    expect(canClearReviewItem(linked, profile)).toBe(true);
  });

  it("a review card offers Edit before adding, Confirm and Dismiss, and never Clear", () => {
    render(
      <ProfileSetupReviewQueueCard
        getSavedValue={() => null}
        isReviewItemPending={() => false}
        items={[bartenderItem]}
        latestResumeImportReviewCandidates={[bartender]}
        onApplyReviewAction={vi.fn()}
        onEditReviewItem={vi.fn()}
        profile={profile}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: "Edit before adding Bartender, De Gouden Kroon",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss for now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit this/u })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Clear current value" }),
    ).toBeNull();
    expect(screen.queryByText("Edit the saved role in Work history.")).toBeNull();
  });

  it("only the suggestion's own row resolves it on save, not edits to other roles", () => {
    const prefs = createTestSearchPreferences();
    const unrelatedDraft = CandidateProfileSchema.parse({
      ...profile,
      experiences: profile.experiences.map((entry) =>
        entry.id === "experience_senior"
          ? { ...entry, title: "Senior Data Engineer" }
          : entry,
      ),
    });
    const newRoleItem = {
      ...bartenderItem,
      target: { ...bartenderItem.target, recordId: null },
    };
    const [staleId, noId] = buildDraftAwareSetupReviewItems({
      currentProfile: profile,
      currentSearchPreferences: prefs,
      draftProfile: unrelatedDraft,
      draftSearchPreferences: prefs,
      reviewItems: [bartenderItem, newRoleItem],
    });
    expect(staleId).toMatchObject({ status: "pending", statusSource: "saved" });
    expect(noId).toMatchObject({ status: "pending", statusSource: "saved" });

    const adoptedDraft = CandidateProfileSchema.parse({
      ...profile,
      experiences: [
        ...profile.experiences,
        {
          id: "experience_1",
          companyName: "De Gouden Kroon",
          title: "Bartender (part-time)",
        },
      ],
    });
    const [adopted] = buildDraftAwareSetupReviewItems({
      currentProfile: profile,
      currentSearchPreferences: prefs,
      draftProfile: adoptedDraft,
      draftSearchPreferences: prefs,
      reviewItems: [bartenderItem],
    });
    expect(adopted).toMatchObject({ status: "edited", statusSource: "draft" });
  });
});
