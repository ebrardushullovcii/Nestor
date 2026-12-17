import { CandidateProfileSchema } from "@nestor/contracts";
import { describe, expect, test } from "vitest";

import {
  buildCoverLetterRequest,
  coverLetterDeliveryFor,
  coverLetterPolicyAllows,
  detectPostingLanguage,
  isCoverLetterControl,
  requiredLetterFileType,
} from "./cover-letter";
import type { ApplyAnswerSources, ApplyFormControl } from "./types";

/**
 * The letter that goes with one application.
 *
 * The rules worth holding: the same request whether the form wants a file or a
 * box, never a language the posting did not ask for, and never a letter with a
 * gap in it where a person was supposed to fill something in.
 */

function control(overrides: Partial<ApplyFormControl> = {}): ApplyFormControl {
  return {
    ref: "c0",
    kind: "long_text",
    label: "",
    groupLabel: "",
    placeholder: "",
    required: false,
    disabled: false,
    readOnly: false,
    visible: true,
    value: "",
    checked: false,
    options: [],
    selectedOptionLabel: "",
    invalid: false,
    validationMessage: "",
    questionKind: "other",
    answerControlType: "text",
    answered: false,
    ...overrides,
  };
}

function sources(description: string): ApplyAnswerSources {
  return {
    profile: CandidateProfileSchema.parse({
      id: "candidate_test",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform engineer",
      summary: "Builds dependable internal tools.",
      currentLocation: "Manchester",
      yearsExperience: 8,
      baseResume: {
        id: "resume_test",
        fileName: "resume.txt",
        uploadedAt: "2026-09-01T09:00:00.000Z",
        textContent: "Resume",
        textUpdatedAt: "2026-09-01T09:00:00.000Z",
        extractionStatus: "ready",
      },
    }),
    resumeText: "Robin Ashford. 8 years of platform engineering.",
    posting: {
      title: "Platform Engineer",
      company: "Northwind Tools",
      location: "Manchester",
      description,
    },
    reusableAnswers: [],
    documents: [],
  };
}

describe("the letter one application sends", () => {
  test("a file field and a text box are the same request", () => {
    const fileField = control({
      kind: "file",
      label: "Cover letter",
      questionKind: "cover_letter",
    });
    const textBox = control({
      label: "Why do you want to work here?",
      questionKind: "cover_letter",
    });

    expect(isCoverLetterControl(fileField)).toBe(true);
    expect(isCoverLetterControl(textBox)).toBe(true);
    expect(coverLetterDeliveryFor(fileField)).toBe("file");
    expect(coverLetterDeliveryFor(textBox)).toBe("text");
  });

  test("the saved letter policy distinguishes required and optional fields", () => {
    const required = control({ label: "Cover letter", required: true });
    const optional = control({ label: "Cover letter", required: false });

    expect(coverLetterPolicyAllows(required, "when_required")).toBe(true);
    expect(coverLetterPolicyAllows(optional, "when_required")).toBe(false);
    expect(coverLetterPolicyAllows(optional, "when_possible")).toBe(true);
    expect(coverLetterPolicyAllows(required, "never")).toBe(false);
  });

  test("a form that names one file type is taken at its word", () => {
    expect(
      requiredLetterFileType(
        control({ kind: "file", label: "Cover letter (PDF only)" }),
      ),
    ).toBe("pdf");
    expect(
      requiredLetterFileType(
        control({ kind: "file", label: "Cover letter (Word document)" }),
      ),
    ).toBe("docx");
    // Offered a choice, the form is left to decide nothing.
    expect(
      requiredLetterFileType(
        control({ kind: "file", label: "Cover letter (PDF or DOCX)" }),
      ),
    ).toBeNull();
  });

  test("the posting's language is followed, and only when it is clear", () => {
    expect(
      detectPostingLanguage(
        "Wir suchen eine Person mit Erfahrung und Freude an der Arbeit mit uns bei einem Team das fur Qualitat steht und das Produkt",
      ),
    ).toBe("German");
    expect(detectPostingLanguage("Own the internal platform.")).toBeNull();
  });

  test("a saved preference overrides the posting's language", () => {
    const request = buildCoverLetterRequest({
      sources: sources(
        "Wir suchen eine Person und wir arbeiten mit einem Team fur das Produkt",
      ),
      preference: {
        tone: "plain_professional",
        length: "standard",
        language: "English",
        sample: null,
      },
    });
    expect(request.language).toBe("English");
    expect(request.prompt).toContain("Write it in English.");
  });

  test("the letter is told exactly what it may be built from", () => {
    const request = buildCoverLetterRequest({
      sources: sources("Own the internal platform."),
      preference: {
        tone: "direct",
        length: "short",
        language: null,
        sample: "I have always liked building tools that other people rely on.",
      },
    });

    expect(request.groundedIn.join("\n")).toContain("Original imported resume");
    expect(request.groundedIn.join("\n")).toContain("Saved sample letter");
    expect(request.prompt).toContain('"headline": "Platform engineer"');
    expect(request.prompt).toContain('"yearsExperience": 8');
    expect(request.groundedIn.join("\n")).not.toContain("{\n");
    expect(request.groundedIn).toContain(
      "Profile summary: Builds dependable internal tools.",
    );
    expect(request.prompt).toContain("About 120 words");
    expect(request.prompt).toContain("Direct and brief");
    expect(request.prompt).toContain(
      "Give each clause the subject it needs and cut needless repetition.",
    );
    expect(request.prompt).toContain(
      "Use separate clauses or sentences for distinct results, giving each its own verb.",
    );
    expect(request.prompt).toContain(
      "Keep each number, time span, and qualifier with the fact it describes.",
    );
    expect(request.prompt).toContain(
      "Turn standalone feature lists into sentences that say what the product does.",
    );
    expect(request.prompt).toContain(
      "Use the original imported resume and saved Profile to clarify how facts and qualifiers relate",
    );
    expect(request.prompt).toContain("Match the voice, not the content");
    expect(request.prompt).toContain(
      "Ground claims about skills, experience, achievements and qualifications in the saved Profile, original imported resume or a relevant confirmed answer.",
    );
    expect(request.prompt).toContain(
      "never turn a job requirement into a claim that the person has done it",
    );
  });
});

