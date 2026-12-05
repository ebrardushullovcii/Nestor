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
    expect("url" in jobFacts.sameEmployerHistory[0]!).toBe(false);
    expect(jobFacts.sameEmployerHistory[0]!.applyUrl).toBeNull();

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
