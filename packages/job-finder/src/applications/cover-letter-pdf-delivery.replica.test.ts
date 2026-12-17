/**
 * A cover letter written for the person, printed to PDF and attached beside
 * the resume, end to end on a local replica employer form. Synthetic
 * applicants only; nothing here leaves 127.0.0.1.
 *
 * The real pieces under test: the letter writer's prompt boundary
 * (buildApplyLetterDependencies), the one-letter-per-application provider,
 * the apply agent's create_application_document and upload tools, and the
 * Playwright page mechanics that set the files on the form. Electron's print
 * window is stood in by headless Chromium printing the letter (the desktop
 * print path and its file naming are covered in
 * apps/desktop/src/main/adapters/job-finder-document-manager.letter-docx.test.ts).
 *
 * The scripted model plays both roles a real model plays: it drives the form,
 * and when asked to write the letter it returns that profession's letter.
 * What the writer is given is the product under test.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  APPLICATION_DOCUMENT_GROUNDING,
  createApplyPageHands,
  runApplyAgent,
  type ApplyDocument,
} from "@nestor/browser-agent";
import { createPlaywrightApplyPageMechanics } from "@nestor/browser-runtime";
import type { CandidateProfile, SavedJob } from "@nestor/contracts";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createSeed } from "../test-fixtures";
import { buildApplyLetterDependencies } from "../internal/agent-application-preparation";
import { createApplicationLetterProvider } from "../internal/application-letter-provider";
import type { RenderedLetterArtifact } from "../internal/workspace-service-contracts";

type Persona = {
  key: string;
  fullName: string;
  headline: string;
  summary: string;
  employer: string;
  role: string;
  achievement: string;
  skills: string[];
  job: { title: string; company: string; description: string };
  letter: string;
};

const PERSONAS: Persona[] = [
  {
    key: "software",
    fullName: "Priya Raman",
    headline: "Backend engineer",
    summary: "Backend engineer who keeps freight booking services dependable.",
    employer: "Harborline Logistics",
    role: "Backend Engineer",
    achievement:
      "Rebuilt the booking API's retry path, cutting failed carrier bookings from 4% to under 1%.",
    skills: ["Go", "PostgreSQL", "Kafka"],
    job: {
      title: "Senior Backend Engineer",
      company: "Tidewater Systems",
      description:
        "Own the services that schedule port deliveries. Go, PostgreSQL, on-call rotation.",
    },
    letter:
      "Dear Tidewater Systems Hiring Team,\n\nFailed carrier bookings were my problem to solve at Harborline Logistics: I rebuilt the booking API's retry path and brought failures from 4% to under 1%.\n\nScheduling port deliveries has the same shape, and I would like to help Tidewater keep those services dependable.\n\nSincerely,\nPriya Raman",
  },
  {
    key: "nurse",
    fullName: "Jordan Avery-Lee",
    headline: "Registered nurse, cardiac step-down",
    summary:
      "Registered nurse with six years on a cardiac step-down unit, including charge shifts.",
    employer: "St. Brigid Hospital",
    role: "Registered Nurse, Cardiac Step-Down",
    achievement:
      "Precepted eleven new graduate nurses and led the unit's move to bedside shift report.",
    skills: ["Telemetry monitoring", "ACLS", "Patient education"],
    job: {
      title: "Charge Nurse, Cardiac Step-Down (Nights)",
      company: "Riverside Medical Center",
      description:
        "Lead a 24-bed cardiac step-down unit overnight. Current RN licence and ACLS required.",
    },
    letter:
      "Dear Riverside Medical Center Hiring Team,\n\nSix years on a cardiac step-down unit at St. Brigid Hospital taught me to catch a patient's decline early, and your overnight charge role asks for exactly that judgment.\n\nAt St. Brigid I precepted eleven new graduate nurses and led our move to bedside shift report.\n\nI would like to bring that steadiness to Riverside's nights.\n\nSincerely,\nJordan Avery-Lee",
  },
  {
    key: "operations",
    fullName: "Marisol Ortega",
    headline: "Warehouse operations supervisor",
    summary:
      "Operations supervisor running a two-shift cold-chain distribution floor.",
    employer: "Cascade Distribution",
    role: "Warehouse Operations Supervisor",
    achievement:
      "Reworked the pick-path and dock schedule, lifting on-time dispatch from 88% to 97% across two shifts.",
    skills: ["Shift scheduling", "Cold-chain compliance", "Forklift safety"],
    job: {
      title: "Operations Manager",
      company: "Northgate Foods",
      description:
        "Run a 60-person chilled distribution centre across three shifts. Food-safety audits.",
    },
    letter:
      "Dear Northgate Foods Hiring Team,\n\nRunning Cascade Distribution's two-shift cold-chain floor, I reworked our pick-path and dock schedule and lifted on-time dispatch from 88% to 97%.\n\nYour chilled centre's three shifts and audit calendar are the work I want next.\n\nKind regards,\nMarisol Ortega",
  },
  {
    key: "finance",
    fullName: "Daniel Okafor",
    headline: "Senior accountant",
    summary:
      "Senior accountant who owns month-end close and variance reporting for a mid-size firm.",
    employer: "Whitmore & Pryce LLP",
    role: "Senior Accountant",
    achievement:
      "Shortened month-end close from nine working days to five by rebuilding the accruals schedule.",
    skills: ["Month-end close", "Variance analysis", "Excel modelling"],
    job: {
      title: "Financial Analyst, FP&A",
      company: "Bellweather Retail Group",
      description:
        "Build the monthly forecast and explain store-level variances to regional directors.",
    },
    letter:
      "Dear Bellweather Retail Group Hiring Team,\n\nAt Whitmore & Pryce LLP I shortened month-end close from nine working days to five by rebuilding the accruals schedule, which left time for the variance work your FP&A team does every month.\n\nI would welcome the chance to explain Bellweather's store numbers to the people who run them.\n\nSincerely,\nDaniel Okafor",
  },
];

/** Jargon that would mean the writer was primed for software work. */
const SOFTWARE_JARGON =
  /\b(software|developers?|engineering|codebase|coding|programming|deploy\w*|APIs?|tech stack|sprints?|pull requests?|GitHub|repositor(?:y|ies)|microservices?|Figma|React|design systems?|backend|frontend)\b/iu;

