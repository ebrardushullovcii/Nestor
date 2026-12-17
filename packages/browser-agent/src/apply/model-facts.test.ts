import { CandidateProfileSchema } from "@nestor/contracts";
import { describe, expect, it } from "vitest";
import {
  applicationModelFactsMessages,
  applicationResumeFactsMessage,
} from "./model-facts";
import type { ApplyAnswerSources } from "./types";

function makeSources(
  applications: NonNullable<ApplyAnswerSources["history"]>["applications"],
): ApplyAnswerSources {
  return {
    profile: CandidateProfileSchema.parse({
      id: "candidate-1",
      fullName: "Ada Lovelace",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.test",
      yearsExperience: 5,
      skills: ["TypeScript"],
      experiences: [],
      education: [],
      baseResume: {
        id: "resume-1",
        fileName: "ada.pdf",
        uploadedAt: "2026-11-01T10:00:00.000Z",
      },
    }),
    resumeText: null,
    posting: {
      title: "Senior Engineer",
      company: "Acme Corp",
      location: "Remote",
      description: "Build TypeScript systems.",
    },
    documents: [],
    reusableAnswers: [],
    history: {
      applications,
      tracker: [],
    },
  };
}

it("keeps draft profile records out of the owner message and catalog, preserving the original resume and dated suggestions", () => {
  const sources = makeSources([]);
  sources.profile = CandidateProfileSchema.parse({
    ...sources.profile,
    experiences: [
      { id: "draft-job", companyName: "Draft Employer", isDraft: true },
      { id: "confirmed-job", companyName: "Confirmed Employer" },
    ],
    education: [
      { id: "draft-school", schoolName: "Draft School", isDraft: true },
    ],
    certifications: [
      { id: "draft-cert", name: "Draft Certificate", isDraft: true },
    ],
    links: [
      { id: "draft-link", url: "https://draft.example.test", isDraft: true },
    ],
    baseResume: {
      ...sources.profile.baseResume,
      textContent: "Original resume evidence",
    },
  });
  sources.reusableAnswers = [
    {
      id: "draft-answer",
      kind: "work_authorization",
      label: "Permission",
      question: "Authorized?",
      answer: "Unconfirmed response",
      needsConfirmation: true,
      context: { scope: "global", country: "DE", savedAt: 123 },
      roleFamilies: [],
      proofEntryIds: [],
    },
  ];
  const messages = applicationModelFactsMessages(sources, false);
  expect(messages.owner).toContain("Confirmed Employer");
  expect(messages.owner).toContain("Original resume evidence");
  expect(messages.owner).not.toMatch(
    /Draft Employer|Draft School|Draft Certificate|draft\.example|Unconfirmed response/u,
  );
  expect(messages.savedAnswers).toContain('"needsConfirmation":true');
  expect(messages.savedAnswers).toContain('"savedAt":123');
  expect(sources.profile.experiences).toHaveLength(2);
});

it("shows all related jobs beside the current, confirmed and uncertain application records", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const sources = makeSources(
    (["running", "submitted", "uncertain"] as const).map((state, i) => ({
      source: "applications",
      id: i + 1,
      jobId: 100 + i,
      mode: "autonomous_submit",
      title: "Senior Engineer",
      company: i === 2 ? "Earlier board label" : "Acme Corp",
      location: "Remote",
      state,
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: state === "submitted" ? at : null,
      error: null,
      url: `https://jobs.example.test/roles/${100 + i}`,
      applyUrl: null,
      submissionOutcome: i
        ? {
            outcome: i === 1 ? "submitted" : "outcome_uncertain",
            attemptedAt: at,
            verifiedAt: i === 1 ? at : null,
            evidence: [],
          }
        : null,
    })),
  );
  sources.history!.tracker.push({
    source: "tracker",
    jobId: 103,
    title: "Senior Engineer",
    company: "Earlier board label",
    status: "applied",
    statusAt: at,
    appliedAt: at,
    events: [],
  });
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: 101 + i,
    company: "Acme Corp",
    title: "Senior Engineer",
    location: `Region ${i + 1}`,
    stage: "found" as const,
    fitScore: i || null,
    url: `https://jobs.example.test/roles/${101 + i}`,
  }));
  sources.relatedPostings = rows.map((row) => ({
    ...row,
    url: row.url + "?token=private-value",
  }));
  const { job } = applicationModelFactsMessages(sources, false, "application_1");
  expect(job).not.toContain("private-value");
  expect(job).toContain("employer's requisition IDs");
  expect(job).toContain("Treat distinct requisitions separately");
  expect(JSON.parse(job.slice(job.indexOf("{")))).toMatchObject({
    relatedPostings: rows,
    currentApplication: { id: 1, jobId: 100 },
    alreadySentToEmployer: [{ applicationId: 2 }],
    unresolvedPriorSends: [{ applicationId: 3 }],
    sameEmployerHistory: [
      { jobId: 101, submissionOutcome: { outcome: "submitted" } },
      { jobId: 102, submissionOutcome: { outcome: "outcome_uncertain" } },
      { jobId: 103, source: "tracker" },
    ],
  });
});

it("keeps prior employer choices tied to their posting even when another role has the same title", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const choice = { question: "Do you live in the stated location?", answer: "Yes" };
  const sources = makeSources(
    ["Remote - Europe", "Germany"].map((location, i) => ({
      source: "applications",
      id: i + 1,
      jobId: i + 100,
      mode: "autonomous_submit",
      title: "Senior Engineer",
      company: "Acme Corp",
      location,
      state: "submitted",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: at,
      error: null,
      url: `https://jobs.example.test/roles/${i}`,
      applyUrl: null,
      reviewChoices: [choice],
      sendForms: [{ sendCallId: `send-${i}`, attempt: 1, choices: [choice] }],
      submissionOutcome: null,
    })),
  );
  sources.posting.location = "United Kingdom";
  const { job } = applicationModelFactsMessages(sources, false);
  const prior = { ...choice, roleLocation: "Remote - Europe" };
  expect(JSON.parse(job.slice(job.indexOf("{")))).toMatchObject({
    sameEmployerHistory: [
      { reviewChoices: [prior], sendForms: [{ choices: [prior] }] },
      { reviewChoices: [{ ...choice, roleLocation: "Germany" }] },
    ],
  });
  const applications = sources.history!.applications;
  applications.push({ ...applications[0], id: 3, jobId: 102, location: "United Kingdom" });
  const message = applicationResumeFactsMessage({
    sources,
    application: { applicationRecordId: "application_3" },
    earlierQuestionAnswers: [{
      priorRole: { company: "Acme Corp", title: "Senior Engineer" },
      prompt: choice.question,
      answer: choice.answer,
      options: ["Yes", "No"],
      siteOrigin: "https://jobs.example.test",
      country: "",
      savedAt: 1,
    }],
  }, "");
  expect(message).toContain('"matchingRoleLocations":["Remote - Europe","Germany"]');
});

