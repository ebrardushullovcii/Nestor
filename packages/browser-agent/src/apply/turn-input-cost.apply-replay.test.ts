import {
  CandidateProfileSchema,
  CandidateReusableAnswerSchema,
  type CandidateApplicationHistory,
} from "@nestor/contracts";
import { expect, test } from "vitest";
import {
  applicationFacts,
  relevantSavedAnswers,
  serializeApplicationData,
  storedFacts,
} from "./application-facts";
import { applicationModelFactsMessages } from "./model-facts";
import type { ApplyAnswerSources } from "./types";

function sources(): ApplyAnswerSources {
  return {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      fullName: "Robin Example",
      firstName: "Robin",
      middleName: "Jade",
      lastName: "Example",
      email: "robin@example.test",
      phone: "+49 30 12345678",
      currentCity: "Berlin",
      currentCountry: "Germany",
      timeZone: "Europe/Berlin",
      yearsExperience: 4,
      githubUrl: "https://github.com/robin-example",
      linkedinUrl: "https://www.linkedin.com/in/robin-example",
      portfolioUrl: "https://robin.example.test",
      personalWebsiteUrl: "https://robin.example.test",
      experiences: Array.from({ length: 4 }, (_, index) => ({
        id: `role-${index}`,
        companyName: `Example Workshop ${index}`,
        title: "Platform Engineer",
        summary:
          `Role ${index}: ` +
          "Maintained services and documented deployment procedures. ".repeat(
            16,
          ),
        startDate: "2021-01",
        endDate: "2024-01",
      })),
      baseResume: {
        id: "synthetic",
        fileName: "resume.pdf",
        uploadedAt: "2026-10-27T00:00:00Z",
        textContent: "Maintained internal deployment documentation. ".repeat(
          240,
        ),
        extractionStatus: "ready",
      },
    }),
    resumeText: "Maintained internal deployment documentation. ".repeat(240),
    posting: {
      title: "Platform Engineer",
      company: "Example Workshop",
      location: "Germany",
      description: "Maintain internal platform services. ".repeat(80),
    },
    reusableAnswers: Array.from({ length: 18 }, (_, index) =>
      CandidateReusableAnswerSchema.parse({
        id: `saved-${index}`,
        kind: "other",
        label: `Recorded work practice ${index}`,
        question: `Describe your recorded work practice ${index}`,
        answer:
          `Practice ${index}: ` +
          "Documented a repeatable process for reviewing service health. ".repeat(
            12,
          ),
      }),
    ),
    documents: [],
  };
}

interface CatalogRow {
  id: string;
  value?: string;
  at?: string;
}
function dereference(facts: Record<string, unknown>, row: CatalogRow): unknown {
  if (!row.at) return row.value;
  return row.at
    .slice(1)
    .split("/")
    .reduce<unknown>((value, part) => {
      const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
      return value && typeof value === "object"
        ? (value as Record<string, unknown>)[key]
        : undefined;
    }, facts);
}

function messageData<T = Record<string, unknown>>(message: string): T {
  return JSON.parse(message.slice(message.indexOf("\n") + 1)) as T;
}

test("the smaller model catalog preserves every fact, source id and record relationship", () => {
  const input = sources();
  const before = JSON.stringify(input);
  const messages = applicationModelFactsMessages(input, true);
  const { storedFactCatalog, ...facts } = messageData(messages.owner);
  const catalog = storedFactCatalog as CatalogRow[];
  const savedAnswers = messageData<
    ReturnType<typeof applicationFacts>["savedAnswers"]
  >(messages.savedAnswers!);
  expect({
    ...facts,
    savedAnswers,
    ...messageData(messages.job),
    applicationHistory: {},
  }).toEqual(
    JSON.parse(
      serializeApplicationData(applicationFacts(input, { payDisclosed: true })),
    ),
  );
  const selected = relevantSavedAnswers(input.reusableAnswers);
  // Every confirmed saved answer reaches the model; none is cut for length.
  expect(selected).toHaveLength(
    input.reusableAnswers.filter((answer) => !answer.needsConfirmation).length,
  );
  const original = storedFacts(
    { ...input, reusableAnswers: selected },
    { payDisclosed: true },
  );
  expect(
    catalog.map((row) => ({
      id: row.id,
      value: dereference(facts, row),
    })),
  ).toEqual(
    original
      .filter((row) => row.sourceKind !== "answer_library")
      .map((row) => ({ id: row.sourceId, value: row.value })),
  );
  expect(
    savedAnswers.map((entry) => ({
      id: entry.storedFactId,
      value: entry.answer,
    })),
  ).toEqual(
    original
      .filter((row) => row.sourceKind === "answer_library")
      .map((row) => ({ id: row.sourceId, value: row.value })),
  );
  expect(
    catalog.find((row) => row.id === "profile.experiences.role-2.summary")?.at,
  ).toBe("/experiences/2/summary");
  expect(JSON.stringify(input)).toBe(before);
});

