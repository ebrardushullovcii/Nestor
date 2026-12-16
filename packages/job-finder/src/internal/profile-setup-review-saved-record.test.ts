import { describe, expect, test } from "vitest";
import {
  ProfileSetupStateSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  type CandidateProfile,
  type ProfileReviewItem,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";
import {
  createProfileServiceHarness,
  createSeed,
} from "../profile-service.test-support";
import { buildProfileSetupReviewItems } from "./profile-setup-review-items";
import { anchorImportedRecordsToSavedRecords } from "./resume-import-saved-record-anchor";

/**
 * Reported on desktop (profile-v32a p19-messy 62-work-after): the unfinished
 * "Cloud Data" bootcamp was open twice in setup, once as "Edit this" for the
 * saved record and once as "Edit before adding". A manual Refresh raised it
 * under the saved id; the replacement import read the same entry as
 * "education_3", and the Refresh card stayed open beside it although
 * Confirm only reads the newest import's suggestions.
 */

const SAVED_BOOTCAMP_ID = "education_cloud_data_bootcamp";
const REFRESH_RUN = "resume_import_run_refresh";
const REPLACEMENT_RUN = "resume_import_run_replacement";
const bootcampReading = {
  schoolName: "“Cloud Data” bootcamp",
  degree: null,
  fieldOfStudy: null,
  location: null,
  startDate: null,
  endDate: "2020",
  summary: "not finished",
};

function profileWithBootcamp(): CandidateProfile {
  const seed = createSeed();
  return {
    ...seed.profile,
    education: [
      ...seed.profile.education,
      {
        id: SAVED_BOOTCAMP_ID,
        schoolName: "“Cloud Data” bootcamp",
        degree: null,
        fieldOfStudy: null,
        location: null,
        startDate: null,
        endDate: "2020",
        isDraft: false,
        summary: null,
      },
    ],
  };
}

function recordCandidate(input: {
  id: string;
  runId: string;
  section?: ResumeImportFieldCandidate["target"]["section"];
  recordId: string;
  value: Record<string, unknown>;
  label?: string;
  resolution?: ResumeImportFieldCandidate["resolution"];
  createdAt?: string;
}): ResumeImportFieldCandidate {
  return ResumeImportFieldCandidateSchema.parse({
    id: input.id,
    runId: input.runId,
    target: {
      section: input.section ?? "education",
      key: "record",
      recordId: input.recordId,
    },
    label: input.label ?? "Education",
    sourceKind: "model_background",
    value: input.value,
    evidenceText: "“Cloud Data” bootcamp, 2020 (not finished)",
    confidence: 0.95,
    resolution: input.resolution ?? "needs_review",
    resolutionReason: "record_candidates_require_review",
    createdAt: input.createdAt ?? "2026-12-13T23:24:35.798Z",
  });
}

const refreshCandidate = recordCandidate({
  id: "refresh_bootcamp",
  runId: REFRESH_RUN,
  recordId: SAVED_BOOTCAMP_ID,
  value: bootcampReading,
  createdAt: "2026-12-13T23:24:19.431Z",
});
const replacementCandidate = recordCandidate({
  id: "replacement_bootcamp",
  runId: REPLACEMENT_RUN,
  recordId: "education_3",
  value: bootcampReading,
});

function educationItems(items: readonly ProfileReviewItem[]) {
  return items.filter(
    (item) => item.target.domain === "education" && item.status === "pending",
  );
}

/** The state the desktop stored: the Refresh card, then the replacement's. */
function storedTwoCardState(profile: CandidateProfile) {
  const seed = createSeed();
  const afterRefresh = buildProfileSetupReviewItems({
    currentState: null,
    documentBundle: null,
    now: "2026-12-13T23:24:32.411Z",
    profile,
    candidates: [refreshCandidate],
    searchPreferences: seed.searchPreferences,
  });
  const staleReplacementCard: ProfileReviewItem = {
    ...educationItems(afterRefresh)[0]!,
    id: "profile_setup_review_replacement_education_3",
    target: { domain: "education", key: "record", recordId: "education_3" },
    sourceCandidateId: replacementCandidate.id,
    sourceRunId: REPLACEMENT_RUN,
    createdAt: "2026-12-13T23:24:52.084Z",
  };
  return ProfileSetupStateSchema.parse({
    ...seed.profileSetupState,
    status: "in_progress",
    reviewItems: [...afterRefresh, staleReplacementCard],
  });
}

describe("one open card per saved record across imports", () => {
  test("the replacement's reading of a saved entry takes over the Refresh card", () => {
    const seed = createSeed();
    const profile = profileWithBootcamp();
    const stored = storedTwoCardState(profile);
    const refreshCard = educationItems(stored.reviewItems)[0]!;

    const items = buildProfileSetupReviewItems({
      currentState: stored,
      documentBundle: null,
      now: "2026-12-14T08:00:00.000Z",
      profile,
      candidates: [replacementCandidate],
      searchPreferences: seed.searchPreferences,
      currentRunId: REPLACEMENT_RUN,
    });

    expect(educationItems(items)).toEqual([
      expect.objectContaining({
        id: refreshCard.id,
        target: {
          domain: "education",
          key: "record",
          recordId: SAVED_BOOTCAMP_ID,
        },
        sourceCandidateId: replacementCandidate.id,
        sourceRunId: REPLACEMENT_RUN,
        proposedValue:
          "School Name: “Cloud Data” bootcamp · End: 2020 · Summary: not finished",
      }),
    ]);
    // The same answer on the next launch's first read.
    expect(
      buildProfileSetupReviewItems({
        currentState: { ...stored, reviewItems: items },
        documentBundle: null,
        now: "2026-12-14T09:00:00.000Z",
        profile,
        candidates: [replacementCandidate],
        searchPreferences: seed.searchPreferences,
        currentRunId: REPLACEMENT_RUN,
      }),
    ).toEqual(items);
  });

  test("a card the newest finished import no longer raises closes; decisions stay", () => {
    const seed = createSeed();
    const profile = profileWithBootcamp();
    const stored = storedTwoCardState(profile);
    const dismissed: ProfileReviewItem = {
      ...educationItems(stored.reviewItems)[0]!,
      id: "profile_setup_review_dismissed_link",
      target: { domain: "link", key: "record", recordId: "link_1" },
      label: "Link",
      status: "dismissed",
      resolvedAt: "2026-12-13T23:24:40.000Z",
    };
    const state = {
      ...stored,
      reviewItems: [...stored.reviewItems, dismissed],
    };
    const build = (currentRunId: string | null) =>
      buildProfileSetupReviewItems({
        currentState: state,
        documentBundle: null,
        now: "2026-12-14T08:00:00.000Z",
        profile,
        candidates: [],
        searchPreferences: seed.searchPreferences,
        currentRunId,
      });

    expect(educationItems(build(REPLACEMENT_RUN))).toEqual([]);
    expect(build(REPLACEMENT_RUN)).toContainEqual(dismissed);
    // While no finished import is known (one still reading, or one that
    // failed), earlier suggestions stay as they were.
    expect(
      educationItems(build(null)).map((item) => item.sourceCandidateId),
    ).toEqual([refreshCandidate.id]);
  });

  test("distinct entries keep their own cards", () => {
    const seed = createSeed();
    const profile = profileWithBootcamp();
    const otherBootcamp = recordCandidate({
      id: "other_bootcamp",
      runId: REPLACEMENT_RUN,
      recordId: "education_4",
      value: { ...bootcampReading, schoolName: "Data Talks bootcamp" },
    });

    const items = buildProfileSetupReviewItems({
      currentState: null,
      documentBundle: null,
      now: "2026-12-14T08:00:00.000Z",
      profile,
      candidates: [replacementCandidate, otherBootcamp],
      searchPreferences: seed.searchPreferences,
      currentRunId: REPLACEMENT_RUN,
    });

    expect(
      educationItems(items).map((item) => [
        item.sourceCandidateId,
        item.target.recordId,
      ]),
    ).toEqual([
      [replacementCandidate.id, SAVED_BOOTCAMP_ID],
      [otherBootcamp.id, "education_4"],
    ]);
  });
});

describe("anchorImportedRecordsToSavedRecords", () => {
  test("keeps ids the model chose and leaves two readings of one record alone", () => {
    const profile = profileWithBootcamp();
    const explicit = recordCandidate({
      id: "explicit",
      runId: REPLACEMENT_RUN,
      // The model named the other saved school: its choice stands.
      recordId: "education_1",
      value: bootcampReading,
    });
    expect(
      anchorImportedRecordsToSavedRecords(profile, [explicit])[0]?.target,
    ).toEqual(explicit.target);

    const twins = [
      replacementCandidate,
      recordCandidate({
        id: "twin",
        runId: REPLACEMENT_RUN,
        recordId: "education_5",
        value: { ...bootcampReading, summary: "dropped out" },
      }),
    ];
    expect(
      anchorImportedRecordsToSavedRecords(profile, twins).map(
        (candidate) => candidate.target.recordId,
      ),
    ).toEqual(["education_3", "education_5"]);
  });

  test("points fresh ids at saved roles, links, languages and certificates", () => {
    const seed = createSeed();
    const profile: CandidateProfile = {
      ...seed.profile,
      spokenLanguages: [
        {
          id: "language_english",
          language: "English",
          proficiency: "C2",
          interviewPreference: false,
          notes: null,
        },
      ],
      certifications: [
        {
          id: "certification_azure_2025",
          name: "Azure Data Engineer Associate",
          issuer: null,
          issueDate: "2025",
          expiryDate: null,
          credentialUrl: null,
          isDraft: false,
        },
      ] as CandidateProfile["certifications"],
    };
    const anchored = anchorImportedRecordsToSavedRecords(profile, [
      recordCandidate({
        id: "role",
        runId: REPLACEMENT_RUN,
        section: "experience",
        label: "Experience",
        recordId: "experience_7",
        value: {
          companyName: "Signal Systems",
          title: "Senior systems designer",
          startDate: "2020-01",
          isCurrent: true,
          achievements: ["Led the design-system rollout to 12 teams."],
        },
      }),
      recordCandidate({
        id: "new_role",
        runId: REPLACEMENT_RUN,
        section: "experience",
        label: "Experience",
        recordId: "experience_8",
        value: {
          companyName: "Northwind",
          title: "Designer",
          startDate: "2016-01",
        },
      }),
      recordCandidate({
        id: "link",
        runId: REPLACEMENT_RUN,
        section: "link",
        label: "Link",
        recordId: "link_9",
        value: { label: "Portfolio", url: "alex.example.com/", kind: "portfolio" },
      }),
      recordCandidate({
        id: "language",
        runId: REPLACEMENT_RUN,
        section: "language",
        label: "Language",
        recordId: "language_1",
        value: { language: "english", proficiency: "C1" },
      }),
      recordCandidate({
        id: "certificate",
        runId: REPLACEMENT_RUN,
        section: "certification",
        label: "Certification",
        recordId: "certification_2",
        value: { name: "Azure Data Engineer Associate", issueDate: "2025" },
      }),
    ]);

    expect(
      Object.fromEntries(
        anchored.map((candidate) => [candidate.id, candidate.target.recordId]),
      ),
    ).toEqual({
      role: "experience_1",
      new_role: "experience_8",
      link: "link_1",
      language: "language_english",
      certificate: "certification_azure_2025",
    });
  });
});

describe("confirm, dismiss and edit on the surviving card", () => {
  function harness() {
    const seed = createSeed();
    const profile = profileWithBootcamp();
    const run = (id: string, trigger: "import" | "refresh", startedAt: string) =>
      ResumeImportRunSchema.parse({
        id,
        sourceResumeId: seed.profile.baseResume.id,
        sourceResumeFileName: "resume.pdf",
        trigger,
        status: "review_ready",
        startedAt,
        completedAt: startedAt,
        primaryParserKind: "plain_text",
        parserKinds: ["plain_text"],
        analysisProviderKind: "openai_compatible",
        analysisProviderLabel: "AI resume agent",
      });
    return createProfileServiceHarness({
      seed: {
        ...seed,
        profile,
        profileSetupState: storedTwoCardState(profile),
        resumeImportRuns: [
          run(REFRESH_RUN, "refresh", "2026-12-13T23:24:19.431Z"),
          run(REPLACEMENT_RUN, "import", "2026-12-13T23:24:35.798Z"),
        ],
        resumeImportFieldCandidates: [refreshCandidate, replacementCandidate],
      },
    });
  }

  async function openBootcampCard(
    profileWork: ReturnType<typeof harness>["profileWork"],
  ) {
    const cards = educationItems(
      (await profileWork.read()).profileSetupState.reviewItems,
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]?.target.recordId).toBe(SAVED_BOOTCAMP_ID);
    return cards[0]!;
  }

  test("Confirm updates the saved entry without adding a second one", async () => {
    const { profileWork, repository } = harness();
    const card = await openBootcampCard(profileWork);
    const source = (await profileWork.read()).profile.baseResume;

    await profileWork.applyProfileSetupReviewAction(card.id, "confirm");

    const after = await profileWork.read();
    expect(after.profile.baseResume).toEqual(source);
    const bootcamps = after.profile.education.filter((record) =>
      record.schoolName?.includes("Cloud Data"),
    );
    expect(bootcamps).toEqual([
      expect.objectContaining({ id: SAVED_BOOTCAMP_ID, summary: "not finished" }),
    ]);
    expect(educationItems(after.profileSetupState.reviewItems)).toEqual([]);
    expect(
      (await repository.getProfileSetupState()).reviewItems.find(
        (item) => item.id === card.id,
      )?.status,
    ).toBe("confirmed");
  });

  test("Dismiss closes the one card and it stays closed on the next read", async () => {
    const { profileWork } = harness();
    const card = await openBootcampCard(profileWork);

    await profileWork.applyProfileSetupReviewAction(card.id, "dismiss");

    for (let read = 0; read < 2; read += 1) {
      const after = await profileWork.read();
      expect(educationItems(after.profileSetupState.reviewItems)).toEqual([]);
      expect(
        after.profile.education.find((record) => record.id === SAVED_BOOTCAMP_ID)
          ?.summary,
      ).toBeNull();
    }
  });

  test("an edit to the saved entry resolves the card and is kept", async () => {
    const { profileWork } = harness();
    await openBootcampCard(profileWork);
    const before = await profileWork.read();

    await profileWork.saveProfile({
      ...before.profile,
      education: before.profile.education.map((record) =>
        record.id === SAVED_BOOTCAMP_ID
          ? { ...record, summary: "Left after six months" }
          : record,
      ),
    });

    for (let read = 0; read < 2; read += 1) {
      const after = await profileWork.read();
      expect(educationItems(after.profileSetupState.reviewItems)).toEqual([]);
      expect(
        after.profile.education.find((record) => record.id === SAVED_BOOTCAMP_ID)
          ?.summary,
      ).toBe("Left after six months");
    }
  });
});