it("shows Apply a confirmed send to the same board posting under its earlier title", () => {
  const at = "2026-12-10T09:00:00.000Z";
  const record = (
    id: number,
    jobId: number,
    title: string,
    url: string,
    state: "running" | "submitted",
  ) => ({
    source: "applications" as const,
    id,
    jobId,
    mode: "autonomous_submit" as const,
    title,
    company: "Capmo",
    location: "Remote (Everywhere)",
    state,
    attempt: 1,
    queuedAt: at,
    updatedAt: at,
    submittedAt: state === "submitted" ? at : null,
    error: null,
    url,
    applyUrl: url,
    submissionOutcome:
      state === "submitted"
        ? {
            outcome: "submitted" as const,
            attemptedAt: at,
            verifiedAt: at,
            evidence: [],
          }
        : null,
  });
  const office =
    "https://wellfound.com/jobs/4420223-senior-fullstack-engineer-event-driven-systems-3-days-in-the-office";
  const remote =
    "https://wellfound.com/jobs/4420223-senior-product-engineer-with-ai-remote";
  const sources = makeSources([
    record(
      7,
      1952,
      "Senior Fullstack Engineer (3 days in the office)",
      office,
      "running",
    ),
    record(
      692,
      10315,
      "Senior Product Engineer with AI (remote)",
      remote,
      "submitted",
    ),
    record(
      693,
      20001,
      "Engineering Manager",
      "https://wellfound.com/jobs/5133312-engineering-manager",
      "submitted",
    ),
  ]);
  sources.posting = {
    title: "Senior Fullstack Engineer (3 days in the office)",
    company: "Capmo",
    location: "Berlin, Germany",
    description: "Build construction software.",
  };
  sources.relatedPostings = [
    {
      id: 10315,
      title: "Senior Product Engineer with AI (remote)",
      company: "Capmo",
      location: "Remote (Everywhere)",
      stage: "applied",
      fitScore: 90,
      url: remote,
      sharedPostingNumber: "4420223",
    },
  ];
  const { job } = applicationModelFactsMessages(
    sources,
    false,
    "application_7",
    undefined,
    office,
  );
  expect(job).toContain("sharedPostingNumber");
  const facts = JSON.parse(job.slice(job.indexOf("{"))) as {
    relatedPostings: unknown;
    alreadySentToEmployer: unknown;
  };
  expect(facts.relatedPostings).toEqual([
    expect.objectContaining({ id: 10315, sharedPostingNumber: "4420223" }),
  ]);
  // The send to the same board posting comes first, though its title and
  // address differ; another posting of this employer is not marked.
  expect(facts.alreadySentToEmployer).toEqual([
    {
      applicationId: 692,
      title: "Senior Product Engineer with AI (remote)",
      location: "Remote (Everywhere)",
      submittedAt: at,
      sameTitle: false,
      sharedPostingNumber: "4420223",
    },
    {
      applicationId: 693,
      title: "Engineering Manager",
      location: "Remote (Everywhere)",
      submittedAt: at,
      sameTitle: false,
    },
  ]);
});

