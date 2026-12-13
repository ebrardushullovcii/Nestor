import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  type CandidateProfile,
  type ResumeImportTextStage,
} from "@nestor/contracts";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import {
  createAiClient,
  createFreshStartSeedProfile,
  createProfileServiceHarness,
  createSeed,
} from "../profile-service.test-support";
import {
  createStageCandidate,
  createTestBundle,
} from "../resume-import.test-support";

// The person corrects their profile while the optional shared_memory reader
// is still running. Its late reading must not turn that correction into a
// reason to throw away the analysis, nor into an overwrite of the correction,
// and copies of the same file must keep every correction.

const TEXT = [
  "Tom Wieczorek-Hale",
  "Data Engineer / Analytics Engineer",
  "tom.wh@mail.example | +31 10 555 0147 | Rotterdam, NL",
  "Skills: Python, SQL, dbt, Airflow, JS",
  "Experience: Senior Data Engineer at Havenlijn Logistics (2022-09 - Present); Bartender at De Gouden Kroon (2016-06 - 2019-08)",
].join("\n");
const DIGEST = createHash("sha256").update(TEXT, "utf8").digest("hex");

type Candidate = ReturnType<typeof createStageCandidate>;

function said(
  section: Candidate["target"]["section"],
  key: string,
  value: Candidate["value"],
  recordId: string | null = null,
): Candidate {
  return createStageCandidate({
    target: { section, key, recordId },
    label: key,
    value,
    confidence: 0.96,
    overall: 0.96,
    recommendation: "auto_apply",
    sourceBlockIds: ["page_1_block_3"],
  });
}

function outputs(
  preferredPhone: string,
): Partial<Record<ResumeImportTextStage, Candidate[]>> {
  return {
    identity_summary: [
      said("identity", "fullName", "Tom Wieczorek-Hale"),
      said("identity", "headline", "Data Engineer / Analytics Engineer"),
      said("contact", "email", "tom.wh@mail.example"),
      said("contact", "phone", "+31 10 555 0147"),
      said("location", "currentLocation", "Rotterdam, NL"),
      said("location", "currentCity", "Rotterdam"),
      said("location", "currentRegion", null),
      said("location", "currentCountry", "Netherlands"),
    ],
    experience: [
      said(
        "experience",
        "record",
        {
          companyName: "Havenlijn Logistics",
          title: "Senior Data Engineer",
          startDate: "2022-09",
          endDate: null,
          isCurrent: true,
          achievements: ["Rebuilt shipment ETA pipeline."],
        },
        "exp_havenlijn",
      ),
      said(
        "experience",
        "record",
        {
          companyName: "De Gouden Kroon",
          title: "Bartender",
          startDate: "2016-06",
          endDate: "2019-08",
          isCurrent: false,
          achievements: ["Part-time hospitality work while studying."],
        },
        "exp_kroon",
      ),
    ],
    background: [
      said("skill", "skills", ["Python", "SQL", "dbt", "Airflow", "JS"]),
    ],
    shared_memory: [
      said("application_identity", "preferredPhone", preferredPhone),
      said("application_identity", "preferredEmail", "tom.wh@mail.example"),
      said(
        "proof_point",
        "record",
        {
          title: "Shipment ETA",
          claim: "Rebuilt shipment ETA pipeline.",
          employerName: "Havenlijn Logistics",
          roleTitle: "Senior Data Engineer",
        },
        "proof_eta",
      ),
    ],
  };
}

function freshSeed() {
  const fresh: CandidateProfile = {
    ...createFreshStartSeedProfile(),
    experiences: [],
    projects: [],
    links: [],
    education: [],
    certifications: [],
    proofBank: [],
    skills: [],
    spokenLanguages: [],
  };
  return { ...createSeed(), profile: fresh };
}

function gatedModel(preferredPhone: string) {
  const ai = createAiClient();
  let model = "scripted-model-v1";
  let openGate: () => void = () => undefined;
  let gate: Promise<void> = Promise.resolve();
  const client: JobFinderAiClient = {
    ...ai,
    getStatus: () => ({
      ...ai.getStatus(),
      kind: "openai_compatible",
      model,
      label: `Scripted (${model})`,
    }),
    extractResumeImportStage: async (input) => {
      if (input.stage === "shared_memory") await gate;
      return {
        stage: input.stage,
        analysisProviderKind: "openai_compatible",
        analysisProviderLabel: `Scripted (${model})`,
        candidates: outputs(preferredPhone)[input.stage] ?? [],
        notes: [],
      };
    },
  };
  return {
    client,
    holdSharedMemory() {
      gate = new Promise((resolve) => (openGate = resolve));
    },
    releaseSharedMemory: () => openGate(),
    useModel(next: string) {
      model = next;
    },
  };
}