test("letter request supplies current date and role dates, and asks for posting-specific examples", () => {
  const profile = sources("Research and accessible prototyping.").profile;
  profile.experiences = [
    {
      id: "warehouse",
      companyName: "Example logistics",
      title: "Warehouse manager",
      startDate: "2019-01",
      isCurrent: true,
      endDate: null,
      isDraft: false,
      summary: null,
      achievements: [],
      skills: [],
      domainTags: [],
      companyUrl: null,
      employmentType: null,
      location: null,
      workMode: [],
      peopleManagementScope: null,
      ownershipScope: null,
    },
  ];
  const request = buildCoverLetterRequest({
    sources: {
      profile,
      resumeText: null,
      posting: {
        title: "Designer",
        company: "Example",
        location: "Remote",
        description: "Research and accessible prototyping.",
      },
      reusableAnswers: [],
      documents: [],
    },
    preference: {
      length: "short",
      tone: "plain_professional",
      language: null,
      sample: null,
    },
    today: "2026-10-02",
  });
  expect(request.prompt).toContain("Today: 2026-10-02");
  expect(request.prompt).toContain('"startDate": "2019-01"');
  expect(request.prompt).toContain('"isCurrent": true');
  expect(request.prompt).toContain("two or three supported examples");
  expect(request.prompt).toContain("omit the duration");
});

test("letter input makes accepted contacts and role constraints authoritative", () => {
  const input = sources("Full-time contract work in Boston.");
  input.profile.email = "accepted@example.test";
  input.reusableAnswers = [
    ...input.reusableAnswers,
    {
      id: "availability",
      kind: "availability",
      label: "Availability",
      question: "Availability",
      answer: "20–30 hours, London only",
      roleFamilies: [],
      proofEntryIds: [],
    },
  ];
  input.profile.narrative.nextChapterSummary = "A senior in-house role";
  input.resumeText =
    "Robin Ashford. Old contact rejected@example.test. Built internal tools.";
  const request = buildCoverLetterRequest({
    sources: input,
    preference: {
      tone: "formal",
      length: "detailed",
      language: "French",
      sample: null,
    },
  });
  expect(request.prompt).toContain('"email": "accepted@example.test"');
  expect(request.prompt).toContain("20–30 hours, London only");
  expect(request.prompt).toContain("incompatible generic career goal");
  expect(request.prompt).toContain(
    "current saved profile name and contact details",
  );
  expect(request.groundedIn.join("\n")).not.toContain("rejected@example.test");
});

test("review evidence has single stops and the letter receives complete facts", () => {
  const applicant = sources("Build tools").profile;
  const originalResume =
    "Restored the archive catalog in 45 minutes. Maintained 98% indexing accuracy. " +
    "A".repeat(8_000) +
    "ORIGINAL_RESUME_TAIL";
  applicant.baseResume.textContent = originalResume;
  applicant.proofBank = CandidateProfileSchema.parse({
    ...applicant,
    proofBank: [
      { id: "proof", title: "Reporting.", claim: "Cut reporting time." },
    ],
  }).proofBank;
  const reusableAnswers = [
    {
      id: "pay",
      kind: "salary_expectation" as const,
      label: "Current pay?",
      question: "Current pay?",
      answer: "PRIVATE_HISTORY_SENTINEL",
      proofEntryIds: [],
      roleFamilies: [],
    },
  ];
  const request = buildCoverLetterRequest({
    sources: {
      profile: applicant,
      resumeText: "I used a document assistant daily across three projects.",
      posting: {
        title: "Engineer",
        company: "Synthetic",
        location: "Remote",
        description: "Build tools",
      },
      reusableAnswers,
      documents: [],
    },
    preference: {
      tone: "direct",
      length: "short",
      language: null,
      sample: null,
    },
  });
  expect(request.prompt).toContain("PRIVATE_HISTORY_SENTINEL");
  expect(request.prompt).not.toContain(
    "I used a document assistant daily across three projects.",
  );
  expect(request.prompt).toContain(`"text": "${originalResume}"`);
  expect(request.prompt).toContain("Cut reporting time.");
  expect(request.prompt).toContain("Do not ask the employer to accommodate");
  expect(request.groundedIn.join(" ")).not.toContain("..");
});