describe("model-facts URL sanitization", () => {
  it("omits rejected URLs (javascript:, file:, mailbox, mailto:) instead of falling back to raw record.url", () => {
    const at = "2026-12-01T10:00:00.000Z";
    const sources = makeSources([
      {
        source: "applications",
        id: 1,
        jobId: 101,
        mode: "autonomous_submit",
        title: "Senior Engineer",
        company: "Acme Corp",
        location: "Remote",
        state: "running",
        attempt: 1,
        queuedAt: at,
        updatedAt: at,
        submittedAt: null,
        error: null,
        url: "javascript:alert(1)",
        applyUrl: "file:///C:/Users/secret/resume.pdf",
        recordedUrls: [
          "https://mail.google.com/mail/u/0/#inbox/msg-secret",
          "javascript:void(0)",
        ],
        submissionOutcome: null,
      },
      {
        source: "applications",
        id: 2,
        jobId: 102,
        mode: "autonomous_submit",
        title: "Staff Engineer",
        company: "Acme Corp",
        location: "Remote",
        state: "submitted",
        attempt: 1,
        queuedAt: at,
        updatedAt: at,
        submittedAt: at,
        error: null,
        url: "https://mail.google.com/mail/u/0/#inbox/abc123",
        applyUrl: "mailto:jobs@acme.test",
        recordedUrls: [
          "https://user:secret@jobs.acme.test/roles/102?token=tok123&role=staff",
        ],
        submissionOutcome: null,
      },
      {
        source: "applications",
        id: 3,
        jobId: 103,
        mode: "autonomous_submit",
        title: "Backend Engineer",
        company: "Other Co",
        location: "Remote",
        state: "submitted",
        attempt: 1,
        queuedAt: at,
        updatedAt: at,
        submittedAt: at,
        error: null,
        url: "file:///etc/passwd",
        applyUrl: "https://mail.google.com/mail/u/0/#inbox/other",
        recordedUrls: ["file:///etc/shadow"],
        submissionOutcome: null,
      },
    ]);

    const messages = applicationModelFactsMessages(
      sources,
      true,
      "application_1",
      undefined,
      "https://mail.google.com/mail/u/0/#inbox/starting",
    );

    const combined = [
      messages.job,
      ...messages.completeHistory,
      messages.partialHistory ?? "",
    ].join("\n");

    expect(combined).not.toContain("javascript:");
    expect(combined).not.toContain("file:///");
    expect(combined).not.toContain("mail.google.com");
    expect(combined).not.toContain("mailto:");
    expect(combined).not.toContain("user:secret");
    expect(combined).not.toContain("tok123");

    // Valid credentialed HTTP(S) URLs are sanitized and preserved.
    expect(combined).toContain("https://jobs.acme.test/roles/102?role=staff");

    // Inspect parsed JSON of job facts to confirm rejected `url` keys are omitted.
    const jobJsonText = messages.job.slice(messages.job.indexOf("{"));
    const jobFacts = JSON.parse(jobJsonText) as {
      currentApplication: Record<string, unknown>;
      sameEmployerHistory: Record<string, unknown>[];
    };
    expect("url" in jobFacts.currentApplication).toBe(false);
    expect(jobFacts.currentApplication.applyUrl).toBeNull();
    expect("recordedUrls" in jobFacts.currentApplication).toBe(false);
    expect("url" in jobFacts.sameEmployerHistory[0]).toBe(false);
    expect(jobFacts.sameEmployerHistory[0].applyUrl).toBeNull();

    // Unrelated history block omits rejected `url` too.
    const partialText = messages.partialHistory ?? "";
    const partialJson = JSON.parse(
      partialText.slice(partialText.indexOf("[")),
    ) as Record<string, unknown>[];
    const otherEntry = partialJson.find((entry) => entry.id === 3);
    expect(otherEntry).toBeDefined();
    expect("url" in otherEntry!).toBe(false);
    expect(otherEntry!.applyUrl).toBeNull();
  });

  it("identifies prior uploads by version and format when the employer keeps the same filename", () => {
    const old = {
      field: "CV",
      fileName: "resume.docx",
      documentId: "document_asset_resume_7_old_docx",
      savedSha256: "a".repeat(64),
      label: "Your CV",
    };
    const doc = {
      id: "document_asset_resume_7_new_docx",
      sha256: "b".repeat(64),
      label: "Approved Word version",
      kind: "resume" as const,
      fileName: old.fileName,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      loadBytes: () => Promise.resolve(new Uint8Array()),
    };
    const message = applicationResumeFactsMessage({
      sources: { documents: [doc] },
      priorUploadReceipts: [old],
      earlierAttachments: [{...old, documentId: doc.id, savedSha256: doc.sha256}],
    }, "The site shows resume.docx");
    expect(message).toContain('"version":"different"');
    expect(message).toContain('"version":"current"');
    expect(message).toContain('"selectedDocumentId":"document_asset_resume_7_new_docx"');
    expect(message).toContain("Replace an obsolete resume");
  });

  it("distinguishes this employer's work history from an empty application history on the form", () => {
    const message = applicationResumeFactsMessage(
      { sources: makeSources([]), earlierQuestionAnswers: [] },
      "Have you ever worked here?",
    );
    expect(message).toContain('Employer for this form (data): "Acme Corp"');
    expect(message).toContain("Never infer No from a missing record");
    expect(message).toContain("ask via forPerson if required");
    expect(message).toContain("their standing instruction for unlisted employment");
  });

  it("shows how to credit the actual earlier employer answer on a batched choice", () => {
    const entry = {
      priorRole: { company: "Acme Corp", title: "Engineer" },
      storedFactId: "employerAnswer.23",
      prompt: "Have you worked for us before?",
      answer: "Yes",
      options: ["Yes", "No"],
      siteOrigin: "https://acme.example",
      country: "",
      savedAt: 123,
      correctedAt: 456,
    };
    const render = (answer: typeof entry & { withdrawnAt?: number }) =>
      applicationResumeFactsMessage(
        { sources: makeSources([]), earlierQuestionAnswers: [answer] },
        "Have you previously worked here?",
      );
    expect(render(entry)).toContain('"storedFactId":"employerAnswer.23"');
    expect(render(entry)).toContain('"correctedAt":456');
    expect(render(entry)).toContain("In fill_fields put storedFactId inside");
    expect(render({ ...entry, withdrawnAt: 789 })).not.toContain("In fill_fields put storedFactId inside");
  });

  it("separates a former question's assumptions from current form requirements and recorded facts", () => {
    const text = applicationResumeFactsMessage(
      {
        pendingQuestions: [{
          id: 71,
          prompt: "Can you work local hours? This is required.",
          input: "text",
          options: [],
          openedAt: "2026-12-12T12:00:00.000Z",
          scope: { country: "", siteOrigin: "https://employer.example" },
          description: "Overlap with our team",
          previousField: {
            prompt: "Please confirm!",
            isRequired: false,
            answerControlType: "text",
            answerOptions: null,
            kind: "other",
          },
        }],
      },
      "Overlap with our team (optional)",
    );
    expect(text).toContain("This is required.");
    expect(text).toContain('"isRequired":false');
    expect(text).toContain("Earlier questions are model requests");
    expect(text).toContain("current field and its validation");
    expect(text).toContain("optional");
    expect(text).toContain("settledQuestionIds");
    expect(text).not.toContain("Keep questions that still ask for a missing fact or separate commitment open");
  });

  it("omits rejected postingUrl in priorSiteSends on applicationResumeFactsMessage", () => {
    const text = applicationResumeFactsMessage(
      {
        replay: undefined,
        earlierActivity: undefined,
        earlierAttachments: undefined,
        initialPickerAttempts: undefined,
        earlierAttemptProgress: undefined,
        uncertainSendObservations: undefined,
        pendingQuestions: undefined,
      },
      "Resume from current form.",
      {
        origin: "https://jobs.acme.test",
        outcomes: [
          {
            outcome: "submitted",
            attemptedAt: "2026-12-01T10:00:00.000Z",
            evidence: ["Confirmed submission."],
            postingUrl: "javascript:alert(1)",
          },
          {
            outcome: "submitted",
            attemptedAt: "2026-12-01T11:00:00.000Z",
            evidence: ["Confirmed submission 2."],
            postingUrl: "https://mail.google.com/mail/u/0/#inbox/xyz",
          },
          {
            outcome: "submitted",
            attemptedAt: "2026-12-01T12:00:00.000Z",
            evidence: ["Confirmed submission 3."],
            postingUrl:
              "https://user:pw@jobs.acme.test/roles/55?token=secret&id=55",
          },
        ],
      },
    );

    expect(text).not.toContain("javascript:");
    expect(text).not.toContain("mail.google.com");
    expect(text).not.toContain("user:pw");
    expect(text).not.toContain("token=secret");
    expect(text).toContain("https://jobs.acme.test/roles/55?id=55");
  });
});