async function setUpCorrectedImport(preferredPhoneReading = "+31 10 555 0147") {
  const seed = freshSeed();
  const model = gatedModel(preferredPhoneReading);
  const extract = vi.spyOn(model.client, "extractResumeImportStage");
  const { profileWork, repository } = createProfileServiceHarness({
    seed,
    aiClient: model.client,
  });
  const sharedMemoryRead = (runId: string) =>
    vi.waitFor(async () => {
      const run = (await repository.listResumeImportRuns({})).find(
        (entry) => entry.id === runId,
      );
      expect(
        run?.timing?.textStages.some(
          (stage) => stage.stage === "shared_memory",
        ),
      ).toBe(true);
    });
  const upload = (id: string, fileName: string) =>
    profileWork.runResumeImport({
      baseResume: {
        ...seed.profile.baseResume,
        id,
        fileName,
        storagePath: `/tmp/${id}_${fileName}`,
        sha256: DIGEST,
        textContent: TEXT,
        extractionStatus: "not_started",
        lastAnalyzedAt: null,
      },
      documentBundle: createTestBundle({ fullText: TEXT }),
    });

  model.holdSharedMemory();
  const first = await upload("resume_first", "tom-cv.pdf");
  const firstRunId = first.latestResumeImportRun!.id;
  expect(first.profile.experiences).toHaveLength(2);
  expect(first.profile.skills).toContain("JS");
  expect(first.profile).toMatchObject({
    currentCity: "Rotterdam",
    currentRegion: null,
    currentCountry: "Netherlands",
  });

  // Corrections land while shared_memory is still reading.
  await profileWork.saveProfile(
    CandidateProfileSchema.parse({
      ...first.profile,
      phone: "+31 10 555 0199",
      email: "updated@mail.example",
      skills: first.profile.skills.filter((skill) => skill !== "JS"),
      experiences: first.profile.experiences
        .filter((role) => role.companyName !== "De Gouden Kroon")
        .map((role) => ({ ...role, title: "Senior Data Engineer (Logistics)" })),
    }),
  );
  model.releaseSharedMemory();
  await sharedMemoryRead(firstRunId);
  const lateReading = await repository.listResumeImportFieldCandidates({
    runId: firstRunId,
  });
  const preferredEmail = lateReading.find(
    (candidate) => candidate.target.key === "preferredEmail",
  );
  expect(preferredEmail?.resolution).toBe("rejected");
  const corrected = await repository.getProfile();
  expectCorrectionsKept(corrected);

  const pendingKeys = async () => {
    await profileWork.refreshProfileSetup();
    return (await repository.getProfileSetupState()).reviewItems
      .filter((item) => item.status === "pending")
      .map((item) => item.target.key)
      .sort();
  };

  return {
    model,
    profileWork,
    extract,
    upload,
    firstRunId,
    pendingKeys,
    repository,
    sharedMemoryRead,
  };
}

function expectCorrectionsKept(profile: CandidateProfile) {
  expect(profile).toMatchObject({
    currentCity: "Rotterdam",
    currentRegion: null,
    currentCountry: "Netherlands",
  });
  expect(profile.phone).toBe("+31 10 555 0199");
  expect(profile.applicationIdentity.preferredPhone ?? profile.phone).toBe(
    profile.phone,
  );
  expect(profile.email).toBe("updated@mail.example");
  expect(profile.applicationIdentity.preferredEmail ?? profile.email).toBe(
    profile.email,
  );
  expect(profile.skills).not.toContain("JS");
  expect(profile.experiences.map((role) => role.companyName)).toEqual([
    "Havenlijn Logistics",
  ]);
  expect(profile.experiences[0]?.title).toBe("Senior Data Engineer (Logistics)");
  expect(profile.proofBank).toMatchObject([
    { title: "Shipment ETA", experienceId: profile.experiences[0]?.id },
  ]);
}

describe("a correction saved while the import is still reading", () => {
  test("a requested fresh reading remembers the original corrections without reusing the analysis", async () => {
    const { profileWork, pendingKeys, extract, repository, sharedMemoryRead } =
      await setUpCorrectedImport();
    const originalReviews = await pendingKeys();
    const originalCalls = extract.mock.calls.length;
    const refreshed = await profileWork.analyzeProfileFromResume();
    expect(refreshed.latestResumeImportRun).toMatchObject({
      trigger: "refresh",
      analysisCacheHit: false,
    });
    await sharedMemoryRead(refreshed.latestResumeImportRun!.id);
    expect(extract.mock.calls.length).toBeGreaterThan(originalCalls);
    expectCorrectionsKept(await repository.getProfile());
    expect(await pendingKeys()).toEqual(originalReviews);
  });

  test("a genuinely different application phone is still offered once", async () => {
    const { pendingKeys } = await setUpCorrectedImport("+31 10 555 0195");
    expect(
      (await pendingKeys()).filter((key) => key === "preferredPhone"),
    ).toHaveLength(1);
  });

  test("same-file copies reuse the first reading and keep every correction and pending question", async () => {
    const { extract, upload, firstRunId, pendingKeys } =
      await setUpCorrectedImport();
    const callsAfterFirst = extract.mock.calls.length;
    const pendingBefore = await pendingKeys();
    expect(pendingBefore).not.toContain("preferredPhone");
    expect(pendingBefore).not.toContain("preferredEmail");

    for (const [id, fileName] of [
      ["resume_same", "tom-cv.pdf"],
      ["resume_renamed", "tom-cv (1).pdf"],
    ] as const) {
      const copy = await upload(id, fileName);
      expect(copy.latestResumeImportRun).toMatchObject({
        analysisCacheHit: true,
        analysisCacheSourceRunId: firstRunId,
      });
      expectCorrectionsKept(copy.profile);
      expect(await pendingKeys()).toEqual(pendingBefore);
    }
    expect(extract).toHaveBeenCalledTimes(callsAfterFirst);
  });

  test("a reading that must be regenerated still keeps every correction", async () => {
    const { model, upload, pendingKeys, repository, sharedMemoryRead } =
      await setUpCorrectedImport();
    const pendingBefore = await pendingKeys();

    model.useModel("scripted-model-v2");
    const reread = await upload("resume_new_model", "tom-cv (1).pdf");
    expect(reread.latestResumeImportRun?.analysisCacheHit).toBe(false);
    await sharedMemoryRead(reread.latestResumeImportRun!.id);
    expectCorrectionsKept(reread.profile);
    expectCorrectionsKept(await repository.getProfile());
    expect(await pendingKeys()).toEqual(pendingBefore);
  });
});