/** Internal tailoring, storage and identity words that are not letter facts. */
const INTERNAL_META =
  /aggressive|skill extension|\b(?:tailoringMode|tailored_resume|storagePath|extractionStatus|sha256|applicationId|idempotencyKey|aiBehavior)\b/iu;

/** An unconfirmed role the person has not accepted; never letter evidence. */
const DRAFT_ROLE = "Unconfirmed Draft Role";

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

function profileFor(persona: Persona): CandidateProfile {
  const seed = createSeed().profile;
  const [firstName, ...rest] = persona.fullName.split(" ");
  const resumeText = [
    persona.fullName,
    persona.headline,
    "",
    `${persona.role}, ${persona.employer}, 2019 - present`,
    persona.achievement,
    "",
    `Skills: ${persona.skills.join(", ")}`,
  ].join("\n");
  return {
    ...seed,
    id: `candidate_${persona.key}`,
    firstName: firstName!,
    lastName: rest.join(" "),
    fullName: persona.fullName,
    headline: persona.headline,
    summary: persona.summary,
    email: `${persona.key}@example.test`,
    phone: null,
    portfolioUrl: null,
    linkedinUrl: null,
    narrative: {
      professionalStory: persona.summary,
      nextChapterSummary: null,
      careerTransitionSummary: null,
      differentiators: [],
      motivationThemes: [],
    },
    proofBank: [],
    applicationIdentity: {
      preferredEmail: `${persona.key}@example.test`,
      preferredPhone: null,
      preferredLinkIds: [],
    },
    baseResume: {
      ...seed.baseResume,
      id: `resume_${persona.key}`,
      fileName: `${slug(persona.fullName)}-resume.pdf`,
      storagePath: null,
      sha256: null,
      textContent: resumeText,
    },
    targetRoles: [persona.job.title],
    skills: persona.skills,
    skillGroups: {
      coreSkills: persona.skills,
      tools: [],
      languagesAndFrameworks: [],
      softSkills: [],
      highlightedSkills: [],
    },
    experiences: [
      {
        ...seed.experiences[0]!,
        id: `experience_${persona.key}`,
        companyName: persona.employer,
        title: persona.role,
        startDate: "2019-03",
        summary: persona.summary,
        achievements: [persona.achievement],
        skills: persona.skills,
      },
      {
        ...seed.experiences[0]!,
        id: `experience_${persona.key}_draft`,
        companyName: `${DRAFT_ROLE} Employer`,
        title: DRAFT_ROLE,
        isDraft: true,
        summary: null,
        achievements: [`${DRAFT_ROLE} achievement`],
        skills: [],
      },
    ],
    education: [],
    links: [],
    projects: [],
  };
}