test("new applications and saved answers preserve the complete history blocks", () => {
  const input = sources();
  const at = "2026-01-02T00:00:00Z";
  const applications: CandidateApplicationHistory["applications"] = Array.from(
    { length: 10 },
    (_, index) => ({
      source: "applications",
      id: index + 1,
      jobId: index + 20,
      mode: "autonomous_submit",
      title: "Engineer",
      company: "Example Test Employer",
      location: "Remote",
      state: "running",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: null,
      url: `https://example.test/jobs/${index}`,
      applyUrl: null,
      submissionOutcome: null,
    }),
  );
  const active = applications[8];
  const tracker: CandidateApplicationHistory["tracker"] = [
    {
      source: "tracker",
      jobId: active.jobId,
      title: active.title,
      company: active.company,
      status: "interview",
      statusAt: at,
      appliedAt: at,
      events: [],
    },
  ];
  const first = applicationModelFactsMessages(
    {
      ...input,
      history: { applications: applications.slice(0, 9), tracker },
    },
    true,
    "application_9",
  );
  const next = applicationModelFactsMessages(
    {
      ...input,
      reusableAnswers: input.reusableAnswers.slice(1),
      history: { applications, tracker },
    },
    true,
    "application_10",
  );
  expect(next.owner).toBe(first.owner);
  expect(first.completeHistory).toHaveLength(1);
  expect(next.completeHistory).toEqual(first.completeHistory);
  expect(first.partialHistory).toBeUndefined();
  expect(next.partialHistory).toContain('"status":"interview"');
  expect(messageData(first.job)).toMatchObject({
    currentApplication: { id: 9, tracker: { status: "interview" } },
  });
  expect(messageData(next.job)).toMatchObject({
    currentApplication: { id: 10 },
  });
});

test("job facts and application answers do not change the reusable owner block", () => {
  const input = sources();
  const first = applicationModelFactsMessages(input, true);
  const localAnswer = CandidateReusableAnswerSchema.parse({
    id: "application_43_start_date",
    label: "Start date",
    question: "When can you start this assignment?",
    answer: "In June",
  });
  const next = applicationModelFactsMessages(
    {
      ...input,
      resumeText: "Resume tailored to the next employer.",
      listingDiscovery: {
        label: "Example board",
        url: "https://board.example.test",
      },
      taskInstructions: ["Use the availability I entered for this company."],
      reusableAnswers: [...input.reusableAnswers, localAnswer],
    },
    false,
  );
  expect(next.owner).toBe(first.owner);
  expect(messageData(next.job)).toMatchObject({
    attachedResume: { text: "Resume tailored to the next employer." },
    payDisclosure: false,
    savedAnswers: [
      {
        answer: "In June",
        storedFactId: `answerLibrary.${localAnswer.id}`,
      },
    ],
  });
});

