/**
 * Answers kept to one employer, end to end on local replica forms with
 * synthetic employers: Rosa Software (four roles), Meadow Labs and Linden
 * Systems share one job board origin, each employer under its own path.
 * Every form asks "Have you previously worked at this company?".
 *
 * The scripted model is deliberately naive: it types any earlier answer it
 * is given for another role, whatever the employer. So a fact that reaches
 * the wrong employer shows up as a wrong send. What the model is given is
 * the product under test; judging relevance is the model's.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { expect, test, vi } from "vitest";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import { createApplyPageHands } from "@nestor/browser-agent";
import {
  createBrowserAgentRuntime,
  createPlaywrightApplyPageMechanics,
} from "@nestor/browser-runtime";
import {
  ApplicationAuthorityEnvelopeSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createProfileStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createSeed } from "../test-fixtures";
import { createApplicationService } from "./application-service";

const PROMPT = "Have you previously worked at this company?";
const ROLES = [
  ["rosa-software", "backend", "Rosa Software", "Backend Engineer"],
  ["rosa-software", "platform", "Rosa Software", "Platform Engineer"],
  ["meadow-labs", "backend", "Meadow Labs", "Backend Engineer"],
  ["linden-systems", "backend", "Linden Systems", "Backend Engineer"],
  ["rosa-software", "data", "Rosa Software", "Data Engineer"],
  ["rosa-software", "qa", "Rosa Software", "QA Engineer"],
] as const;
type Path = string;
const pathOf = (index: number) =>
  `/${ROLES[index]![0]}/apply/${ROLES[index]![1]}`;

function envelope(jobId: number, sha256: string, origin: string) {
  const content = {
    version: 1 as const,
    answerPolicy: {
      approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
      unknownRequiredQuestion: "pause_for_user" as const,
      unknownEligibility: "pause_for_user" as const,
      unknownLegalRequirement: "pause_for_user" as const,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user" as const,
    },
    stopConditions: {
      unavailableCredentials: "pause_for_user" as const,
      loginRequired: "pause_for_user" as const,
      mfaRequired: "pause_for_user" as const,
      captcha: "pause_for_user" as const,
      antiBot: "pause_for_user" as const,
      accountCreation: "pause_for_user" as const,
      staleObservation: "pause_for_user" as const,
      ambiguousFinalControl: "pause_for_user" as const,
      originDrift: "pause_for_user" as const,
      outcomeUncertain: "stop_no_retry" as const,
    },
  };
  return ApplicationAuthorityEnvelopeSchema.parse({
    id: `authority_${jobId}_${sha256.slice(0, 8)}`,
    mode: "autonomous_submit",
    status: "active",
    revision: 1,
    scope: { campaignId: null, jobIds: [String(jobId)] },
    maxApplicationsPerRun: 1,
    intermediateMutationsAuthorized: true,
    accountCreationAuthorized: false,
    revokedAt: null,
    allowedResumeSha256: [sha256],
    allowedOrigins: [origin],
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    decisionPolicy: {
      ...content,
      revision: 1,
      digest: createHash("sha256")
        .update(serializeApplicationAuthorityDecisionPolicyForDigest(content))
        .digest("hex"),
    },
  });
}

/** The JSON array that follows `"key":` in a model message, if any. */
function jsonArrayAfter(text: string, key: string): unknown[] {
  const start = text.indexOf(`"${key}":[`);
  if (start < 0) return [];
  let depth = 0;
  let inString = false;
  const open = text.indexOf("[", start);
  for (let at = open; at < text.length; at++) {
    const char = text[at]!;
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "[") depth++;
    else if (char === "]" && --depth === 0)
      return JSON.parse(text.slice(open, at + 1)) as unknown[];
  }
  return [];
}

type Earlier = {
  priorRole?: { company: string; title: string };
  storedFactId?: string;
  answer: string;
  withdrawnAt?: number;
  correctedAt?: number;
};