describe("model-facts proof-bank employer provenance", () => {
  it("supplies employer-bound and explicit unattributed proof provenance in owner facts", () => {
    const sources = makeSources([]);
    sources.profile = CandidateProfileSchema.parse({
      ...sources.profile,
      experiences: [
        {
          id: "exp_current",
          companyName: "Northwind Commerce",
          title: "Senior Full-Stack Engineer",
          startDate: "2024-01",
          isCurrent: true,
          achievements: [
            "Reduced storefront checkout page latency by 35% via edge caching.",
          ],
        },
        {
          id: "exp_prior",
          companyName: "Harbor Data L.L.C",
          title: "Database Consultant",
          startDate: "2021-06",
          endDate: "2023-12",
          achievements: [
            "Optimized SQL Server stored procedures and indexes, cutting billing query times by up to 55%.",
          ],
        },
      ],
      projects: [
        {
          id: "proj_cli",
          name: "LedgerBench",
          role: "Creator",
          summary: "SQLite WAL benchmark tool.",
        },
      ],
      proofBank: [
        {
          id: "proof_sql",
          title: "Database Consultant",
          claim:
            "Optimized SQL Server stored procedures and indexes, cutting billing query times by up to 55%.",
          heroMetric: "55%",
        },
        {
          id: "proof_project",
          title: "Benchmark CLI",
          claim: "Built LedgerBench for WAL throughput profiling.",
          projectIds: ["proj_cli"],
        },
        {
          id: "proof_unlinked",
          title: "Workshop instructor",
          claim: "Delivered observability training to 60 engineers.",
        },
      ],
    });

    const messages = applicationModelFactsMessages(sources, false);
    expect(messages.owner).toContain(
      "Each proofBank entry carries a provenance block",
    );
    expect(messages.owner).toContain(
      "never transfer a result from one employer to another",
    );
    expect(messages.owner).toContain(
      "name each employer or project explicitly in its own clause instead of letting a prior employer opening carry across a semicolon or conjunction",
    );

    const jsonStart = messages.owner.indexOf("{");
    const ownerFacts = JSON.parse(messages.owner.slice(jsonStart)) as {
      attributionGuidance?: string;
      proofBank: Array<{
        id: string;
        provenance: {
          attribution: string;
          source: string;
          employerName: string | null;
          roleTitle: string | null;
          experienceId: string | null;
          label: string;
          projects?: Array<{ id: string; name: string }>;
          note?: string;
        };
      }>;
      storedFactCatalog: Array<{
        id: string;
        at?: string;
        value?: unknown;
      }>;
    };

    expect(ownerFacts.attributionGuidance).toContain(
      "name each employer or project explicitly in its own clause",
    );
    expect(ownerFacts.attributionGuidance).toContain(
      "system/product phrase stand in for the second employer",
    );

    const sqlProof = ownerFacts.proofBank.find(
      (entry) => entry.id === "proof_sql",
    );
    expect(sqlProof?.provenance).toMatchObject({
      attribution: "experience",
      source: "inferred",
      experienceId: "exp_prior",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
      label: "Harbor Data L.L.C — Database Consultant",
    });

    const projectProof = ownerFacts.proofBank.find(
      (entry) => entry.id === "proof_project",
    );
    expect(projectProof?.provenance).toMatchObject({
      attribution: "project",
      source: "saved",
      employerName: null,
      label: "Project: LedgerBench",
      projects: [{ id: "proj_cli", name: "LedgerBench" }],
    });

    const unlinkedProof = ownerFacts.proofBank.find(
      (entry) => entry.id === "proof_unlinked",
    );
    expect(unlinkedProof?.provenance).toMatchObject({
      attribution: "unattributed",
      source: "none",
      employerName: null,
      experienceId: null,
      label: "Unattributed (no employer or project linked)",
    });
    expect(unlinkedProof?.provenance.note).toContain("Do not attribute");

    // Verify storedFactCatalog JSON Pointers still resolve exact scalars inside
    // the owner payload alongside provenance-enriched proofBank entries.
    const resolvePointer = (root: unknown, pointer: string): unknown =>
      pointer
        .slice(1)
        .split("/")
        .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"))
        .reduce<unknown>((current, key) => {
          if (Array.isArray(current)) return current[Number(key)];
          if (current && typeof current === "object") {
            return (current as Record<string, unknown>)[key];
          }
          return undefined;
        }, root);

    const pointerEntries = ownerFacts.storedFactCatalog.filter(
      (entry): entry is { id: string; at: string } =>
        typeof entry.at === "string",
    );
    expect(pointerEntries.length).toBeGreaterThan(0);
    for (const entry of pointerEntries) {
      const target = resolvePointer(ownerFacts, entry.at);
      expect(["string", "number", "boolean"]).toContain(typeof target);
    }
  });

  it("serializes saved backfilled employer provenance cleanly and includes clause-level attributionGuidance for multi-employer or employer+project profiles", () => {
    const multiEmployer = makeSources([]);
    multiEmployer.profile = CandidateProfileSchema.parse({
      ...multiEmployer.profile,
      experiences: [
        {
          id: "exp_current",
          companyName: "Northwind Commerce",
          title: "Senior Full-Stack Engineer",
          startDate: "2024-01",
          isCurrent: true,
          achievements: ["Cut checkout page latency by 35% via edge caching."],
        },
        {
          id: "exp_prior",
          companyName: "Harbor Data L.L.C",
          title: "Database Consultant",
          startDate: "2021-06",
          endDate: "2023-12",
          achievements: ["Cut billing query times by up to 55%."],
        },
      ],
      proofBank: [
        {
          id: "proof_saved_harbor",
          title: "Database Consultant",
          claim: "Cut billing query times by up to 55%.",
          heroMetric: "55%",
          experienceId: "exp_prior",
          employerName: "Harbor Data L.L.C",
          roleTitle: "Database Consultant",
        },
      ],
    });

    const multiMessages = applicationModelFactsMessages(multiEmployer, false);
    const multiOwner = JSON.parse(
      multiMessages.owner.slice(multiMessages.owner.indexOf("{")),
    ) as {
      attributionGuidance?: string;
      proofBank: Array<{
        id: string;
        provenance: Record<string, unknown>;
      }>;
    };

    expect(multiOwner.attributionGuidance).toContain(
      "name each employer or project explicitly in its own clause",
    );
    expect(multiOwner.proofBank[0]?.provenance).toEqual({
      attribution: "experience",
      source: "saved",
      label: "Harbor Data L.L.C — Database Consultant",
      experienceId: "exp_prior",
      employerName: "Harbor Data L.L.C",
      roleTitle: "Database Consultant",
    });

    // Multi-employer profile without proofBank still gets attributionGuidance.
    const noProofMulti = makeSources([]);
    noProofMulti.profile = CandidateProfileSchema.parse({
      ...multiEmployer.profile,
      proofBank: [],
    });
    const noProofMultiOwner = JSON.parse(
      applicationModelFactsMessages(noProofMulti, false).owner.slice(
        applicationModelFactsMessages(noProofMulti, false).owner.indexOf("{"),
      ),
    ) as { attributionGuidance?: string };
    expect(noProofMultiOwner.attributionGuidance).toContain(
      "name each employer or project explicitly in its own clause",
    );

    // Single-employer profile with a personal project also gets attributionGuidance.
    const employerPlusProject = makeSources([]);
    employerPlusProject.profile = CandidateProfileSchema.parse({
      ...employerPlusProject.profile,
      experiences: [multiEmployer.profile.experiences[0]],
      projects: [
        {
          id: "proj_cli",
          name: "LedgerBench",
          summary: "SQLite WAL benchmark suite.",
        },
      ],
    });
    const employerPlusProjectOwner = JSON.parse(
      applicationModelFactsMessages(employerPlusProject, false).owner.slice(
        applicationModelFactsMessages(employerPlusProject, false).owner.indexOf(
          "{",
        ),
      ),
    ) as { attributionGuidance?: string };
    expect(employerPlusProjectOwner.attributionGuidance).toContain(
      "name each employer or project explicitly in its own clause",
    );

    // Multi-project profile with no employment or proofBank still gets attributionGuidance.
    const multiProject = makeSources([]);
    multiProject.profile = CandidateProfileSchema.parse({
      ...multiProject.profile,
      experiences: [],
      projects: [
        {
          id: "proj_cli",
          name: "LedgerBench",
          summary: "SQLite WAL benchmark suite.",
        },
        {
          id: "proj_sync",
          name: "DeltaSync",
          summary: "Offline state replication library.",
        },
      ],
      proofBank: [],
    });
    const multiProjectMessage = applicationModelFactsMessages(
      multiProject,
      false,
    ).owner;
    const multiProjectOwner = JSON.parse(
      multiProjectMessage.slice(multiProjectMessage.indexOf("{")),
    ) as { attributionGuidance?: string };
    expect(multiProjectOwner.attributionGuidance).toContain(
      "name each employer or project explicitly in its own clause",
    );

    // Minimal single-employer profile with no proofBank or projects omits attributionGuidance.
    const minimal = makeSources([]);
    minimal.profile = CandidateProfileSchema.parse({
      ...minimal.profile,
      experiences: [multiEmployer.profile.experiences[0]],
      projects: [],
      proofBank: [],
    });
    const minimalOwner = JSON.parse(
      applicationModelFactsMessages(minimal, false).owner.slice(
        applicationModelFactsMessages(minimal, false).owner.indexOf("{"),
      ),
    ) as { attributionGuidance?: string };
    expect(minimalOwner.attributionGuidance).toBeUndefined();
  });

  it("surfaces durable preparedSnapshot liveness and stale-session replay guidance in applicationResumeFactsMessage", () => {
    const baseSnapshot = {
      jobUrl: "https://jobs.example.test/roles/staff-eng",
      formUrl: "https://jobs.example.test/roles/staff-eng/apply",
      preparedAt: "2026-12-09T09:00:00.000Z",
      resumeArtifact: {
        id: "resume_1_abc",
        fileName: "Alex-Rivera-Resume.pdf",
        sha256: "a".repeat(64),
        level: "tailored",
        approvedAt: "2026-12-09T08:55:00.000Z",
      },
      fieldAnswersMap: {
        "Full name": "Alex Rivera",
        "Years of Rust experience": "5",
      },
      attachmentReceipts: [
        {
          field: "Resume",
          fileName: "Alex-Rivera-Resume.pdf",
          label: "Tailored resume",
          savedSha256: "a".repeat(64),
        },
      ],
      letterText: null,
      preparedQuestions: ["Full name", "Years of Rust experience"],
    };

    const liveMessage = applicationResumeFactsMessage(
      {
        replay: {
          answers: [],
          attachments: [],
          path: [],
          preparedSnapshot: {
            ...baseSnapshot,
            liveness: "live_unchanged",
            livenessReason: "The retained tab is live.",
          },
        },
      },
      "Continue sending.",
    );
    expect(liveMessage).toContain("retained tab is live");
    expect(liveMessage).toContain("stale session or form token");
    expect(liveMessage).toContain(
      "never replay after outcome_uncertain or submitted",
    );

    const staleMessage = applicationResumeFactsMessage(
      {
        replay: {
          answers: [],
          attachments: [],
          path: [],
          preparedSnapshot: {
            ...baseSnapshot,
            liveness: "tab_missing",
            livenessReason: "The prepared browser tab is no longer open.",
          },
        },
      },
      "Replay and send.",
    );
    expect(staleMessage).toContain("live tab probe: tab_missing");
    expect(staleMessage).toContain("Alex-Rivera-Resume.pdf");
    expect(staleMessage).toContain("do not re-tailor or re-ask");
    for (const message of [liveMessage, staleMessage]) {
      expect(message).toContain("call finish with applicationClosed: true");
      expect(message).toContain("evidence in reason");
      expect(message).not.toContain("application_closed");
    }
  });

  it("injects profile applicationFacts, standingFacts, global saved answers, and structured openNeedsYouQuestions into apply model messages", () => {
    const sources = makeSources([]);
    sources.profile = CandidateProfileSchema.parse({
      ...sources.profile,
      applicationFacts: {
        noticePeriod: "One month",
        contractB2bPreference: "Open to B2B",
        aiScreeningConsent: false,
        standingFacts: ["Can you work CET overlap hours?: Yes"],
      },
    });
    sources.reusableAnswers = [
      {
        id: "form_answer_1",
        kind: "notice_period",
        label: "What is your notice period?",
        question: "What is your notice period?",
        answer: "One month",
        context: { scope: "global", givenBy: "person" },
        roleFamilies: [],
        proofEntryIds: [],
      },
      {
        id: "form_answer_2",
        kind: "work_authorization",
        label: "Work permit in Germany?",
        question: "Work permit in Germany?",
        answer: "Yes",
        context: {
          scope: "site",
          siteOrigin: "https://acme.example.test",
          country: "DE",
          givenBy: "person",
        },
        roleFamilies: [],
        proofEntryIds: [],
      },
    ];
    const openNeedsYouQuestions = [
      {
        id: 19,
        prompt: "What is your expected salary in EUR?",
        input: "text" as const,
        options: [],
        siteOrigin: "https://globex.example.test",
        answerScope: "global" as const,
        factKey: "salary_expectation_eur",
        applications: [
          { id: 10, jobId: 20, title: "Engineer", company: "Globex" },
        ],
      },
      {
        id: 20,
        prompt: "Are you legally authorized to work in Germany?",
        input: "boolean" as const,
        options: ["Yes", "No"],
        siteOrigin: "https://acme.example.test",
        country: "DE",
        answerScope: "global" as const,
        factKey: "work_authorization_de",
        applications: [
          { id: 11, jobId: 21, title: "Backend", company: "Acme" },
        ],
      },
    ];

    const messages = applicationModelFactsMessages(
      sources,
      true,
      "application_1",
      openNeedsYouQuestions,
    );

    const ownerFacts = JSON.parse(
      messages.owner.slice(messages.owner.indexOf("{")),
    ) as {
      applicationFacts: {
        noticePeriod: string;
        contractB2bPreference: string;
        aiScreeningConsent: boolean;
        standingFacts: string[];
      };
      storedFactCatalog: Array<{ id: string; value?: string; at?: string }>;
    };
    expect(ownerFacts.applicationFacts).toEqual({
      noticePeriod: "One month",
      contractB2bPreference: "Open to B2B",
      aiScreeningConsent: false,
      standingFacts: ["Can you work CET overlap hours?: Yes"],
    });
    expect(
      ownerFacts.storedFactCatalog.some(
        (entry) => entry.id === "profile.applicationFacts.standingFacts.0",
      ),
    ).toBe(true);
    expect(messages.savedAnswers).toContain('context.scope "global"');
    expect(messages.savedAnswers).toContain('"scope":"global"');
    expect(messages.savedAnswers).toContain('"country":"DE"');
    expect(messages.openQuestions).toContain(
      JSON.stringify(openNeedsYouQuestions),
    );
    expect(messages.job).not.toContain(JSON.stringify(openNeedsYouQuestions));

    // Across two different employers, owner + completeHistory + savedAnswers +
    // openQuestions stay byte-identical ahead of per-job facts for KV caching.
    const secondEmployer = applicationModelFactsMessages(
      {
        ...sources,
        posting: {
          ...sources.posting,
          company: "OtherCorp",
          title: "Principal Engineer",
        },
      },
      true,
      "application_2",
      openNeedsYouQuestions,
    );
    expect(secondEmployer.owner).toBe(messages.owner);
    expect(secondEmployer.savedAnswers).toBe(messages.savedAnswers);
    expect(secondEmployer.openQuestions).toBe(messages.openQuestions);
    expect(messages.openQuestions).toContain("sameAsTaskId");

    // Long standingFacts and workAuthorizationInOwnWords dereference via JSON Pointer `at`.
    const longStanding =
      "Detailed standing travel and shift preference: " +
      "Available for occasional quarterly European team offsites with advance notice. ".repeat(
        4,
      );
    const longWorkAuth =
      "Remote work authorization statement: " +
      "Authorized to work remotely from home country without sponsorship; onsite EU requires employer sponsorship. ".repeat(
        3,
      );
    const longSources = makeSources([]);
    longSources.profile = CandidateProfileSchema.parse({
      ...longSources.profile,
      workEligibility: {
        workAuthorizationInOwnWords: longWorkAuth.trim(),
      },
      applicationFacts: {
        standingFacts: [longStanding.trim()],
      },
    });
    const longMessages = applicationModelFactsMessages(longSources, false);
    const longOwner = JSON.parse(
      longMessages.owner.slice(longMessages.owner.indexOf("{")),
    ) as {
      workEligibility: { workAuthorizationInOwnWords: string };
      applicationFacts: { standingFacts: string[] };
      storedFactCatalog: Array<{ id: string; at?: string; value?: string }>;
    };
    expect(
      longOwner.storedFactCatalog.find(
        (entry) => entry.id === "profile.applicationFacts.standingFacts.0",
      ),
    ).toEqual({
      id: "profile.applicationFacts.standingFacts.0",
      at: "/applicationFacts/standingFacts/0",
      label: "your standing application facts",
    });
    expect(longOwner.applicationFacts.standingFacts[0]).toBe(
      longStanding.trim(),
    );
    expect(
      longOwner.storedFactCatalog.find(
        (entry) =>
          entry.id === "profile.workEligibility.workAuthorizationInOwnWords",
      ),
    ).toEqual({
      id: "profile.workEligibility.workAuthorizationInOwnWords",
      at: "/workEligibility/workAuthorizationInOwnWords",
      label: "your work authorization",
    });
    expect(longOwner.workEligibility.workAuthorizationInOwnWords).toBe(
      longWorkAuth.trim(),
    );
  });

  it("keeps each stored fact's meaning and scope beside its value in the catalog", () => {
    const sources = makeSources([]);
    sources.profile = CandidateProfileSchema.parse({
      ...sources.profile,
      workEligibility: {
        authorizedWorkCountries: ["Kosovo"],
        requiresVisaSponsorship: true,
        willingToRelocate: true,
        preferredRelocationRegions: ["Berlin"],
        remoteEligible: true,
      },
    });
    const messages = applicationModelFactsMessages(sources, false);
    const owner = JSON.parse(
      messages.owner.slice(messages.owner.indexOf("{")),
    ) as {
      eligibilityInterpretation: string;
      storedFactCatalog: Array<{
        id: string;
        value?: string;
        at?: string;
        label: string;
        scope?: string;
      }>;
    };
    const entry = (id: string) =>
      owner.storedFactCatalog.find((fact) => fact.id === id);

    expect(entry("profile.workEligibility.requiresVisaSponsorship")).toEqual({
      id: "profile.workEligibility.requiresVisaSponsorship",
      value: "Yes",
      label: "whether you require visa sponsorship",
      scope:
        "Applies to work in a country outside workEligibility.authorizedWorkCountries. In a listed country the person can work without sponsorship; a limitedWorkPermissions entry or workAuthorizationInOwnWords statement for a country governs that country.",
    });
    const relocation = entry("profile.workEligibility.willingToRelocate");
    expect(relocation).toMatchObject({
      value: "Yes",
      label:
        "whether you are willing to relocate within your chosen destinations",
    });
    expect(relocation?.scope).toContain(
      "Covers only the places in workEligibility.preferredRelocationRegions",
    );
    expect(entry("profile.workEligibility.remoteEligible")?.scope).toContain(
      "not permission to work from or in other countries",
    );
    // Every catalog entry says what it is.
    for (const fact of owner.storedFactCatalog)
      expect(fact.label.length).toBeGreaterThan(0);
    // The sponsorship reading is given even without limited permits.
    expect(owner.eligibilityInterpretation).toContain(
      "requiresVisaSponsorship is about work outside authorizedWorkCountries",
    );
    expect(owner.eligibilityInterpretation).not.toContain(
      "Limited permissions",
    );
    expect(messages.owner).toContain(
      "label says what each fact is; scope, when present, says where it holds",
    );
  });
});

