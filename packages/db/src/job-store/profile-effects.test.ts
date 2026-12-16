import { afterEach, expect, test } from "vitest";
import {
  CandidateCertificationSchema,
  CandidateEducationSchema,
  CandidateExperienceSchema,
  CandidateLanguageSchema,
  CandidateLinkSchema,
  CandidateProofBankEntrySchema,
  ResumeDraftIdentitySchema,
  ResumeDraftSchema,
} from "@nestor/contracts";
import { openJobStore, type JobStore } from "./job-store";
import { createProfileStore } from "./profile-store";
import { createPreferencesStore } from "./preferences-store";
import { createResumeStore } from "./resumes";
import { createApplicationStore } from "./applications";
const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function setup() {
  const store = openJobStore(":memory:");
  stores.push(store);
  const profile = createProfileStore(store),
    preferences = createPreferencesStore(store),
    resumes = createResumeStore(store);
  preferences.goals.patch({ fields: { tailoringMode: "balanced" } });
  for (const id of [1, 2, 3])
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url) VALUES(?,'shortlisted',1,'Analyst','Synthetic Employer','Berlin',1,1,'Board',?)`,
      )
      .run(id, `https://synthetic.test/jobs/${id}`);
  for (const id of [1, 2, 3])
    store
      .sql(
        "INSERT INTO job_details(job_id,description) VALUES(?,'Full synthetic description')",
      )
      .run(id);
  const draft = ResumeDraftSchema.parse({
    id: "draft",
    jobId: "1",
    status: "approved",
    templateId: "classic_ats",
    sections: [],
    createdAt: "2026-10-26T00:00:00.000Z",
    updatedAt: "2026-10-26T00:00:00.000Z",
    approvedAt: "2026-10-26T00:00:00.000Z",
  });
  for (const id of [1, 2]) {
    resumes.startWriting(id, "tailored");
    resumes.finishWriting(id, {
      ...draft,
      id: "draft-" + id,
      jobId: String(id),
    });
    resumes.approve(id, "C:/synthetic/approved.pdf");
  }
  store.sql("UPDATE jobs SET stage='applied' WHERE id=2").run();
  return { store, profile, preferences, resumes };
}

test.each([null, "github.com/riley-synthetic"])(
  "adding https to GitHub keeps Original and tailored approvals and waiting applications (saved link: %s)",
  (githubUrl) => {
    const { store, profile, resumes } = setup();
    profile.patch({ fields: { githubUrl: "github.com/riley-synthetic" } });
    store.sql("UPDATE jobs SET stage='shortlisted' WHERE id IN (1,3)").run();
    store.sql("DELETE FROM resumes WHERE job_id IN (1,3)").run();
    resumes.startWriting(1, "original");
    resumes.finishWriting(1, null);
    resumes.approve(1, null);
    resumes.startWriting(3, "tailored");
    resumes.finishWriting(
      3,
      ResumeDraftSchema.parse({
        id: "snapshot",
        jobId: "3",
        status: "needs_review",
        templateId: "classic_ats",
        identity: {
          fullName: "Riley Okafor",
          headline: "Analyst",
          location: "Berlin",
          githubUrl,
        },
        sections: [],
        createdAt: "2026-10-26T00:00:00.000Z",
        updatedAt: "2026-10-26T00:00:00.000Z",
      }),
    );
    resumes.approve(3, "C:/synthetic/approved.pdf");
    const applications = createApplicationStore(store);
    applications.applyJobs({ selection: { ids: [1, 3] } });
    for (let i = 0; i < 2; i++) {
      const work = applications.claimNext()!;
      applications.needsYou.request({
        applicationId: work.id,
        attempt: work.attempt,
        fieldKey: "notice",
        key: "notice",
        kind: "question",
        prompt: "Notice period?",
        input: "text",
        options: [],
        scope: {},
      });
    }
    const before = [resumes.get(1), resumes.get(3)];
    const waiting = applications.listApplications({ state: "needs_you" });
    const tasks = applications.needsYou.list();
    expect(waiting.rows).toHaveLength(2);
    expect(tasks.rows).toHaveLength(1);

    profile.patch({
      fields: { githubUrl: "https://github.com/riley-synthetic" },
    });

    expect([resumes.get(1), resumes.get(3)]).toEqual(before);
    expect([store.getJob(1)?.stage, store.getJob(3)?.stage]).toEqual([
      "resume",
      "resume",
    ]);
    expect(applications.listApplications({ state: "needs_you" })).toEqual(
      waiting,
    );
    expect(applications.needsYou.list()).toEqual(tasks);
    const answered = applications.needsYou.answer({
      id: tasks.rows[0]!.id,
      answer: "Two weeks",
      remember: false,
    });
    expect(answered).toEqual({ resolved: true, queued: 2 });
    expect(applications.claimNext()).not.toBeNull();
  },
);