test("bounds large unrelated application history on Turn 1 while preserving full same-employer and same-origin history", () => {
  const input = sources();
  input.posting.company = "Camunda";
  const at = "2026-12-01T10:00:00Z";
  const unrelated: CandidateApplicationHistory["applications"] = Array.from(
    { length: 135 },
    (_, index) => ({
      source: "applications",
      id: index + 1,
      jobId: index + 100,
      mode: "autonomous_submit",
      title: `Engineer ${index}`,
      company: `Unrelated Employer ${index}`,
      location: "Remote",
      state: index % 3 === 0 ? "submitted" : "failed",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: index % 3 === 0 ? at : null,
      error: "A very long diagnostic trace from an unrelated company. ".repeat(
        20,
      ),
      url: `https://unrelated-${index}.example.test/jobs/${index}`,
      applyUrl: `https://unrelated-${index}.example.test/jobs/${index}/apply`,
      submissionOutcome: null,
    }),
  );
  const sameEmployerOld: CandidateApplicationHistory["applications"][number] = {
    source: "applications",
    id: 5,
    jobId: 5001,
    mode: "autonomous_submit",
    title: "Backend Engineer",
    company: "Camunda Services GmbH",
    location: "Remote",
    state: "submitted",
    attempt: 1,
    queuedAt: at,
    updatedAt: at,
    submittedAt: "2026-12-01T08:00:00Z",
    error: null,
    url: "https://boards.example.test/camunda/jobs/1",
    applyUrl: "https://boards.example.test/camunda/jobs/1#app",
    submissionOutcome: {
      outcome: "submitted",
      attemptedAt: "2026-12-01T08:00:00Z",
      verifiedAt: "2026-12-01T08:00:05Z",
      evidence: [
        {
          kind: "employer_site_state",
          observedAt: "2026-12-01T08:00:05Z",
          destination: {
            origin: "https://boards.example.test",
            safePath: "/camunda/jobs/1",
          },
          summary: "Thank you for applying to Camunda.",
        },
      ],
    },
  };
  const currentApp: CandidateApplicationHistory["applications"][number] = {
    source: "applications",
    id: 200,
    jobId: 5002,
    mode: "autonomous_submit",
    title: "Platform Engineer",
    company: "Camunda",
    location: "Remote",
    state: "running",
    attempt: 1,
    queuedAt: at,
    updatedAt: at,
    submittedAt: null,
    error: null,
    url: "https://boards.example.test/camunda/jobs/2",
    applyUrl: null,
    submissionOutcome: null,
  };
  const messages = applicationModelFactsMessages(
    {
      ...input,
      history: {
        applications: [sameEmployerOld, ...unrelated, currentApp],
        tracker: [],
      },
    },
    true,
    "application_200",
    undefined,
    "https://boards.example.test/camunda/jobs/2",
  );
  // Bounded to at most 2 complete blocks (16 rows) + partial block (<8 rows).
  expect(messages.completeHistory.length).toBeLessThanOrEqual(2);
  const historyBytes =
    messages.completeHistory.reduce((sum, block) => sum + block.length, 0) +
    (messages.partialHistory?.length ?? 0);
  expect(historyBytes).toBeLessThan(12_000);
  const jobData = messageData<{
    alreadySentToEmployer: Array<{
      applicationId: number;
      title: string;
      submittedAt: string | null;
      sameTitle: boolean;
    }>;
    currentApplication: { id: number };
    sameEmployerHistory: Array<{
      id: number;
      company: string;
      submittedAt: string | null;
      submissionOutcome: { evidence: Array<{ summary: string }> };
    }>;
    unrelatedHistorySummary: {
      omittedApplications: number;
      omittedSubmittedApplications: number;
      note: string;
    };
  }>(messages.job);
  expect(jobData.alreadySentToEmployer).toEqual([
    {
      applicationId: 5,
      location: "Remote",
      title: "Backend Engineer",
      submittedAt: "2026-12-01T08:00:00Z",
      sameTitle: false,
    },
  ]);
  expect(jobData.currentApplication.id).toBe(200);
  expect(jobData.sameEmployerHistory).toHaveLength(1);
  expect(jobData.sameEmployerHistory[0]).toMatchObject({
    id: 5,
    company: "Camunda Services GmbH",
    submittedAt: "2026-12-01T08:00:00Z",
    submissionOutcome: {
      evidence: [{ summary: "Thank you for applying to Camunda." }],
    },
  });
  expect(jobData.unrelatedHistorySummary.omittedApplications).toBeGreaterThan(
    100,
  );
  expect(jobData.unrelatedHistorySummary.note).toContain(
    "read_context_history",
  );
});