it("shows every spoken language, native ones included, with a plain instruction to list all of them", () => {
  const sources = makeSources([]);
  sources.profile = CandidateProfileSchema.parse({
    ...sources.profile,
    spokenLanguages: [
      { id: "lang-en", language: "English", proficiency: "Fluent (C2)" },
      { id: "lang-sq", language: "Albanian", proficiency: "Native" },
      { id: "lang-de", language: "German", proficiency: "Basic (A2)" },
    ],
  });
  const { owner } = applicationModelFactsMessages(sources, false);
  for (const value of [
    "English",
    "Fluent (C2)",
    "Albanian",
    "Native",
    "German",
    "Basic (A2)",
  ])
    expect(owner).toContain(`"${value}"`);
  expect(owner).toContain(
    "spokenLanguages lists every language the person speaks, native languages included, each with its recorded level. When a form asks which languages the person speaks, give all of them, not only the posting's language.",
  );

  // No languages recorded: no instruction about a list that is not there.
  expect(applicationModelFactsMessages(makeSources([]), false).owner).not.toContain(
    "spokenLanguagesGuidance",
  );
});

it("lets work history at a listed subsidiary confirm prior employment while a missing record stays unknown", () => {
  const message = applicationResumeFactsMessage(
    { sources: makeSources([]), earlierQuestionAnswers: [] },
    "Have you previously worked for Acme Corp or any of its subsidiaries?",
  );
  expect(message).toContain(
    "A role there, or at a subsidiary or former name the question lists, confirms Yes.",
  );
  expect(message).toContain("work history can be partial.");
  expect(message).toContain("answer No for an unlisted employer without asking");
  expect(message).toContain("separate from past applications and interviews");
  expect(message).toContain("Never infer No from a missing record");
});