test("a live Profile fallback revokes only the resume whose printed header changes; Apply keeps the file it took", () => {
  const { store, profile, resumes } = setup();
  profile.patch({ fields: { headline: "Analyst" } });
  for (const id of [1, 3]) {
    resumes.startWriting(id, "tailored");
    resumes.finishWriting(
      id,
      ResumeDraftSchema.parse({
        id: "draft-" + id,
        jobId: String(id),
        status: "needs_review",
        templateId: "classic_ats",
        identity: id === 1 ? null : { headline: "Reviewed headline" },
        sections: [],
        createdAt: "2026-10-26T00:00:00.000Z",
        updatedAt: "2026-10-26T00:00:00.000Z",
      }),
    );
    resumes.approve(id, "C:/synthetic/approved.pdf");
  }
  const kept = resumes.get(3);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [1, 3] } });
  const running = [applications.claimNext()!, applications.claimNext()!];
  const affected = running.find((row) => row.jobId === 1)!;
  const unaffected = running.find((row) => row.jobId === 3)!;
  profile.patch({ fields: { headline: "Senior Analyst" } });
  expect(resumes.get(1)?.approvedAt).toBeNull();
  expect(store.getJob(1)?.stage).toBe("shortlisted");
  expect(resumes.get(3)).toEqual(kept);
  expect(store.getJob(3)?.stage).toBe("resume");
  // Approval is the person's marker, not Apply's condition: taking it away
  // leaves running work on the file it already attached.
  expect(applications.getApplication(affected.id)?.state).toBe("running");
  expect(applications.getApplication(unaffected.id)?.state).toBe("running");
});

test("saved identity fields and intentionally cleared header fields keep the approved PDF after a Profile update", () => {
  const { profile, resumes } = setup();
  const draft = resumes.get(1)!.draft!;
  resumes.setLevel(1, "tailored");
  resumes.startWriting(1, "tailored");
  resumes.finishWriting(1, {
    ...draft,
    identity: ResumeDraftIdentitySchema.parse({
      fullName: "Reviewed Name",
      githubUrl: "github.com/reviewed",
    }),
  });
  resumes.approve(1, "C:/synthetic/approved.pdf");
  const before = resumes.get(1);
  profile.patch({
    fields: {
      fullName: "Updated Name",
      githubUrl: "https://github.com/updated",
    },
  });
  expect(resumes.get(1)).toEqual(before);
  profile.patch({
    fields: {
      headline: "A new fallback headline",
      currentLocation: "Another city",
    },
  });
  expect(resumes.get(1)).toEqual(before);
});

test("Profile links affect only live contact fallbacks, not reviewed snapshots", () => {
  const { profile, resumes } = setup();
  const before = resumes.get(1);
  profile.records.upsert({
    collection: "links",
    record: CandidateLinkSchema.parse({
      id: "github",
      kind: "github",
      url: "https://github.com/riley-synthetic",
    }),
  });
  expect(resumes.get(1)?.approvedAt).toBeNull();
  resumes.startWriting(1, "tailored");
  resumes.finishWriting(1, before!.draft);
  resumes.approve(1, "C:/synthetic/approved.pdf");
  profile.records.remove("links", "github");
  expect(resumes.get(1)?.approvedAt).toBeNull();
});

test("Profile body edits restart unreviewed writing while an approved Original stays fixed", () => {
  const { profile, resumes } = setup();
  resumes.setLevel(1, "original");
  resumes.startWriting(1, "original");
  resumes.finishWriting(1, null);
  resumes.approve(1, null);
  const original = resumes.get(1);
  resumes.startWriting(3, "tailored");
  profile.patch({ fields: { summary: "New evidence for the writer" } });
  expect(resumes.get(3)?.state).toBe("queued");
  expect(resumes.get(1)).toEqual(original);
  profile.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "work",
      title: "Analyst",
      companyName: "Synthetic",
    }),
  });
  expect(resumes.get(1)).toEqual(original);
});