test("surfaces alreadySentToEmployer with sameTitle=true first and excludes non-submitted rows", () => {
  const input = sources();
  input.posting.company = "FICO";
  input.posting.title = "Software Engineer";
  const at = "2026-12-01T10:00:00Z";
  const messages = applicationModelFactsMessages(
    {
      ...input,
      history: {
        applications: [
          {
            source: "applications",
            id: 11,
            jobId: 101,
            mode: "autonomous_submit",
            title: "Platform Engineer",
            company: "FICO",
            location: "Remote",
            state: "submitted",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: "2026-11-28T09:00:00Z",
            error: null,
            url: "https://fico.example.test/jobs/1",
            applyUrl: null,
            submissionOutcome: null,
          },
          {
            source: "applications",
            id: 12,
            jobId: 102,
            mode: "autonomous_submit",
            title: "Software Engineer",
            company: "FICO",
            location: "Remote",
            state: "failed",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: null,
            error: "Timed out",
            url: "https://fico.example.test/jobs/2",
            applyUrl: null,
            submissionOutcome: null,
            openSteps: [
              {
                taskId: 84,
                kind: "captcha",
                prompt: "Finish signing in on this board.",
                siteOrigin: "https://board.example.test",
                openedAt: at,
                parked: true,
              },
            ],
          },
          {
            source: "applications",
            id: 13,
            jobId: 103,
            mode: "autonomous_submit",
            title: "Software Engineer",
            company: "FICO Inc.",
            location: "Remote",
            state: "submitted",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: "2026-11-30T12:00:00Z",
            error: null,
            url: "https://fico.example.test/jobs/3",
            applyUrl: null,
            submissionOutcome: null,
          },
          {
            source: "applications",
            id: 14,
            jobId: 104,
            mode: "autonomous_submit",
            title: "Software Engineer",
            company: "FICO",
            location: "Remote",
            state: "running",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: null,
            error: null,
            url: "https://fico.example.test/jobs/4",
            applyUrl: null,
            submissionOutcome: null,
          },
        ],
        tracker: [],
      },
    },
    true,
    "application_14",
  );
  expect(messages.job).toContain("alreadySentToEmployer");
  expect(messages.job).toContain("leave parked steps and other drafts alone");
  const jobData = messageData<{
    sameEmployerHistory: Array<{ id: number }>;
    alreadySentToEmployer: Array<{
      applicationId: number;
      title: string;
      submittedAt: string | null;
      sameTitle: boolean;
    }>;
  }>(messages.job);
  expect(jobData.sameEmployerHistory.find((row) => row.id === 12)).toMatchObject({
    openSteps: [
      {
        taskId: 84,
        kind: "captcha",
        prompt: "Finish signing in on this board.",
        siteOrigin: "https://board.example.test",
        openedAt: at,
        parked: true,
      },
    ],
  });
  expect(jobData.alreadySentToEmployer).toEqual([
    {
      applicationId: 13,
      location: "Remote",
      title: "Software Engineer",
      submittedAt: "2026-11-30T12:00:00Z",
      sameTitle: true,
    },
    {
      applicationId: 11,
      location: "Remote",
      title: "Platform Engineer",
      submittedAt: "2026-11-28T09:00:00Z",
      sameTitle: false,
    },
  ]);
});

test("distinguishes earlier unresolved sends from confirmations across redirects and shared forms", () => {
  const input = sources();
  input.posting.company = "Acorn";
  const at = "2026-11-27T02:28:08Z";
  const url = "https://employer.test/jobs/42/apply";
  const record = {
    source: "applications" as const,
    id: 2,
    jobId: 77,
    mode: "autonomous_submit" as const,
    title: "Engineer",
    company: "Acorn",
    location: "Remote",
    state: "uncertain" as const,
    attempt: 1,
    queuedAt: at,
    updatedAt: at,
    submittedAt: null,
    error: null,
    url: "https://other-board.test/123",
    applyUrl: null,
    recordedUrls: [url],
    submissionOutcome: null,
  };
  const messages = applicationModelFactsMessages(
    {
      ...input,
      history: {
        applications: [
          record,
          {
            ...record,
            id: 3,
            jobId: 78,
            title: "Another role",
            recordedUrls: [],
          },
          { ...record, id: 4, jobId: 79, state: "failed" },
          {
            ...record,
            id: 5,
            jobId: 80,
            state: "running",
            url: "https://new-board.test/jobs/876",
            applyUrl: url,
            recordedUrls: [],
          },
        ],
        tracker: [],
      },
    },
    true,
    "application_5",
    undefined,
    url,
  );
  expect(messages.job).toContain("Different roles may share a form");
  const data = messageData(messages.job);
  expect(data.unresolvedPriorSends).toMatchObject([
    { applicationId: 2, samePostingUrl: true, urls: [record.url, url] },
    { applicationId: 3, samePostingUrl: false, title: "Another role" },
  ]);
  expect(data.alreadySentToEmployer ?? []).toEqual([]);
});