it("gives Apply an earlier one-role decision as dated context, never as consent for this role", () => {
  const oneRole = {
    scope: "one_role_only" as const,
    priorRole: { company: "Acme Corp", title: "Full Stack Engineer" },
    prompt: "How do you feel about joining as an independent contractor?",
    answer: "I'd like to learn more about the contractor conditions, I might consider it.",
    options: [
      "I'd like to work as an independent contractor.",
      "I'd like to learn more about the contractor conditions, I might consider it.",
      "I'd only proceed for roles under an employment contract.",
    ],
    siteOrigin: "https://acme.example",
    country: "",
    savedAt: 1_796_071_244_844,
  };
  const message = applicationResumeFactsMessage(
    { sources: makeSources([]), earlierQuestionAnswers: [oneRole] },
    "Which of the three contractor options matches how you want to proceed?",
  );
  // The exact original scope reaches the model with the person's choice.
  expect(message).toContain('"scope":"one_role_only"');
  expect(message).toContain(
    '"priorRole":{"company":"Acme Corp","title":"Full Stack Engineer"}',
  );
  expect(message).toContain('"savedAt":1796071244844');
  expect(message).toContain(JSON.stringify(oneRole.answer));
  expect(message).toContain(
    "never assume it for this role's offer, contract, commitment or employer terms",
  );
  expect(message).toContain(
    "Reuse one directly only when it states a confirmed general fact about the person",
  );
  expect(message).toContain(
    "quote that earlier choice with its role and date in forPerson",
  );
  // Nothing to cite as an employer answer: it is not offered for reuse.
  expect(message).not.toContain("In fill_fields put storedFactId inside");
});