test("a location policy change keeps earlier scores, drafts and application history", () => {
  const { store, preferences, resumes } = setup();
  store.setFit(
    [1, 2].map((id) => ({
      id,
      score: 90,
      summary: "Remote match",
      reasons: [],
      gaps: [],
    })),
  );
  const draft = resumes.get(1);
  expect(() =>
    store.transaction(() => {
      preferences.settings.patch({
        fields: { "aiBehavior.jobSearch.remoteCountsAsAnyLocation": false },
      });
      throw Error("Abort");
    }),
  ).toThrow("Abort");
  expect(store.getJob(1)?.fitScore).toBe(90);
  preferences.settings.patch({
    fields: { "aiBehavior.jobSearch.remoteCountsAsAnyLocation": false },
  });
  // The runner synchronizes the new context before taking fit work.
  // Resume and applied rows keep their locked scores without background rescoring.
  store.syncFitContext("new-location-policy");
  expect(store.getJob(1)).toMatchObject({
    fitScore: 90,
    fit: { summary: "Remote match" },
    fitStale: false,
    stage: "resume",
  });
  expect(store.unscoredJobIds(10)).not.toContain(1);
  expect(store.unscoredJobIds(10)).not.toContain(2);
  expect(store.getJob(2)).toMatchObject({ fitScore: 90, fitStale: false });
  expect(resumes.get(1)).toEqual(draft);
});

test("a changed live header invalidates approval atomically; snapshot history stays intact", () => {
  const { store, profile, resumes } = setup();
  expect(() =>
    store.transaction(() => {
      profile.patch({ fields: { headline: "Must roll back" } });
      throw Error("Abort");
    }),
  ).toThrow("Abort");
  expect(resumes.get(1)?.approvedAt).not.toBeNull();
  expect(profile.overview().fields.headline).not.toBe("Must roll back");
  profile.patch({ fields: { headline: "Senior Analyst" } });
  expect(resumes.get(1)).toMatchObject({
    state: "queued",
    approvedAt: null,
    pdfPath: null,
    draft: {
      status: "stale",
      approvedAt: null,
    },
  });
  expect(resumes.get(1)?.draft?.staleReason).toContain("Profile details");
  expect(store.getJob(1)?.stage).toBe("shortlisted");
  expect(resumes.get(2)?.approvedAt).not.toBeNull();
  resumes.startWriting(1, "tailored");
  resumes.finishWriting(
    1,
    ResumeDraftSchema.parse({
      ...resumes.get(2)!.draft,
      id: "fresh",
      jobId: "1",
    }),
  );
  resumes.approve(1, "C:/synthetic/new.pdf");
  const before = resumes.get(1);
  profile.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "work",
      title: "Analyst",
      companyName: "Synthetic Employer",
      workMode: [],
    }),
  });
  expect(resumes.get(1)).toEqual(before);
});

test.each([
  { resumeFormat: "docx" as const },
  { fontPreset: "space_grotesk_display" as const },
])("resume Settings changes invalidate approval: %j", (fields) => {
  const { preferences, resumes } = setup();
  preferences.settings.patch({ fields });
  expect(resumes.get(1)).toMatchObject({
    approvedAt: null,
    draft: {
      status: "stale",
    },
  });
  expect(resumes.get(1)?.draft?.staleReason).toContain("Resume settings");
  expect(resumes.get(2)?.approvedAt).not.toBeNull();
});

test("changing the default pins active queued jobs and preserves a reviewed job's own level", () => {
  const { preferences, resumes, store } = setup();
  preferences.settings.patch({
    fields: { resumeApplicationMode: "original_resume" },
  });
  expect(resumes.get(1)?.level).toBe("tailored");
  expect(resumes.get(3)).toMatchObject({ level: "tailored", state: "queued" });
  store
    .sql(
      `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url) VALUES(4,'shortlisted',1,'Analyst','Synthetic Employer','Berlin',1,1,'Board','https://synthetic.test/jobs/4')`,
    )
    .run();
  preferences.settings.patch({
    fields: { resumeApplicationMode: "tailored_per_job" },
  });
  expect(resumes.get(4)?.level).toBe("original");
  expect(resumes.get(3)?.level).toBe("tailored");
});