test("cover letters and intro-note grounding carry explicit employer/project or unattributed proof provenance", () => {
  const input = sources("Build SQL reporting pipelines");
  input.profile = CandidateProfileSchema.parse({
    ...input.profile,
    experiences: [
      {
        id: "exp_northwind",
        companyName: "Northwind Commerce",
        title: "Senior Full-Stack Engineer",
        startDate: "2024-01",
        isCurrent: true,
        achievements: ["Shipped edge cart caching across 12 storefronts."],
      },
      {
        id: "exp_harbor",
        companyName: "Harbor Data L.L.C",
        title: "Database Consultant",
        startDate: "2021-06",
        endDate: "2023-12",
        achievements: [
          "Optimized SQL Server stored procedures and composite indexes, reducing critical billing query times by 55%.",
        ],
      },
    ],
    proofBank: [
      {
        id: "proof_harbor_sql",
        title: "Database Consultant",
        claim:
          "Optimized SQL Server stored procedures and composite indexes, reducing critical billing query times by 55%.",
        heroMetric: "55%",
      },
      {
        id: "proof_unattributed",
        title: "Community mentoring",
        claim: "Mentored 25 early-career engineers on testing practices.",
      },
    ],
  });

  const request = buildCoverLetterRequest({
    sources: input,
    preference: {
      tone: "direct",
      length: "short",
      language: null,
      sample: null,
    },
  });

  expect(request.prompt).toContain(
    "Never transfer an accomplishment from one employer to another",
  );
  expect(request.prompt).toContain(
    "name each employer or project explicitly in its own clause",
  );
  expect(request.prompt).toContain(
    "Within a paragraph dedicated to a single employer or project",
  );
  expect(request.prompt).toContain("skip canned openers");
  expect(request.prompt).toContain("without a laundry-list skills recap");
  expect(request.prompt).toContain("even for short letters");
  expect(request.prompt).toContain(
    "Make the target role, employer, and the person's grounded motivation clear early",
  );
  expect(request.prompt).toContain(
    "Present each accomplishment, duty, and tool once",
  );
  expect(request.prompt).toContain('"employerName": "Harbor Data L.L.C"');
  expect(request.prompt).toContain('"attribution": "unattributed"');
  expect(
    request.groundedIn.some(
      (line) =>
        line.includes(
          "Proof (inferred: Harbor Data L.L.C — Database Consultant)",
        ) && line.includes("55%"),
    ),
  ).toBe(true);
  expect(
    request.groundedIn.some(
      (line) =>
        line.includes("Unattributed proof point (no employer linked)") &&
        line.includes("Mentored 25 early-career engineers"),
    ),
  ).toBe(true);
  expect(request.groundedIn.join(" ")).not.toContain("..");
});

test("cover letter prompt enforces a unified candidate voice and avoids meta-tailoring or dense bullet copy-paste", () => {
  const request = buildCoverLetterRequest({
    sources: sources("Own identity, SSO, and platform reliability."),
    preference: {
      tone: "plain_professional",
      length: "standard",
      language: null,
      sample: null,
    },
  });

  expect(request.prompt).toContain("unified candidate voice");
  expect(request.prompt).toContain("attached resume IS the candidate's own background");
  expect(request.prompt).toContain("never contrast 'my profile' with 'my attached CV'");
  expect(request.prompt).toContain("never mention resume tailoring, drafting, tailoring modes, or skill extensions");
  expect(request.prompt).toContain("verbatim copy-paste of multi-metric resume bullets");
  expect(request.prompt).toContain("40-word metric-packed sentences");
});

test("the letter request never asks the writer to leave notes for the person in the letter", () => {
  const request = buildCoverLetterRequest({
    sources: sources("Own the internal platform. Full-time, on site in Berlin."),
    preference: {
      tone: "plain_professional",
      length: "standard",
      language: null,
      sample: null,
    },
  });
  expect(request.prompt).not.toContain("flag it for the person");
  expect(request.prompt).toContain(
    "the letter goes to the employer, so it never contains notes, flags or questions for the person",
  );
});