function jobFor(persona: Persona): SavedJob {
  const seedJob = createSeed().savedJobs[0]!;
  return {
    ...seedJob,
    id: `job_${persona.key}`,
    title: persona.job.title,
    company: persona.job.company,
    location: "On site",
    description: persona.job.description,
  };
}

const FORM = `<!doctype html><title>Replica employer application</title>
<h1>Apply</h1>
<form method="post" action="/submit" enctype="multipart/form-data">
  <div>
    <label for="resume">Resume (PDF)</label>
    <input id="resume" name="resume" type="file" accept="application/pdf" required>
  </div>
  <div>
    <label for="cover">Cover letter (PDF)</label>
    <input id="cover" name="cover_letter" type="file" accept="application/pdf" required>
  </div>
  <button>Submit application</button>
</form>`;
const CONFIRMATION = "Application received";

type Received = {
  path: string;
  letterText: string | null;
  files: Record<string, { name: string; type: string; bytes: Buffer }>;
};

let browser: Browser;
let printDirectory: string;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  printDirectory = await mkdtemp(path.join(tmpdir(), "nestor-letter-replica-"));
});

afterAll(async () => {
  await browser?.close();
  await rm(printDirectory, { recursive: true, force: true });
});

/** Chromium print of a plain letter page, as the desktop export prints one. */
async function printPdf(html: string): Promise<Buffer> {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    return Buffer.from(
      await page.pdf({ format: "Letter", preferCSSPageSize: true }),
    );
  } finally {
    await page.close();
  }
}

function letterHtml(text: string, author: string): string {
  const paragraphs = text
    .split(/\n{2,}/u)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/gu, "<br />")}</p>`)
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(author)} — cover letter</title><style>@page{size:Letter;margin:22mm 20mm}body{font-family:Georgia,serif;font-size:11.5pt}</style></head><body>${paragraphs}</body></html>`;
}

/** The desktop renderer's contract: exact bytes on disk plus their hash. */
function createLetterRenderer() {
  const rendered: Array<Extract<RenderedLetterArtifact, { ok: true }>> = [];
  const printed: string[] = [];
  return {
    rendered,
    printed,
    async renderLetterArtifact(input: {
      text: string;
      profile: CandidateProfile;
      fileType: "pdf" | "docx" | "txt" | null;
    }): Promise<RenderedLetterArtifact> {
      if (input.fileType && input.fileType !== "pdf")
        return { ok: false, reason: "Only PDF is printed in this replica." };
      const directory = path.join(printDirectory, randomUUID());
      await mkdir(directory, { recursive: true });
      const fileName = `${slug(input.profile.fullName ?? "")}-cover-letter.pdf`;
      const storagePath = path.join(directory, fileName);
      const bytes = await printPdf(
        letterHtml(input.text, input.profile.fullName ?? ""),
      );
      printed.push(input.text);
      await writeFile(storagePath, bytes);
      const artifact = {
        ok: true as const,
        fileName,
        mimeType: "application/pdf",
        storagePath,
        sha256: sha256(await readFile(storagePath)),
      };
      rendered.push(artifact);
      return artifact;
    },
  };
}