test("mirrored application email and phone follow their primary facts; deliberate alternatives stay", () => {
  const { profile } = setup();
  profile.patch({
    fields: {
      email: "old@example.test",
      phone: "+49 123",
      "applicationIdentity.preferredEmail": "old@example.test",
      "applicationIdentity.preferredPhone": "+49 123",
    },
  });
  profile.patch({ fields: { email: "new@example.test", phone: "+49 456" } });
  expect(profile.read().applicationIdentity).toMatchObject({
    preferredEmail: "new@example.test",
    preferredPhone: "+49 456",
  });
  profile.patch({
    fields: {
      "applicationIdentity.preferredEmail": "applications@example.test",
    },
  });
  profile.patch({ fields: { email: "latest@example.test" } });
  expect(profile.read().applicationIdentity.preferredEmail).toBe(
    "applications@example.test",
  );
});

test("backupPhone-only and other non-rendered profile edits produce zero resume re-queues across approved and unapproved resumes", () => {
  const { store, profile, resumes } = setup();
  profile.patch({
    fields: {
      fullName: "Alex Rivera",
      email: "alex@example.test",
      phone: "+1 202 555 0101",
      headline: "Senior Analyst",
    },
  });
  profile.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "exp-active",
      title: "Senior Analyst",
      companyName: "Synthetic Corp",
      achievements: ["Built forecasting pipeline"],
      isDraft: false,
    }),
  });
  profile.records.upsert({
    collection: "certifications",
    record: CandidateCertificationSchema.parse({
      id: "cert-active",
      name: "SQL Professional",
      issuer: "Data Guild",
      isDraft: false,
    }),
  });
  profile.records.upsert({
    collection: "spokenLanguages",
    record: CandidateLanguageSchema.parse({
      id: "lang-en",
      language: "English",
      proficiency: "Fluent",
      interviewPreference: true,
      notes: "Primary language",
    }),
  });
  profile.records.upsert({
    collection: "proofBank",
    record: CandidateProofBankEntrySchema.parse({
      id: "proof-1",
      title: "Forecasting proof",
      claim: "Reduced forecast error by 18%",
      heroMetric: "18%",
      supportingContext: "Quarterly revenue model",
    }),
  });
  profile.records.upsert({
    collection: "links",
    record: CandidateLinkSchema.parse({
      id: "link-github",
      label: "GitHub",
      url: "https://github.com/alex-synthetic",
      kind: "github",
      isDraft: false,
    }),
  });

  // Job 1: approved tailored resume (stage='resume'); Job 3: unapproved ready tailored resume (stage='shortlisted').
  // Job 4: unapproved writing tailored resume; Job 5: approved original resume.
  for (const id of [4, 5]) {
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url) VALUES(?,'shortlisted',1,'Analyst','Synthetic Employer','Berlin',1,1,'Board',?)`,
      )
      .run(id, `https://synthetic.test/jobs/${id}`);
    store
      .sql(
        "INSERT INTO job_details(job_id,description) VALUES(?,'Full synthetic description')",
      )
      .run(id);
  }
  const makeDraft = (id: number) =>
    ResumeDraftSchema.parse({
      id: `draft-${id}`,
      jobId: String(id),
      status: "draft",
      templateId: "classic_ats",
      identity: null,
      sections: [],
      createdAt: "2026-10-26T00:00:00.000Z",
      updatedAt: "2026-10-26T00:00:00.000Z",
    });
  resumes.startWriting(1, "tailored");
  resumes.finishWriting(1, makeDraft(1));
  resumes.approve(1, "C:/synthetic/approved-1.pdf");
  resumes.startWriting(3, "tailored");
  resumes.finishWriting(3, makeDraft(3));
  resumes.startWriting(4, "tailored");
  resumes.startWriting(5, "original");
  resumes.finishWriting(5, null);
  resumes.approve(5, null);

  const snapshot = () => ({
    job1: resumes.get(1),
    job3: resumes.get(3),
    job4: resumes.get(4),
    job5: resumes.get(5),
    stages: [1, 3, 4, 5].map((id) => store.getJob(id)?.stage),
  });
  const before = snapshot();

  // 1. backupPhone edits (set, change, replace, clear) must cause ZERO re-queues.
  profile.patch({ fields: { backupPhone: "+44 7700 900123" } });
  expect(snapshot()).toEqual(before);
  profile.patch({ fields: { backupPhone: "+44 7700 900456" } });
  expect(snapshot()).toEqual(before);
  profile.replace({ ...profile.read(), backupPhone: "+44 7700 900789" });
  expect(snapshot()).toEqual(before);
  profile.patch({ fields: { backupPhone: null } });
  expect(snapshot()).toEqual(before);

  // 2. Non-rendered scalar & list fields must cause ZERO re-queues.
  profile.patch({
    fields: {
      secondaryEmail: "alt@example.test",
      streetAddress: "123 Synthetic Ave",
      postalCode: "10115",
      dateOfBirth: "1994-05-01",
      timeZone: "Europe/Berlin",
      currentCity: "Berlin",
      currentRegion: "Berlin",
      currentCountry: "Germany",
      "workEligibility.requiresVisaSponsorship": false,
      "workEligibility.willingToRelocate": true,
      "workEligibility.noticePeriodDays": 30,
      "workEligibility.workAuthorizationInOwnWords": "Authorized across EU.",
      // Setting preferred contacts equal to primary contacts keeps rendered header identical.
      "applicationIdentity.preferredEmail": "alex@example.test",
      "applicationIdentity.preferredPhone": "+1 202 555 0101",
    },
    lists: {
      citizenshipCountries: ["Germany"],
      "workEligibility.authorizedWorkCountries": ["Germany", "Austria"],
      "workEligibility.preferredRelocationRegions": ["EU"],
      // Pointing preferredLinkIds at an absent id keeps rendered header identical.
      "applicationIdentity.preferredLinkIds": ["nonexistent-link"],
    },
  });
  expect(snapshot()).toEqual(before);

  // 3. isDraft: true records (upsert, edit, reorder, remove) must cause ZERO re-queues.
  profile.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "exp-draft",
      title: "Unfinished Role",
      companyName: "Draft Co",
      isDraft: true,
    }),
  });
  profile.records.upsert({
    collection: "experiences",
    record: CandidateExperienceSchema.parse({
      id: "exp-draft",
      title: "Unfinished Role Edited",
      companyName: "Draft Co",
      isDraft: true,
    }),
  });
  profile.records.reorder("experiences", ["exp-draft", "exp-active"]);
  profile.records.remove("experiences", "exp-draft");
  profile.records.upsert({
    collection: "education",
    record: CandidateEducationSchema.parse({
      id: "edu-draft",
      schoolName: "Draft University",
      isDraft: true,
    }),
  });
  profile.records.remove("education", "edu-draft");
  profile.records.upsert({
    collection: "links",
    record: CandidateLinkSchema.parse({
      id: "link-draft",
      kind: "portfolio",
      url: "https://draft.example.test",
      isDraft: true,
    }),
  });
  profile.records.remove("links", "link-draft");
  expect(snapshot()).toEqual(before);

  // 4. Non-rendered metadata edits on active records must cause ZERO re-queues.
  const activeExp = profile.records.get("experiences", "exp-active")!;
  if (activeExp.collection !== "experiences") throw new Error("expected exp");
  profile.records.upsert({
    collection: "experiences",
    record: {
      ...activeExp.record,
      companyUrl: "https://synthetic.example.test",
    },
  });
  const activeCert = profile.records.get("certifications", "cert-active")!;
  if (activeCert.collection !== "certifications")
    throw new Error("expected cert");
  profile.records.upsert({
    collection: "certifications",
    record: {
      ...activeCert.record,
      credentialUrl: "https://certs.example.test/1",
    },
  });
  const activeLang = profile.records.get("spokenLanguages", "lang-en")!;
  if (activeLang.collection !== "spokenLanguages")
    throw new Error("expected lang");
  profile.records.upsert({
    collection: "spokenLanguages",
    record: {
      ...activeLang.record,
      interviewPreference: false,
      notes: "Updated private note",
    },
  });
  const activeProof = profile.records.get("proofBank", "proof-1")!;
  if (activeProof.collection !== "proofBank") throw new Error("expected proof");
  profile.records.upsert({
    collection: "proofBank",
    record: {
      ...activeProof.record,
      roleFamilies: ["analytics"],
      linkIds: ["link-github"],
    },
  });
  const activeLink = profile.records.get("links", "link-github")!;
  if (activeLink.collection !== "links") throw new Error("expected link");
  profile.records.upsert({
    collection: "links",
    record: { ...activeLink.record, label: "My GitHub Profile" },
  });
  profile.records.upsert({
    collection: "links",
    record: CandidateLinkSchema.parse({
      id: "link-other",
      label: "Other Note Link",
      url: "https://other.example.test",
      kind: "other",
      isDraft: false,
    }),
  });
  profile.records.remove("links", "link-other");
  expect(snapshot()).toEqual(before);
});