it("lets a confirmed personal fact saved on one site hold on every site, while employer-bound answers stay put", () => {
  const sources = makeSources([]);
  sources.reusableAnswers = [
    {
      id: "form_answer_22",
      kind: "other",
      label: "Pronouns",
      question: "What are your pronouns?",
      answer: "he/him",
      context: {
        scope: "site",
        siteOrigin: "https://jobs.board-one.example.test",
        givenBy: "person",
      },
      roleFamilies: [],
      proofEntryIds: [],
    },
  ];
  const { savedAnswers } = applicationModelFactsMessages(sources, false);
  expect(savedAnswers).toContain(
    "A confirmed personal fact such as pronouns or spoken languages travels across sites.",
  );
  expect(savedAnswers).toContain(
    "An answer about a specific employer, role, offer, referral, prior employment, interview or site-specific agreement stays with its recorded employer and site.",
  );
  expect(savedAnswers).toContain(
    "An interview or personal connection with one employer says nothing about a different employer on the same platform.",
  );
  expect(savedAnswers).toContain("compare jurisdiction, time window, events covered and exceptions");
  expect(savedAnswers).toContain("preserve currency, period and tax basis");
  // A field in another currency follows the person's setting (convert at a
  // current rate by default); the facts never order a blank-and-ask.
  expect(savedAnswers).toContain(
    "the person's pay-currency setting in your instructions says whether to convert it at a current rate and continue or to ask once",
  );
  expect(savedAnswers).not.toContain("leave it blank and ask once");
  expect(savedAnswers).not.toContain("Site answers retain their recorded siteOrigin.");
  expect(savedAnswers).toContain('"siteOrigin":"https://jobs.board-one.example.test"');
});

it("forbids raw JSON-LD/schema keys in user-facing text and accurately describes question-only tab closure on settle", () => {
  const sources = makeSources([]);
  const { job } = applicationModelFactsMessages(sources, false);
  expect(job).toContain(
    "never expose raw schema, API, or internal property names such as applicantLocationRequirements",
  );
  expect(job).toContain(
    "When pausing only for questions or an eligibility choice (no onPage step), Nestor saves filled progress and closes the browser tab on settle, then reopens and continues once answered; never claim the tab or form was left open unless an onPage step requires the person on the live tab.",
  );
});

// Live audit: the saved Kosovo -> Albania rule was asked again on Dec 1 and
// Dec 4, after the code that applied picker fallbacks was removed (#584).
it("explains a saved picker fallback rule only when one is saved", () => {
  const sources = makeSources([]);
  sources.reusableAnswers = [
    {
      id: "form_answer_20",
      kind: "other",
      label: "Country of residence",
      question: "Country of residence",
      answer: "Kosovo",
      context: { scope: "global", givenBy: "person" },
      optionFallback: {
        primary: "Kosovo",
        fallback: "Albania",
        whenNeitherOffered: "skip_application",
      },
      roleFamilies: [],
      proofEntryIds: [],
    },
  ];
  const { savedAnswers } = applicationModelFactsMessages(sources, false);
  expect(savedAnswers).toContain('"fallback":"Albania"');
  expect(savedAnswers).toContain(
    "optionFallback is the person's rule for a choice list asking that fact, including a country or location picker that leaves out their own place: choose primary when the list offers it, otherwise choose fallback without asking.",
  );
  expect(savedAnswers).toContain(
    "whenNeitherOffered skip_application means do not send",
  );

  sources.reusableAnswers = [
    { ...sources.reusableAnswers[0], optionFallback: null },
  ];
  expect(
    applicationModelFactsMessages(sources, false).savedAnswers,
  ).not.toContain("optionFallback is the person's rule");
  // A suggestion the person has not confirmed is not their rule.
  sources.reusableAnswers = [
    {
      ...sources.reusableAnswers[0],
      needsConfirmation: true,
      optionFallback: {
        primary: "Kosovo",
        fallback: "Albania",
        whenNeitherOffered: "skip_application",
      },
    },
  ];
  expect(
    applicationModelFactsMessages(sources, false).savedAnswers,
  ).not.toContain("optionFallback is the person's rule");
});