async function startEmployer(alsoText: boolean) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (request.method !== "POST") {
      response.end(
        alsoText
          ? FORM.replace(
              "<button>",
              '<label for="letter_text">Cover letter text</label><textarea id="letter_text" name="letter_text" required>Earlier draft</textarea><button>',
            )
          : FORM,
      );
      return;
    }
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request as AsyncIterable<Uint8Array>)
        chunks.push(Buffer.from(chunk));
      const data = await new Request("http://replica/", {
        method: "POST",
        headers: { "content-type": request.headers["content-type"]! },
        body: Buffer.concat(chunks),
      }).formData();
      const files: Received["files"] = {};
      for (const [name, value] of data.entries())
        if (value instanceof File && value.size > 0)
          files[name] = {
            name: value.name,
            type: value.type,
            bytes: Buffer.from(await value.arrayBuffer()),
          };
      const text = data.get("letter_text");
      received.push({
        path: request.url ?? "",
        letterText: typeof text === "string" ? text : null,
        files,
      });
      if (files.resume && files.cover_letter) {
        response.end(`<h1>${CONFIRMATION}</h1>`);
      } else {
        response.statusCode = 422;
        response.end("<h1>Please attach both files.</h1>");
      }
    })().catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No replica port");
  return {
    url: `http://127.0.0.1:${address.port}/apply`,
    received,
    close: () =>
      new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

type WriterCall = { system: string; user: string };

async function applyAs(persona: Persona, approvedLetterText?: string) {
  const profile = profileFor(persona);
  const job = jobFor(persona);
  const seed = createSeed();
  const renderer = createLetterRenderer();
  const writerCalls: WriterCall[] = [];
  const decisions: string[] = [];
  const toolResults: string[] = [];

  const resumeBytes = await printPdf(
    letterHtml(profile.baseResume.textContent ?? "", persona.fullName),
  );
  const resume: ApplyDocument = {
    id: `resume_document_${persona.key}`,
    kind: "resume",
    label: "Your resume",
    fileName: `${slug(persona.fullName)}-resume.pdf`,
    mimeType: "application/pdf",
    sha256: sha256(resumeBytes),
    loadBytes: () => Promise.resolve(new Uint8Array(resumeBytes)),
  };

  const employer = await startEmployer(Boolean(approvedLetterText));
  const page = await browser.newPage();
  try {
    await page.goto(employer.url);
    const raw = createPlaywrightApplyPageMechanics(page);
    const hands = createApplyPageHands(raw);
    let submitCallId: string | null = null;

    type Messages = ReadonlyArray<{ role: string; content?: string | null }>;
    const chatWithTools = (
      messages: Messages,
      tools: readonly unknown[],
    ): Promise<{
      content?: string;
      toolCalls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }> => {
      const system = messages[0]?.content ?? "";
      if (system.startsWith("You write employer-ready application documents")) {
        expect(tools).toEqual([]);
        writerCalls.push({
          system,
          user: String(messages[1]?.content ?? ""),
        });
        return Promise.resolve({ content: persona.letter });
      }
      for (const message of messages)
        if (message.role === "tool" && message.content)
          toolResults.push(message.content);
      const call = (name: string, args: object) => {
        decisions.push(name);
        const id = `replica-${persona.key}-${decisions.length}`;
        if (name === "submit_application") submitCallId = id;
        return Promise.resolve({
          toolCalls: [
            {
              id,
              type: "function" as const,
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        });
      };
      const view =
        messages
          .map(({ content }) => content ?? "")
          .findLast((content) =>
            content.includes(`Page: ${new URL(employer.url).origin}/`),
          ) ??
        "";
      const resumeRef = /^- (\w+) \[file\] · Resume \(PDF\)/mu.exec(view)?.[1];
      const coverRef = /^- (\w+) \[file\] · Cover letter \(PDF\)/mu.exec(
        view,
      )?.[1];
      const submitRef = /^- (\w+): Submit application/mu.exec(view)?.[1];
      const created = toolResults
        .map((content) => /Use documentId (\S+) with upload/u.exec(content))
        .find(Boolean)?.[1];

      if (approvedLetterText && decisions.length === 0) {
        const textRef = /^- (\w+) \[\w+\] · Cover letter text/mu.exec(view)?.[1];
        if (!textRef) throw new Error("The replica's cover letter text field was missing: " + view);
        return call("type", { ref: textRef, text: "letter" });
      }
      if (decisions.length === 0 && coverRef)
        return call("create_application_document", {
          purpose: "cover_letter",
          instructions: "The form asks for a cover letter as a PDF upload.",
          fileType: "pdf",
          ref: coverRef,
        });
      if (decisions.length === 1 && resumeRef)
        return call("upload", { ref: resumeRef, documentId: resume.id });
      if (decisions.length === 2 && coverRef && (created || approvedLetterText))
        return call("upload", { ref: coverRef, documentId: approvedLetterText ? "letter" : created });
      if (decisions.length === 3 && submitRef)
        return call("submit_application", { ref: submitRef });
      if (decisions.length === 4 && view.includes(CONFIRMATION) && submitCallId)
        return call("record_send_outcome", {
          sendCallId: submitCallId,
          outcome: "confirmed",
          evidence: CONFIRMATION,
        });
      return call("finish", {
        reason: view.includes(CONFIRMATION)
          ? CONFIRMATION
          : `Unexpected page after ${decisions.join(", ")}`,
      });
    };

    const letterDependencies = buildApplyLetterDependencies({
      aiClient: { chatWithTools: chatWithTools as never },
      documentManager: {
        renderLetterArtifact: (input) => renderer.renderLetterArtifact(input),
      },
      job,
      profile,
      settings: seed.settings,
    });
    if (!letterDependencies) throw new Error("No letter writer");

    const result = await runApplyAgent(
      {
        hands,
        application: {
          jobId: job.id,
          applicationId: `application_${persona.key}`,
          startingUrl: employer.url,
          continuation: { sourceUrls: [employer.url] },
        },
        siteLabel: "Replica employer",
        authority: {
          mode: "autonomous_submit",
          submitAuthorized: true,
          allowedOrigins: [new URL(employer.url).origin],
          preApprovedAttestationKinds: [],
          salaryDisclosure: "answer_from_profile",
        },
        sources: {
          profile,
          posting: {
            title: job.title,
            company: job.company,
            location: job.location,
            description: job.description,
          },
          resumeText: null,
          reusableAnswers: [],
          documents: [resume],
          ...(approvedLetterText ? { approvedLetterText } : {}),
        },
        letters: createApplicationLetterProvider({
          ...letterDependencies,
          application: {
            jobId: job.id,
            applicationId: `application_${persona.key}`,
          },
        }),
        submitApplication: async ({ actionRef }) => {
          await raw.clickElement(actionRef);
          await page.getByRole("heading", { name: CONFIRMATION }).waitFor();
          return { outcome: "outcome_uncertain", content: CONFIRMATION };
        },
        recordSendOutcome: ({ sendCallId, outcome, evidence }) =>
          Promise.resolve({
            recorded:
              sendCallId === submitCallId &&
              outcome === "confirmed" &&
              evidence === CONFIRMATION,
            content: evidence,
          }),
      },
      { chatWithTools: chatWithTools as never },
    );
    return {
      result,
      decisions,
      toolResults,
      writerCalls,
      rendered: renderer.rendered,
      printed: renderer.printed,
      received: employer.received,
      resume,
      resumeBytes,
    };
  } finally {
    await page.close();
    await employer.close();
  }
}

describe("cover letter PDF delivery across professions", () => {
  const runs = new Map<string, Awaited<ReturnType<typeof applyAs>>>();

  test("the person's saved correction replaces old text and reaches the employer as the same PDF, without another writer call", async () => {
    const text = "Dear hiring team,\n\nThis is my revised letter.\n\nAlex";
    const run = await applyAs(PERSONAS[0]!, text);
    expect(run.result.outcome).toBe("submitted");
    expect(run.writerCalls).toHaveLength(0);
    expect(run.printed).toEqual([text]);
    expect(run.received).toHaveLength(1);
    const sent = run.received[0]!;
    expect(sent.letterText?.replaceAll("\r\n", "\n")).toBe(text);
    expect(sha256(sent.files.cover_letter!.bytes)).toBe(run.rendered[0]?.sha256);
    expect(sha256(sent.files.resume!.bytes)).toBe(run.resume.sha256);
    expect(run.result.attachments.find((file) => file.fileName.endsWith("-cover-letter.pdf"))?.reviewText?.text).toBe(text);
  });

  for (const persona of PERSONAS) {
    test(`${persona.key}: the resume and the written cover-letter PDF reach the employer byte for byte under clean names`, async () => {
      const run = await applyAs(persona);
      runs.set(persona.key, run);

      expect(run.decisions).toEqual([
        "create_application_document",
        "upload",
        "upload",
        "submit_application",
        "record_send_outcome",
        "finish",
      ]);
      expect(run.result.outcome).toBe("submitted");

      // One letter was written and printed, from the profession's own facts.
      expect(run.writerCalls).toHaveLength(1);
      expect(run.rendered).toHaveLength(1);
      const letter = run.rendered[0]!;
      const letterBytes = await readFile(letter.storagePath);
      expect(sha256(letterBytes)).toBe(letter.sha256);
      expect(letterBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");

      // The model was told the file it can attach, under the employer name.
      expect(run.toolResults.join("\n")).toContain(
        `(${slug(persona.fullName)}-cover-letter.pdf)`,
      );
      expect(run.toolResults.join("\n")).toContain(persona.letter);

      // Exactly one send, carrying both files unchanged.
      expect(run.received).toHaveLength(1);
      const sent = run.received[0]!;
      expect(sent.path).toBe("/submit");
      expect(Object.keys(sent.files).sort()).toEqual(["cover_letter", "resume"]);
      expect(sent.files.resume).toMatchObject({
        name: `${slug(persona.fullName)}-resume.pdf`,
        type: "application/pdf",
      });
      expect(sha256(sent.files.resume!.bytes)).toBe(run.resume.sha256);
      expect(sent.files.cover_letter).toMatchObject({
        name: `${slug(persona.fullName)}-cover-letter.pdf`,
        type: "application/pdf",
      });
      expect(sha256(sent.files.cover_letter!.bytes)).toBe(letter.sha256);
      for (const file of Object.values(sent.files)) {
        // No epoch prefixes, storage folders, UUIDs or internal job ids.
        expect(file.name).not.toMatch(/\d{6,}|[0-9a-f]{8}-|job_|application_|\//u);
      }

      // What the run recorded is what the employer received.
      const attachments = run.result.attachments.map((entry) => ({
        fileName: entry.fileName,
        savedSha256: entry.savedSha256,
      }));
      expect(attachments).toEqual(
        expect.arrayContaining([
          {
            fileName: `${slug(persona.fullName)}-resume.pdf`,
            savedSha256: run.resume.sha256,
          },
          {
            fileName: `${slug(persona.fullName)}-cover-letter.pdf`,
            savedSha256: letter.sha256,
          },
        ]),
      );
      const recordedLetter = run.result.attachments.find(
        (entry) => entry.fileName.endsWith("-cover-letter.pdf"),
      );
      expect(recordedLetter?.reviewText?.text).toBe(persona.letter);
    }, 60_000);
  }

  test("every profession gets the same writer instructions, with no software priming and no internal tailoring language", () => {
    expect(runs.size).toBe(PERSONAS.length);
    const systems = new Set(
      [...runs.values()].map((run) => run.writerCalls[0]!.system),
    );
    // One set of instructions for every profession; nothing branches on field.
    expect(systems.size).toBe(1);
    const [system] = [...systems];
    expect(system).not.toMatch(SOFTWARE_JARGON);
    // Same-field moves are not told to pretend the field is new to them.
    expect(system).not.toContain(
      "Keep each employer's industry distinct from the target posting's industry",
    );

    // The single sentence that forbids talking about tailoring is guidance
    // to the writer; beyond it, no tailoring or storage language reaches it.
    const withoutProhibition = (text: string) =>
      text.split(APPLICATION_DOCUMENT_GROUNDING).join("");
    expect(withoutProhibition(system!)).not.toMatch(/tailor/iu);
    expect(withoutProhibition(system!)).not.toMatch(INTERNAL_META);

    for (const persona of PERSONAS) {
      const user = runs.get(persona.key)!.writerCalls[0]!.user;
      // Grounded in this person's own record and this posting.
      for (const fact of [
        persona.fullName,
        persona.employer,
        persona.achievement,
        persona.job.title,
        persona.job.company,
        persona.job.description,
      ])
        expect(user).toContain(fact);
      expect(user).toContain(
        "Form request or revision: The form asks for a cover letter as a PDF upload.",
      );
      // The apply model's note is labelled as a private brief, and the
      // writer is told which field the letter is for.
      expect(user).toContain(
        "The next line is a private brief from the application assistant.",
      );
      expect(user).toContain("Form field this document answers");
      // Nothing from another applicant, nor from the seed fixture.
      for (const other of PERSONAS.filter((entry) => entry !== persona)) {
        expect(user).not.toContain(other.fullName);
        expect(user).not.toContain(other.employer);
        expect(user).not.toContain(other.achievement);
      }
      for (const leftover of [
        "Alex Vanguard",
        "Signal Systems",
        "Figma",
        DRAFT_ROLE,
      ])
        expect(user).not.toContain(leftover);
      expect(withoutProhibition(user)).not.toMatch(/tailor/iu);
      expect(withoutProhibition(user)).not.toMatch(INTERNAL_META);
      if (persona.key !== "software") expect(user).not.toMatch(SOFTWARE_JARGON);
    }
  });
});

test("a letter that changes on disk after it was printed is never attached", async () => {
  const persona = PERSONAS[1]!;
  const profile = profileFor(persona);
  const renderer = createLetterRenderer();
  const dependencies = buildApplyLetterDependencies({
    aiClient: {
      chatWithTools: () => Promise.resolve({ content: persona.letter }),
    },
    documentManager: {
      renderLetterArtifact: (input) => renderer.renderLetterArtifact(input),
    },
    job: jobFor(persona),
    profile,
    settings: createSeed().settings,
  })!;
  const letters = createApplicationLetterProvider({
    ...dependencies,
    application: { jobId: "job_nurse", applicationId: "application_nurse" },
  });
  const produced = await letters.provide({
    prompt: "Write a cover letter.",
    groundedIn: [],
    language: null,
    delivery: "file",
    fileType: "pdf",
  });
  if (!produced.ok || !produced.document) throw new Error("Expected a letter");
  const printed = renderer.rendered[0]!;
  expect(sha256(await produced.document.loadBytes())).toBe(printed.sha256);

  await writeFile(printed.storagePath, Buffer.from("%PDF-1.4 something else"));
  await expect(produced.document.loadBytes()).rejects.toThrow(
    "The letter changed after it was written, so it was not attached.",
  );
}, 60_000);