test.each([
  {
    name: "fullName",
    edit: (profile: ReturnType<typeof createProfileStore>) =>
      profile.patch({ fields: { fullName: "Alex M. Rivera" } }),
    invalidatesApproved: true,
  },
  {
    name: "phone",
    edit: (profile: ReturnType<typeof createProfileStore>) =>
      profile.patch({ fields: { phone: "+1 202 555 0199" } }),
    invalidatesApproved: true,
  },
  {
    name: "email",
    edit: (profile: ReturnType<typeof createProfileStore>) =>
      profile.patch({ fields: { email: "alex.new@example.test" } }),
    invalidatesApproved: true,
  },
  {
    name: "headline",
    edit: (profile: ReturnType<typeof createProfileStore>) =>
      profile.patch({ fields: { headline: "Staff Data Analyst" } }),
    invalidatesApproved: true,
  },
  {
    name: "experience achievements",
    edit: (profile: ReturnType<typeof createProfileStore>) => {
      const current = profile.records.get("experiences", "exp-1")!;
      if (current.collection !== "experiences") throw new Error("expected exp");
      profile.records.upsert({
        collection: "experiences",
        record: {
          ...current.record,
          achievements: ["Built forecasting pipeline", "Cut latency by 40%"],
        },
      });
    },
    invalidatesApproved: false,
  },
  {
    name: "proofBank title",
    edit: (profile: ReturnType<typeof createProfileStore>) => {
      const current = profile.records.get("proofBank", "proof-1")!;
      if (current.collection !== "proofBank") throw new Error("expected proof");
      profile.records.upsert({
        collection: "proofBank",
        record: { ...current.record, title: "Updated proof title" },
      });
    },
    invalidatesApproved: false,
  },
  {
    name: "proofBank projectIds",
    edit: (profile: ReturnType<typeof createProfileStore>) => {
      const current = profile.records.get("proofBank", "proof-1")!;
      if (current.collection !== "proofBank") throw new Error("expected proof");
      profile.records.upsert({
        collection: "proofBank",
        record: { ...current.record, projectIds: ["proj-1"] },
      });
    },
    invalidatesApproved: false,
  },
  {
    name: "proofBank employer provenance",
    edit: (profile: ReturnType<typeof createProfileStore>) => {
      const current = profile.records.get("proofBank", "proof-1")!;
      if (current.collection !== "proofBank") throw new Error("expected proof");
      profile.records.upsert({
        collection: "proofBank",
        record: {
          ...current.record,
          experienceId: "exp-1",
          employerName: "Synthetic Corp",
          roleTitle: "Senior Analyst",
        },
      });
    },
    invalidatesApproved: false,
  },
  {
    name: "rendered links",
    edit: (profile: ReturnType<typeof createProfileStore>) =>
      profile.records.upsert({
        collection: "links",
        record: CandidateLinkSchema.parse({
          id: "portfolio",
          kind: "portfolio",
          url: "https://portfolio.alex-rivera.example.test",
          isDraft: false,
        }),
      }),
    invalidatesApproved: true,
  },
])(
  "rendered/written input edit ($name) still invalidates and re-queues resumes properly",
  ({ edit, invalidatesApproved }) => {
    const { store, profile, resumes } = setup();
    profile.patch({
      fields: {
        fullName: "Alex Rivera",
        email: "alex@example.test",
        phone: "+1 202 555 0101",
        headline: "Senior Analyst",
      },
    });
    profile.records.upsert({
      collection: "experiences",
      record: CandidateExperienceSchema.parse({
        id: "exp-1",
        title: "Senior Analyst",
        companyName: "Synthetic Corp",
        achievements: ["Built forecasting pipeline"],
        isDraft: false,
      }),
    });
    profile.records.upsert({
      collection: "proofBank",
      record: CandidateProofBankEntrySchema.parse({
        id: "proof-1",
        title: "Forecasting win",
        claim: "Cut query latency by 40%",
        heroMetric: "40%",
      }),
    });
    const makeDraft = (id: number) =>
      ResumeDraftSchema.parse({
        id: `draft-${id}`,
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        identity: null,
        sections: [],
        createdAt: "2026-10-26T00:00:00.000Z",
        updatedAt: "2026-10-26T00:00:00.000Z",
      });
    // Job 1: approved with null identity (inherits live Profile header).
    // Job 3: unapproved ready tailored resume.
    resumes.startWriting(1, "tailored");
    resumes.finishWriting(1, makeDraft(1));
    resumes.approve(1, "C:/synthetic/approved-1.pdf");
    resumes.startWriting(3, "tailored");
    resumes.finishWriting(3, makeDraft(3));

    edit(profile);

    // Unapproved tailored resume is always re-queued when rendered/written inputs change.
    expect(resumes.get(3)?.state).toBe("queued");
    if (invalidatesApproved) {
      expect(resumes.get(1)?.state).toBe("queued");
      expect(resumes.get(1)?.approvedAt).toBeNull();
      expect(store.getJob(1)?.stage).toBe("shortlisted");
    } else {
      expect(resumes.get(1)?.state).toBe("ready");
      expect(resumes.get(1)?.approvedAt).not.toBeNull();
      expect(store.getJob(1)?.stage).toBe("resume");
    }
  },
);