it("surfaces prior pending applications sharing an exact runtime-observed form URL across company-name variants without matching descendant paths", () => {
  const at = "2026-12-05T10:00:00.000Z";
  const formUrl =
    "https://helios.ats-example.test/o/senior-platform-engineer-17/c/new";
  const postingUrl =
    "https://helios.ats-example.test/o/senior-platform-engineer-17";
  const sources = makeSources([
    {
      source: "applications",
      id: 372,
      jobId: 1772,
      mode: "autonomous_submit",
      title: "Senior Platform Engineer",
      company: "Helios",
      location: "Remote",
      state: "needs_you",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: "Waiting on required questions.",
      url: "https://board-alpha.test/job/senior-platform-engineer/",
      applyUrl: "https://careers.helios.test/o/senior-platform-engineer-17",
      recordedUrls: [formUrl],
      openSteps: [
        {
          taskId: 184,
          kind: "question",
          siteOrigin: "https://helios.ats-example.test",
          prompt: "What is your notice period?",
          openedAt: at,
          parked: false,
        },
      ],
      submissionOutcome: null,
    },
    {
      source: "applications",
      id: 800,
      jobId: 11871,
      mode: "autonomous_submit",
      title: "Senior Platform Engineer - 100% Remote Worldwide",
      company: "Helios Operations Limited",
      location: "Remote Worldwide",
      state: "running",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: null,
      url: postingUrl,
      applyUrl: null,
      recordedUrls: [formUrl],
      submissionOutcome: null,
    },
    {
      source: "applications",
      id: 901,
      jobId: 2001,
      mode: "autonomous_submit",
      title: "Senior Platform Engineer",
      company: "Helios Operations Limited",
      location: "Remote Worldwide",
      state: "stopped",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: "Distinct posting ID should not match form URL.",
      url: "https://board-beta.test/jobs/go/2001",
      applyUrl: null,
      recordedUrls: [
        "https://helios.ats-example.test/o/senior-platform-engineer-18/c/new",
      ],
      submissionOutcome: null,
    },
    {
      source: "applications",
      id: 902,
      jobId: 2002,
      mode: "autonomous_submit",
      title: "Platform Engineer",
      company: "Helios Operations Limited",
      location: "Remote Worldwide",
      state: "stopped",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: "Descendant path must not match a parent path.",
      url: "https://careers.helios.test/careers/platform",
      applyUrl: null,
      recordedUrls: [`${postingUrl}/engineer`],
      submissionOutcome: null,
    },
  ]);
  sources.posting = {
    title: "Senior Platform Engineer - 100% Remote Worldwide",
    company: "Helios Operations Limited",
    location: "Remote Worldwide",
    description: "Build distributed systems.",
  };
  const { job } = applicationModelFactsMessages(
    sources,
    false,
    "application_800",
    undefined,
    postingUrl,
    formUrl,
  );
  const parsed = JSON.parse(job.slice(job.indexOf("\n") + 1)) as {
    sameEmployerHistory: Array<{
      id: number;
      recordedUrls?: string[];
      matchingUrls?: Array<{ url: string; current: string[]; previous: string[] }>;
      openSteps?: Array<{ prompt: string }>;
    }>;
  };
  const crossSource = parsed.sameEmployerHistory.find((r) => r.id === 372);
  expect(crossSource).toBeDefined();
  expect(crossSource?.recordedUrls).toContain(formUrl);
  expect(crossSource?.openSteps?.[0]?.prompt).toBe(
    "What is your notice period?",
  );
  expect(crossSource?.matchingUrls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        url: formUrl,
        current: expect.arrayContaining(["recorded"]) as unknown,
        previous: expect.arrayContaining(["recorded"]) as unknown,
      }),
    ]),
  );
  for (const id of [901, 902]) {
    const different = parsed.sameEmployerHistory.find((r) => r.id === id);
    expect(different).toBeDefined();
    expect(different).not.toHaveProperty("matchingUrls");
  }
});

it("surfaces prior stopped application facts on distinct same-board IDs sharing an observed form URL", () => {
  const at = "2026-12-06T10:00:00.000Z";
  const sharedFormUrl =
    "https://atlasgrid.ats-example.test/o/full-stack-engineer-1/c/new";
  const sources = makeSources([
    {
      source: "applications",
      id: 501,
      jobId: 901,
      mode: "autonomous_submit",
      title: "Full Stack Engineer",
      company: "AtlasGrid",
      location: "Remote",
      state: "stopped",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: "Employer page reported a prior company application.",
      url: "https://board-beta.test/jobs/go/901",
      applyUrl: null,
      recordedUrls: [sharedFormUrl],
      submissionOutcome: {
        outcome: "not_submitted",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [],
      },
    },
    {
      source: "applications",
      id: 502,
      jobId: 902,
      mode: "autonomous_submit",
      title: "Full Stack Engineer",
      company: "AtlasGrid",
      location: "Remote",
      state: "running",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: null,
      url: "https://board-beta.test/jobs/go/902",
      applyUrl: null,
      recordedUrls: [sharedFormUrl],
      submissionOutcome: null,
    },
  ]);
  sources.posting = {
    title: "Full Stack Engineer",
    company: "AtlasGrid",
    location: "Remote",
    description: "Build web platforms.",
  };
  const { job } = applicationModelFactsMessages(
    sources,
    false,
    "application_502",
    undefined,
    undefined,
    sharedFormUrl,
  );
  const parsed = JSON.parse(job.slice(job.indexOf("\n") + 1)) as {
    sameEmployerHistory: Array<{
      id: number;
      state: string;
      recordedUrls?: string[];
      matchingUrls?: Array<{ url: string; current: string[]; previous: string[] }>;
    }>;
  };
  const prior = parsed.sameEmployerHistory.find((r) => r.id === 501);
  expect(prior).toBeDefined();
  expect(prior?.state).toBe("stopped");
  expect(prior?.recordedUrls).toContain(sharedFormUrl);
  expect(prior?.matchingUrls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        url: sharedFormUrl,
        current: expect.arrayContaining(["recorded"]) as unknown,
        previous: expect.arrayContaining(["recorded"]) as unknown,
      }),
    ]),
  );
});