test("an answer kept to Rosa reaches Rosa's other roles only, follows the person's correction and withdrawal across a restart, and never repeats a send", async () => {
  const posts: { path: string; prior: string }[] = [];
  const replica = createServer((request, response) => {
    const path = (request.url ?? "").split("?")[0]!;
    const index = ROLES.findIndex((_, i) => pathOf(i) === path);
    if (index < 0) {
      response.writeHead(404);
      response.end();
      return;
    }
    const [, , company, title] = ROLES[index]!;
    if (request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        posts.push({
          path,
          prior: new URLSearchParams(body).get("prior") ?? "",
        });
        response.writeHead(200, { "content-type": "text/html" });
        response.end(
          `<!doctype html><h1>Application received</h1><p>Thank you for applying to ${title} at ${company}.</p>`,
        );
      });
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><title>${title} at ${company}</title>
      <h1>Apply for ${title} at ${company}</h1>
      <form method="post"><label>${PROMPT} <input name="prior" required></label>
      <button>Send application</button></form>`);
  });
  const directory = await mkdtemp(join(tmpdir(), "nestor-employer-answers-"));
  const file = join(directory, "jobs.sqlite");
  const seed = createSeed();
  seed.settings.applicationAutomationMode = "autonomous_submit";
  // Four Rosa roles in one week: the person's pacing setting allows them.
  seed.settings.aiBehavior = {
    ...seed.settings.aiBehavior,
    applying: {
      ...seed.settings.aiBehavior?.applying,
      maxApplicationsPerEmployerPerWeek: null,
    },
  } as typeof seed.settings.aiBehavior;
  let jobs = openJobStore(file);
  let applications = createApplicationStore(jobs);
  let browser: Browser | undefined;
  let service: ReturnType<typeof createApplicationService> | undefined;
  /** What each run was given, by form path and attempt. */
  const given: { path: Path; earlier: Earlier[]; own: string | null }[] = [];
  try {
    await new Promise<void>((resolve) =>
      replica.listen(0, "127.0.0.1", resolve),
    );
    const address = replica.address();
    if (!address || typeof address === "string")
      throw new Error("Replica needs a port");
    const base = `http://127.0.0.1:${address.port}`;
    const resume = "%PDF-1.4 Synthetic resume for this replica.";
    const resumePath = join(directory, "synthetic-resume.pdf");
    await writeFile(resumePath, resume);
    const sha256 = createHash("sha256").update(resume).digest("hex");
    seed.profile.baseResume.fileName = "synthetic-resume.pdf";
    seed.profile.baseResume.storagePath = resumePath;
    seed.profile.baseResume.sha256 = sha256;
    createProfileStore(jobs).replace(seed.profile);
    const ids = jobs.saveFoundJobs({
      searchId: null,
      jobs: ROLES.map(([, slug, company, title], index) => ({
        title,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `${base}${pathOf(index)}`,
        applyUrl: `${base}${pathOf(index)}`,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: `${company}-${slug}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic posting",
      })),
    }).added;
    approveOriginalResumesForTests(jobs, ids);
    const chromiumBrowser = await chromium.launch({ headless: true });
    browser = chromiumBrowser;
    const context = await chromiumBrowser.newContext();

    const startService = async () => {
      const guards = createSendGuards(jobs);
      const current = createApplicationService({
        jobs,
        applications,
        concurrency: 1,
        browser: createBrowserAgentRuntime({
          userDataDir: directory,
          browserHost: {
            connect: () => Promise.resolve(chromiumBrowser),
            getOpenBrowser: () => Promise.resolve(chromiumBrowser),
            close: () => Promise.resolve(),
            assertAutomationSafe: () => undefined,
          },
        }),
        aiClient: {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools: async (messages, _tools, options) => {
            if (options?.conversationKey?.startsWith("facts-recheck:"))
              return { content: JSON.stringify({ reopen: [] }) };
            const text = messages
              .map((message) =>
                typeof message.content === "string"
                  ? message.content
                  : JSON.stringify(message.content),
              )
              .join("\n");
            const index = ROLES.findIndex(
              (_, i) =>
                text.includes(`The form is open at ${base}${pathOf(i)}.`) ||
                text.includes(`Page: ${base}${pathOf(i)}\n`),
            );
            if (index < 0) throw new Error("No replica form in the facts");
            const path = pathOf(index);
            const page = context
              .pages()
              .find((candidate) => candidate.url() === `${base}${path}`);
            const call = (name: string, args: object) => ({
              toolCalls: [
                {
                  id: `${name}_${path}_${given.length}_${Date.now()}`,
                  type: "function" as const,
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            });
            const sent = /sendCallId=([^\s,."\\]+)/u.exec(text)?.[1];
            if (
              text.includes("This submission is confirmed in the send ledger")
            )
              return call("finish", { reason: "Sent and confirmed." });
            if (sent && !page)
              return call("record_send_outcome", {
                sendCallId: sent,
                outcome: "confirmed",
                evidence: "Application received",
              });
            if (!page) throw new Error(`No open page for ${path}`);
            const observation = await createApplyPageHands(
              createPlaywrightApplyPageMechanics(page),
            ).observe();
            const input = observation.controls.find((control) =>
              control.label.includes(PROMPT),
            );
            if (!input) {
              // The receipt page after the send.
              return sent
                ? call("record_send_outcome", {
                    sendCallId: sent,
                    outcome: "confirmed",
                    evidence: "Application received",
                  })
                : call("finish", { reason: "Nothing to fill." });
            }
            const typed = await page.locator("[name=prior]").inputValue();
            if (typed) {
              const send = observation.actions.find((action) =>
                action.label.includes("Send application"),
              )!;
              return call("submit_application", { ref: send.ref });
            }
            const earlier = jsonArrayAfter(
              text,
              "earlierQuestionAnswers",
            ) as Earlier[];
            // This application's own answer, as Apply's saved answers.
            const own =
              (
                jsonArrayAfter(text, "savedAnswers") as {
                  question?: string;
                  answer?: string;
                }[]
              ).find((entry) => entry.question === PROMPT)?.answer ?? null;
            given.push({ path, earlier, own });
            const prior = earlier.find(
              (entry) => entry.priorRole && entry.withdrawnAt === undefined,
            );
            const reuse = own ?? prior?.answer;
            // Like the real model, it names the answer it used.
            if (reuse)
              return call("type", {
                ref: input.ref,
                text: reuse,
                ...(own === null && prior?.storedFactId
                  ? { storedFactId: prior.storedFactId }
                  : {}),
              });
            return call("finish", {
              reason: "Only the person knows this.",
              needsPerson: true,
              forPerson: [
                { ref: input.ref, question: PROMPT, answerScope: "employer" },
              ],
            });
          },
        },
        documentManager: {
          listResumeTemplates: () => [],
          renderResumePreview: () =>
            Promise.reject(Error("Original resume needs no preview")),
          renderResumeArtifact: () =>
            Promise.reject(Error("Original resume needs no rendering")),
        },
        authorityRepository: guards,
        readInputs: () =>
          Promise.resolve({
            profile: createProfileStore(jobs).read(),
            settings: seed.settings,
            searchPreferences: seed.searchPreferences,
          }),
        isPaused: () => Promise.resolve(false),
        isHoldingCurrent: () => Promise.resolve(false),
        authorizeSending: async ({ application, artifact }) => {
          const value = envelope(application.jobId, artifact.sha256!, base);
          await guards.commitApplicationAuthorityEnvelope({
            envelope: value,
            expectedRevision: null,
          });
          return value;
        },
        onError: (error) => {
          throw error;
        },
      });
      await current.start();
      return current;
    };
    const app = (index: number) => applications.forJobs([ids[index]!])[0]!;
    const settle = (index: number, state: "submitted" | "needs_you") =>
      vi.waitFor(
        () => {
          const row = app(index);
          expect(row.state, `${pathOf(index)}: ${row.error}`).toBe(state);
        },
        { timeout: 45_000 },
      );
    const answer = (index: number, value: string) => {
      const [question] = applications.needsYou.openFactQuestions(app(index).id);
      expect(question!.task.answerScope).toBe("employer");
      applications.needsYou.answerGroup({
        taskIds: [question!.task.id],
        applicationIds: [app(index).id],
        answerScope: "employer",
        answer: value,
      });
    };

    // 1. Rosa Backend: asked once, answered Yes for Rosa, sent.
    service = await startService();
    applications.applyJobs(
      { selection: { ids: [ids[0]!] } },
      "autonomous_submit",
    );
    await settle(0, "needs_you");
    answer(0, "Yes");
    await settle(0, "submitted");
    expect(posts).toEqual([{ path: pathOf(0), prior: "Yes" }]);
    const memory = () => applications.needsYou;
    // Both lists of what Apply remembers now show it.
    expect(memory().employerAnswers({}).rows).toMatchObject([
      {
        employer: "Rosa Software",
        prompt: PROMPT,
        answer: "Yes",
        use: "employer",
        roles: [
          { title: "Backend Engineer", sentAt: expect.any(String) as unknown },
        ],
      },
    ]);
    const rosaSent = jobs
      .sql(
        "SELECT state, submitted_at, submission_outcome_json FROM applications WHERE id=?",
      )
      .get(app(0).id);

    // 2. Restart, then Rosa Platform, Meadow and Linden.
    service.stop();
    jobs.close();
    jobs = openJobStore(file);
    applications = createApplicationStore(jobs);
    service = await startService();
    applications.applyJobs(
      { selection: { ids: [ids[1]!, ids[2]!, ids[3]!] } },
      "autonomous_submit",
    );
    await settle(1, "submitted");
    await settle(2, "needs_you");
    await settle(3, "needs_you");
    answer(2, "No");
    await settle(2, "submitted");
    answer(3, "No");
    await settle(3, "submitted");

    // 3. The person corrects Rosa's answer; Rosa Data is told the correction.
    const rosaTask = memory().employerAnswers({ text: "rosa" }).rows[0]!.taskId;
    memory().changeEmployerAnswer({ taskId: rosaTask, answer: "No" });
    applications.applyJobs(
      { selection: { ids: [ids[4]!] } },
      "autonomous_submit",
    );
    await settle(4, "submitted");

    // 4. The person withdraws it; Rosa QA is asked again.
    memory().changeEmployerAnswer({ taskId: rosaTask, use: "withdrawn" });
    applications.applyJobs(
      { selection: { ids: [ids[5]!] } },
      "autonomous_submit",
    );
    await settle(5, "needs_you");

    const earlierFor = (index: number) =>
      given
        .filter((entry) => entry.path === pathOf(index) && entry.own === null)
        .map((entry) => entry.earlier.filter((item) => item.priorRole));
    expect(earlierFor(1)).toEqual([
      [
        expect.objectContaining({
          priorRole: { company: "Rosa Software", title: "Backend Engineer" },
          answer: "Yes",
        }),
      ],
    ]);
    // Meadow and Linden were never given a Rosa answer, nor each other's.
    for (const index of [2, 3]) expect(earlierFor(index)).toEqual([[]]);
    // Rosa Platform was filled from that answer, so only the person's one
    // answer exists, now corrected.
    expect(earlierFor(4)).toEqual([
      [
        expect.objectContaining({
          priorRole: { company: "Rosa Software", title: "Backend Engineer" },
          answer: "No",
          correctedAt: expect.any(Number) as unknown,
        }),
      ],
    ]);
    expect(earlierFor(5)).toEqual([[]]);

    // One send per form, each with the answer it was meant to have.
    expect(posts).toEqual([
      { path: pathOf(0), prior: "Yes" },
      { path: pathOf(1), prior: "Yes" },
      { path: pathOf(2), prior: "No" },
      { path: pathOf(3), prior: "No" },
      { path: pathOf(4), prior: "No" },
    ]);
    // The first Rosa send and its question keep what was sent.
    expect(
      jobs
        .sql(
          "SELECT state, submitted_at, submission_outcome_json FROM applications WHERE id=?",
        )
        .get(app(0).id),
    ).toEqual(rosaSent);
    // The original role is told the answer it sent was later withdrawn.
    expect(memory().answeredFields(app(0).id)).toMatchObject([
      { answer: "No", withdrawnAt: expect.any(Number) as unknown },
    ]);
    expect(
      jobs.sql("SELECT answer FROM needs_you WHERE id=?").get(rosaTask),
    ).toEqual({ answer: "Yes" });
    expect(memory().employerAnswers({ text: "rosa" }).rows[0]).toMatchObject({
      answer: "No",
      originalAnswer: "Yes",
      use: "withdrawn",
      // Each later Rosa role whose form record names this answer, with what
      // it actually sent: Yes before the correction, No after it.
      laterRoles: [
        {
          title: "Platform Engineer",
          answer: "Yes",
          sentAt: expect.any(String) as unknown,
        },
        {
          title: "Data Engineer",
          answer: "No",
          sentAt: expect.any(String) as unknown,
        },
      ],
      changes: [
        { answer: "No", use: "employer" },
        { answer: "No", use: "withdrawn" },
      ],
    });
    // Meadow and Linden list no Rosa role.
    for (const employer of ["Meadow Labs", "Linden Systems"])
      expect(
        memory().employerAnswers({ employer }).rows[0]!.laterRoles,
      ).toEqual([]);

    // A second restart repeats no send and keeps every edit.
    service.stop();
    jobs.close();
    jobs = openJobStore(file);
    applications = createApplicationStore(jobs);
    service = await startService();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(posts).toHaveLength(5);
    expect(app(5).state).toBe("needs_you");
    expect(
      applications.needsYou
        .employerAnswers({})
        .rows.map((row) => [row.employer, row.answer, row.use]),
    ).toEqual(
      expect.arrayContaining([
        ["Rosa Software", "No", "withdrawn"],
        ["Meadow Labs", "No", "employer"],
        ["Linden Systems", "No", "employer"],
      ]),
    );
  } finally {
    service?.stop();
    await browser?.close();
    await new Promise<void>((resolve) => replica.close(() => resolve()));
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 240_000);