test("recognizes already-sent postings missing applyUrl via recordedUrls and trailing /apply normalization", () => {
  const input = sources();
  input.posting.company = "Soundsnap";
  input.posting.title = "Senior Full-Stack Engineer / Technical Lead (Remote)";
  const at = "2026-11-27T02:28:08Z";
  const messages = applicationModelFactsMessages(
    {
      ...input,
      history: {
        applications: [
          {
            source: "applications",
            id: 46,
            jobId: 5161,
            mode: "autonomous_submit",
            title: "Senior Full-Stack Engineer / Technical Lead",
            company: "Soundsnap",
            location: "Remote",
            state: "submitted",
            attempt: 2,
            queuedAt: at,
            updatedAt: at,
            submittedAt: at,
            error: null,
            url: "https://himalayas.test/companies/soundsnap/jobs/senior-full-stack-engineer-technical-lead",
            applyUrl: null,
            recordedUrls: [
              "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply?utm_source=himalayas",
            ],
            submissionOutcome: null,
          },
          {
            source: "applications",
            id: 99,
            jobId: 4415,
            mode: "autonomous_submit",
            title: "Senior Full-Stack Engineer / Technical Lead (Remote)",
            company: "Soundsnap",
            location: "Remote",
            state: "running",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: null,
            error: null,
            url: "https://wellfound.test/jobs/5034676-senior-full-stack-engineer-technical-lead-remote",
            applyUrl:
              "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71",
            submissionOutcome: null,
          },
        ],
        tracker: [],
      },
    },
    true,
    "application_99",
    undefined,
    "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71",
  );
  const jobData = messageData<{
    alreadySentToEmployer: Array<{
      applicationId: number;
      title: string;
      submittedAt: string | null;
      sameTitle: boolean;
      samePostingUrl?: boolean;
    }>;
    sameEmployerHistory: Array<{ id: number }>;
  }>(messages.job);
  expect(jobData.alreadySentToEmployer).toEqual([
    {
      applicationId: 46,
      location: "Remote",
      title: "Senior Full-Stack Engineer / Technical Lead",
      submittedAt: at,
      sameTitle: false,
      samePostingUrl: true,
    },
  ]);
  expect(jobData.sameEmployerHistory.map((row) => row.id)).toContain(46);
});

test("keeps distinct query-param postings and distinct employers apart on shared ATS hosts and strips URL credentials", () => {
  const input = sources();
  input.posting.company = "Beta Corp";
  input.posting.title = "Backend Engineer";
  const at = "2026-12-01T10:00:00Z";

  const messages = applicationModelFactsMessages(
    {
      ...input,
      history: {
        applications: [
          {
            source: "applications",
            id: 101,
            jobId: 1001,
            mode: "autonomous_submit",
            title: "Backend Engineer",
            company: "Alpha Corp",
            location: "Remote",
            state: "submitted",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: at,
            error: null,
            url: "https://user:secret@shared-ats.test/jobs/view?id=111&token=leak123",
            applyUrl:
              "https://shared-ats.test/jobs/view?id=111&utm_source=board&session=s1",
            recordedUrls: [
              "https://u:p@shared-ats.test/jobs/view?id=111&code=999999&key=k1",
            ],
            submissionOutcome: null,
          },
          {
            source: "applications",
            id: 102,
            jobId: 1002,
            mode: "autonomous_submit",
            title: "Staff Engineer",
            company: "Beta Corp",
            location: "Remote",
            state: "submitted",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: at,
            error: null,
            url: "https://shared-ats.test/jobs/view?id=333&token=beta_secret",
            applyUrl: "https://shared-ats.test/tenant/openings",
            submissionOutcome: null,
          },
          {
            source: "applications",
            id: 103,
            jobId: 1003,
            mode: "autonomous_submit",
            title: "Backend Engineer",
            company: "Beta Corp",
            location: "Remote",
            state: "running",
            attempt: 1,
            queuedAt: at,
            updatedAt: at,
            submittedAt: null,
            error: null,
            url: "https://shared-ats.test/jobs/view?id=222",
            applyUrl: "https://shared-ats.test/tenant/openings/application",
            submissionOutcome: null,
          },
        ],
        tracker: [],
      },
    },
    true,
    "application_103",
    undefined,
    "https://shared-ats.test/jobs/view?id=222",
  );

  expect(messages.job).not.toContain("user:secret");
  expect(messages.job).not.toContain("leak123");
  expect(messages.job).not.toContain("beta_secret");
  expect(messages.job).not.toContain("999999");

  const jobData = messageData<{
    alreadySentToEmployer: Array<{
      applicationId: number;
      title: string;
      sameTitle: boolean;
      samePostingUrl?: boolean;
    }>;
    sameEmployerHistory: Array<{ id: number; url: string }>;
  }>(messages.job);

  // Alpha Corp (different employer on shared-ats.test) MUST NOT appear in Beta Corp's alreadySentToEmployer or sameEmployerHistory.
  expect(jobData.alreadySentToEmployer).toEqual([
    {
      applicationId: 102,
      location: "Remote",
      title: "Staff Engineer",
      submittedAt: at,
      sameTitle: false,
    },
  ]);
  expect(jobData.sameEmployerHistory.map((row) => row.id)).toEqual([102]);
  expect(jobData.sameEmployerHistory[0]?.url).toBe(
    "https://shared-ats.test/jobs/view?id=333",
  );
});

// 24 visible controls and a 13k-character body, matching the real form's sizes.
// Every profile value, answer, URL and document here is synthetic.