test("setResumeSource text transitions: absent-row -> null causes 0 invalidations; non-null -> null invalidates", () => {
  const { store, profile, resumes } = setup();
  const makeDraft = (id: number) =>
    ResumeDraftSchema.parse({
      id: `draft-${id}`,
      jobId: String(id),
      status: "draft",
      templateId: "classic_ats",
      identity: null,
      sections: [],
      createdAt: "2026-10-26T00:00:00.000Z",
      updatedAt: "2026-10-26T00:00:00.000Z",
    });
  // Ensure profile_resume_text starts with no row at all.
  store.sql("DELETE FROM profile_resume_text").run();
  resumes.startWriting(3, "tailored");
  resumes.finishWriting(3, makeDraft(3));

  const currentSource = profile.read().baseResume;
  expect(currentSource.textContent).toBeNull();
  const beforeAbsent = {
    job1: resumes.get(1),
    job3: resumes.get(3),
    stage1: store.getJob(1)?.stage,
  };

  // Absent row -> textContent: null must produce 0 invalidations.
  profile.setResumeSource({ ...currentSource, textContent: null });
  expect({
    job1: resumes.get(1),
    job3: resumes.get(3),
    stage1: store.getJob(1)?.stage,
  }).toEqual(beforeAbsent);

  // Set non-null textContent -> invalidates resumes.
  profile.setResumeSource({
    ...currentSource,
    textContent: "Extracted resume text with projects and skills.",
  });
  expect(resumes.get(1)?.state).toBe("queued");
  expect(resumes.get(1)?.approvedAt).toBeNull();
  expect(resumes.get(3)?.state).toBe("queued");

  // Re-ready and re-approve both resumes so we can verify non-null -> null transition.
  resumes.startWriting(1, "tailored");
  resumes.finishWriting(1, makeDraft(1));
  resumes.approve(1, "C:/synthetic/approved-1.pdf");
  resumes.startWriting(3, "tailored");
  resumes.finishWriting(3, makeDraft(3));
  expect(resumes.get(1)?.approvedAt).not.toBeNull();
  expect(resumes.get(3)?.state).toBe("ready");

  // Non-null textContent -> null MUST invalidate both approved and unapproved resumes.
  profile.setResumeSource({ ...currentSource, textContent: null });
  expect(resumes.get(1)?.state).toBe("queued");
  expect(resumes.get(1)?.approvedAt).toBeNull();
  expect(store.getJob(1)?.stage).toBe("shortlisted");
  expect(resumes.get(3)?.state).toBe("queued");
});
