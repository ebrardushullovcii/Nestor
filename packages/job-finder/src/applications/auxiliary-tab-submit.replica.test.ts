import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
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

function createAutonomousEnvelope(
  jobId: number,
  sha256: string,
  allowedOrigins: string[],
) {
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
    allowedOrigins,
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

function boardHtml(title: string, atsUrl: string): string {
  // Prototype.js 1.7.3 clobbers both Array.from ($A) and Array.prototype.entries
  // (returning elements directly instead of [index, element] tuples).
  return `<!doctype html>
<html>
<head><title>${title} - Remote Board</title></head>
<body>
  <script>
    Array.from = function (iterable) {
      if (!iterable) return [];
      if ('toArray' in Object(iterable)) return iterable.toArray();
      var length = iterable.length || 0, results = new Array(length);
      while (length--) results[length] = iterable[length];
      return results;
    };
    Array.prototype.entries = function () {
      return this.slice();
    };
  </script>
  <main>
    <h1>${title}</h1>
    <form id="board-search">
      <label for="board-q"><span>Search listings</span><span class="badge">Remote</span></label>
      <input id="board-q" name="q" type="text" value="" />
    </form>
    <p>Apply directly on the employer's application form:</p>
    <a href="${atsUrl}" target="_blank" rel="noopener">Apply for position</a>
  </main>
</body>
</html>`;
}

function atsHtml(roleSlug: string, title: string): string {
  return `<!doctype html>
<html>
<head><title>Apply - ${title}</title></head>
<body>
  <main>
    <h1>Apply for ${title}</h1>
    <form id="ats-form">
      <label for="full-name">Full Name</label>
      <input id="full-name" name="fullName" type="text" required />
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required />
      <label for="why-role">Why this role?</label>
      <textarea id="why-role" name="whyRole" required></textarea>
      <label for="resume-upload">Resume / CV</label>
      <input id="resume-upload" name="resume" type="file" accept=".pdf" />
      <button type="button" id="submit-btn">Submit Application</button>
    </form>
    <p id="confirmation" role="status"></p>
  </main>
  <script>
    document.getElementById("submit-btn").addEventListener("click", async () => {
      const form = document.getElementById("ats-form");
      const fileInput = document.getElementById("resume-upload");
      const fileName = fileInput.files && fileInput.files[0] ? fileInput.files[0].name : "";
      await fetch("/submit/${roleSlug}", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fullName: document.getElementById("full-name").value,
          email: document.getElementById("email").value,
          whyRole: document.getElementById("why-role").value,
          fileName
        })
      });
      form.remove();
      document.getElementById("confirmation").textContent =
        "Thank you! Your application has been received.";
    });
  </script>
</body>
</html>`;
}

async function startServer(
  handler: RequestListener,
): Promise<{ server: ReturnType<typeof createServer>; origin: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Replica server failed to bind a TCP port.");
  }
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

async function runAuxiliaryTabReplicaScenario(options: {
  manualStopFirstAfterConfirm: boolean;
}) {
  const submissions: { role: string; body: Record<string, unknown> }[] = [];
  let atsOrigin = "";

  const ats = await startServer((request, response) => {
    const reqUrl = request.url ?? "/";
    if (request.method === "POST" && reqUrl.startsWith("/submit/")) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        submissions.push({
          role: reqUrl.replace("/submit/", ""),
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    if (reqUrl === "/apply/role-1") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(atsHtml("role-1", "Senior Platform Engineer"));
      return;
    }
    if (reqUrl === "/apply/role-2") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(atsHtml("role-2", "Staff Systems Engineer"));
      return;
    }
    response.writeHead(404);
    response.end("Not found");
  });
  atsOrigin = ats.origin;

  const board = await startServer((request, response) => {
    const reqUrl = request.url ?? "/";
    if (reqUrl === "/jobs/role-1") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(
        boardHtml("Senior Platform Engineer", `${atsOrigin}/apply/role-1`),
      );
      return;
    }
    if (reqUrl === "/jobs/role-2") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(
        boardHtml("Staff Systems Engineer", `${atsOrigin}/apply/role-2`),
      );
      return;
    }
    response.writeHead(404);
    response.end("Not found");
  });

  const directory = await mkdtemp(join(tmpdir(), "nestor-aux-submit-replica-"));
  const jobs = openJobStore(":memory:");
  const profile = createProfileStore(jobs);
  const applications = createApplicationStore(jobs);
  const guards = createSendGuards(jobs);
  const seed = createSeed();
  seed.settings.applicationAutomationMode = "autonomous_submit";
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let service: ReturnType<typeof createApplicationService> | undefined;

  try {
    const fileName = "alex-synthetic-resume.pdf";
    const filePath = join(directory, fileName);
    const resumeBytes = Buffer.from(
      "%PDF-1.4 Synthetic resume for auxiliary-tab replica test.",
    );
    const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
    await writeFile(filePath, resumeBytes);
    seed.profile.baseResume.fileName = fileName;
    seed.profile.baseResume.storagePath = filePath;
    seed.profile.baseResume.sha256 = resumeSha256;
    profile.replace(seed.profile);

    const saved = jobs.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Senior Platform Engineer",
          company: "Synthetic Alpha",
          location: "Remote",
          workModes: ["remote"],
          url: `${board.origin}/jobs/role-1`,
          applyUrl: `${board.origin}/jobs/role-1`,
          sourceId: "replica-board",
          sourceLabel: "Replica Board",
          sourceJobId: "role-1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Apply via the external employer form.",
        },
        {
          title: "Staff Systems Engineer",
          company: "Synthetic Beta",
          location: "Remote",
          workModes: ["remote"],
          url: `${board.origin}/jobs/role-2`,
          applyUrl: `${board.origin}/jobs/role-2`,
          sourceId: "replica-board",
          sourceLabel: "Replica Board",
          sourceJobId: "role-2",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Apply via the external employer form.",
        },
      ],
    });
    const [job1Id, job2Id] = saved.added as [number, number];
    approveOriginalResumesForTests(jobs, [job1Id, job2Id]);

    const chromiumBrowser = await chromium.launch({ headless: true });
    browser = chromiumBrowser;
    const context = await chromiumBrowser.newContext();
    const runtime = createBrowserAgentRuntime({
      userDataDir: directory,
      browserHost: {
        connect: () => Promise.resolve(chromiumBrowser),
        getOpenBrowser: () => Promise.resolve(chromiumBrowser),
        close: () => chromiumBrowser.close(),
        assertAutomationSafe: () => undefined,
      },
    });
    const onError = vi.fn();

    const turnsByRole = new Map<string, number>();
    let firstRolePostConfirmHit!: () => void;
    const firstRoleReachedPostConfirm = new Promise<void>((resolve) => {
      firstRolePostConfirmHit = resolve;
    });
    let releaseStoppedFirstTurn!: () => void;
    const waitStoppedFirstTurn = new Promise<void>((resolve) => {
      releaseStoppedFirstTurn = resolve;
    });

    const activePageForRole = (role: "role-1" | "role-2"): Page => {
      const pages = context.pages();
      const atsPage = pages.find(
        (candidate) =>
          !candidate.isClosed() && candidate.url().includes(`/apply/${role}`),
      );
      if (atsPage) return atsPage;
      const boardPage = pages.find(
        (candidate) =>
          !candidate.isClosed() && candidate.url().includes(`/jobs/${role}`),
      );
      if (!boardPage) {
        throw new Error(`No open page found for ${role}.`);
      }
      return boardPage;
    };

    service = createApplicationService({
      jobs,
      applications,
      browser: runtime,
      concurrency: 2,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: async (messages, _tools, options) => {
          const allText = JSON.stringify(messages);
          const openUrls = context
            .pages()
            .filter((candidate) => !candidate.isClosed())
            .map((candidate) => candidate.url());
          const role: "role-1" | "role-2" = openUrls.some((url) =>
            url.includes("role-2"),
          )
            ? "role-2"
            : "role-1";
          const turn = (turnsByRole.get(role) ?? 0) + 1;
          turnsByRole.set(role, turn);

          const call = (
            name: string,
            args: object,
            id = `${role}_turn_${turn}`,
          ) => ({
            toolCalls: [
              {
                id,
                type: "function" as const,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });

          if (turn === 1) {
            return call("open_tab", { url: `${atsOrigin}/apply/${role}` });
          }

          const currentPage = activePageForRole(role);
          const observation = await createApplyPageHands(
            createPlaywrightApplyPageMechanics(currentPage),
          ).observe();
          const controlRef = (label: string) =>
            observation.controls.find((entry) => entry.label.includes(label))!
              .ref;
          const actionRef = (label: string) =>
            observation.actions.find((entry) => entry.label.includes(label))!
              .ref;

          switch (turn) {
            case 2:
              return call("type", {
                ref: controlRef("Full Name"),
                text: "Alex Synthetic",
              });
            case 3:
              return call("type", {
                ref: controlRef("Email"),
                text: "alex@synthetic.example",
              });
            case 4:
              return call("type", {
                ref: controlRef("Why this role?"),
                text: `Excited to contribute to ${role}.`,
              });
            case 5: {
              const jobIdForRole = role === "role-1" ? job1Id : job2Id;
              return call("upload", {
                ref: controlRef("Resume / CV"),
                documentId: `document_resume_resume_${jobIdForRole}_${resumeSha256}`,
              });
            }
            case 6:
              return call(
                "submit_application",
                { ref: actionRef("Submit Application") },
                `send_${role}`,
              );
            case 7: {
              const sendIdMatch = /sendCallId=([^\s,."\\]+)/u.exec(allText);
              const sendCallId = sendIdMatch?.[1] ?? `send_${role}`;
              return call("record_send_outcome", {
                sendCallId,
                outcome: "confirmed",
                evidence: "Thank you! Your application has been received.",
              });
            }
            case 8:
              expect(allText).toContain(
                "This submission is confirmed in the send ledger. Call finish now to complete the application and release the browser tab.",
              );
              if (options?.signal?.aborted) {
                throw Object.assign(new Error("Aborted"), {
                  name: "AbortError",
                });
              }
              if (
                role === "role-1" &&
                options?.signal &&
                options.signal.aborted === false &&
                manualStopFirstAfterConfirm
              ) {
                firstRolePostConfirmHit();
                await Promise.race([
                  waitStoppedFirstTurn,
                  new Promise<never>((_resolve, reject) => {
                    options.signal!.addEventListener(
                      "abort",
                      () =>
                        reject(
                          Object.assign(new Error("Aborted"), {
                            name: "AbortError",
                          }),
                        ),
                      { once: true },
                    );
                  }),
                ]);
              }
              return call("finish", {
                reason: "Application submitted and confirmed on employer form.",
              });
            default:
              throw new Error(
                `Unexpected post-submit loop turn ${turn} for ${role}`,
              );
          }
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
          profile: profile.read(),
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: async ({ application, artifact }) => {
        const envelope = createAutonomousEnvelope(
          application.jobId,
          artifact.sha256!,
          [board.origin, atsOrigin],
        );
        await guards.commitApplicationAuthorityEnvelope({
          envelope,
          expectedRevision: null,
        });
        return envelope;
      },
      onError,
    });

    const manualStopFirstAfterConfirm = options.manualStopFirstAfterConfirm;

    await service.start();
    applications.applyJobs(
      { selection: { ids: [job1Id, job2Id] } },
      "autonomous_submit",
    );
    const [app1, app2] = applications.forJobs([job1Id, job2Id]);
    if (!app1 || !app2) throw new Error("Expected two queued applications.");

    if (manualStopFirstAfterConfirm) {
      await firstRoleReachedPostConfirm;
      await expect(service.stopApplication(app1.id)).resolves.toBe(true);
      releaseStoppedFirstTurn();
    }

    await vi.waitFor(
      () => {
        const current1 = applications.getApplication(app1.id);
        const current2 = applications.getApplication(app2.id);
        if (current1?.state === "failed") {
          throw new Error(`app1 failed: ${current1.error ?? "unknown"}`);
        }
        if (current2?.state === "failed") {
          throw new Error(`app2 failed: ${current2.error ?? "unknown"}`);
        }
        expect(current1?.state).toBe("submitted");
        expect(current2?.state).toBe("submitted");
      },
      { timeout: 30_000 },
    );

    // Zero post-submit infinite loop turns: each role took at most 8 turns.
    expect(turnsByRole.get("role-1")).toBe(8);
    expect(turnsByRole.get("role-2")).toBe(8);
    expect(submissions).toHaveLength(2);
    expect(onError).not.toHaveBeenCalled();

    for (const [appId, jobId, roleSlug] of [
      [app1.id, job1Id, "role-1"],
      [app2.id, job2Id, "role-2"],
    ] as const) {
      const expectedUrl = `${atsOrigin}/apply/${roleSlug}`;
      expect(jobs.getJob(jobId)?.stage).toBe("applied");
      const work = applications.getWork(appId);
      expect(work?.execution).toBeTruthy();
      expect(work?.execution.state).toBe("submitted");
      expect(work?.execution.outcome).toBe("submitted");
      expect(work?.reviewCard?.pageUrl).toBe(expectedUrl);
      expect(
        work?.reviewCard?.answers.map(({ question, answer }) => [
          question,
          answer,
        ]),
      ).toEqual([
        ["Full Name", "Alex Synthetic"],
        ["Email", "alex@synthetic.example"],
        ["Why this role?", `Excited to contribute to ${roleSlug}.`],
      ]);
      expect(work?.reviewCard?.attachments).toEqual([
        expect.objectContaining({
          field: "Resume / CV",
          fileName,
          savedSha256: resumeSha256,
        }),
      ]);
      expect(applications.getSubmissionReceipt(appId)?.outcome).toBe(
        "submitted",
      );
    }
  } finally {
    service?.stop();
    await browser?.close();
    await new Promise<void>((resolve) => board.server.close(() => resolve()));
    await new Promise<void>((resolve) => ats.server.close(() => resolve()));
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("auxiliary-tab submission from a Prototype.js job board finishes on turn 1 of finish, persists employer review_json, and immediately unblocks the origin queue", async () => {
  await runAuxiliaryTabReplicaScenario({
    manualStopFirstAfterConfirm: false,
  });
}, 45_000);

test("manual Stop after auxiliary-tab confirmation preserves submitted state, full employer review_json and verified PDF, and unblocks the origin queue", async () => {
  await runAuxiliaryTabReplicaScenario({
    manualStopFirstAfterConfirm: true,
  });
}, 45_000);

test.each(["submit_application", "oob_click"] as const)(
  "main-tab post-submit cleared form preserves review_json.attachments with verified SHA-256 in Chromium (%s)",
  async (submitMode) => {
    const directory = await mkdtemp(
      join(tmpdir(), "nestor-main-clear-replica-"),
    );
    const dbPath = join(directory, "job-finder.sqlite");
    const resumeBytes = Buffer.from("%PDF-1.4\nmain-clear-synthetic-resume\n");
    const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
    const fileName = "alex-main-clear.pdf";
    const resumePath = join(directory, fileName);
    await writeFile(resumePath, resumeBytes);

    const server = await startServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/careers/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
<head><title>Careers - ClearForm Co</title></head>
<body>
  <main>
    <h1>Apply for Fullstack Engineer</h1>
    <form id="apply-form">
      <label for="first-name">First name</label>
      <input id="first-name" name="firstName" type="text" required />
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required />
      <label for="cv">CV</label>
      <input id="cv" name="cv" type="file" accept=".pdf" />
      <button type="button" id="submit-btn">Send application</button>
    </form>
    <p id="status" role="status"></p>
  </main>
  <script>
    document.getElementById("submit-btn").addEventListener("click", async () => {
      const form = document.getElementById("apply-form");
      const data = new FormData(form);
      await fetch("/api/apply", { method: "POST", body: data });
      // Clear inputs in-place (keeping <input type="file"> empty in DOM!).
      form.reset();
      document.getElementById("status").textContent = "Application received. Thank you!";
    });
  </script>
</body>
</html>`);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/apply") {
        req.resume();
        req.on("end", () => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404).end();
    });

    const jobs = openJobStore(dbPath);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
    let service: ReturnType<typeof createApplicationService> | null = null;

    try {
      const seed = createSeed();
      seed.settings.applicationAutomationMode = "autonomous_submit";
      seed.profile.baseResume.fileName = fileName;
      seed.profile.baseResume.storagePath = resumePath;
      seed.profile.baseResume.sha256 = resumeSha256;
      const profile = createProfileStore(jobs);
      profile.replace(seed.profile);
      const jobUrl = `${server.origin}/careers/`;
      const saved = jobs.saveFoundJobs({
        searchId: null,
        jobs: [
          {
            title: "Fullstack Engineer",
            company: "ClearForm Co",
            location: "Remote",
            workModes: ["remote"],
            url: jobUrl,
            applyUrl: jobUrl,
            sourceId: "replica-clear-form",
            sourceLabel: "ClearForm",
            sourceJobId: "clear-1",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Fullstack role on employer careers page.",
          },
        ],
      });
      const [jobId] = saved.added as [number];
      if (jobId === undefined) throw new Error("Expected saved job id.");
      jobs.setStage([jobId], "shortlisted");
      approveOriginalResumesForTests(jobs, [jobId]);

      const applications = createApplicationStore(jobs);
      const guards = createSendGuards(jobs);
      const chromiumBrowser = await chromium.launch({ headless: true });
      browser = chromiumBrowser;
      const context = await chromiumBrowser.newContext();
      const runtime = createBrowserAgentRuntime({
        userDataDir: directory,
        browserHost: {
          connect: () => Promise.resolve(chromiumBrowser),
          getOpenBrowser: () => Promise.resolve(chromiumBrowser),
          close: () => chromiumBrowser.close(),
          assertAutomationSafe: () => undefined,
        },
      });
      const onError = vi.fn();
      let turn = 0;

      service = createApplicationService({
        jobs,
        applications,
        browser: runtime,
        concurrency: 1,
        aiClient: {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools: async (messages) => {
            turn += 1;
            const allText = JSON.stringify(messages);
            const currentPage = context
              .pages()
              .find((candidate) => !candidate.isClosed())!;
            const observation = await createApplyPageHands(
              createPlaywrightApplyPageMechanics(currentPage),
            ).observe();
            const controlRef = (label: string) =>
              observation.controls.find((entry) => entry.label.includes(label))!
                .ref;
            const actionRef = (label: string) =>
              observation.actions.find((entry) => entry.label.includes(label))!
                .ref;
            const call = (
              name: string,
              args: object,
              id = `main_turn_${turn}`,
            ) => ({
              toolCalls: [
                {
                  id,
                  type: "function" as const,
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            });

            switch (turn) {
              case 1:
                return call("type", {
                  ref: controlRef("First name"),
                  text: "Alex",
                });
              case 2:
                return call("type", {
                  ref: controlRef("Email"),
                  text: "alex@synthetic.example",
                });
              case 3:
                return call("upload", {
                  ref: controlRef("CV"),
                  documentId: `document_resume_resume_${jobId}_${resumeSha256}`,
                });
              case 4:
                return submitMode === "submit_application"
                  ? call(
                      "submit_application",
                      { ref: actionRef("Send application") },
                      "send_main_clear",
                    )
                  : call("click", { ref: actionRef("Send application") });
              case 5: {
                const sendIdMatch = /sendCallId=([^\s,."\\]+)/u.exec(allText);
                return call("record_send_outcome", {
                  sendCallId: sendIdMatch?.[1] ?? "send_main_clear",
                  outcome: "confirmed",
                  evidence: "Application received. Thank you!",
                });
              }
              default:
                return call("finish", {
                  reason: "Application submitted and confirmed.",
                });
            }
          },
        },
        documentManager: {
          listResumeTemplates: () => [],
          renderResumePreview: () => Promise.reject(Error("unused")),
          renderResumeArtifact: () => Promise.reject(Error("unused")),
        },
        authorityRepository: guards,
        readInputs: () =>
          Promise.resolve({
            profile: profile.read(),
            settings: seed.settings,
            searchPreferences: seed.searchPreferences,
          }),
        isPaused: () => Promise.resolve(false),
        isHoldingCurrent: () => Promise.resolve(false),
        authorizeSending: async ({ application, artifact }) => {
          const envelope = createAutonomousEnvelope(
            application.jobId,
            artifact.sha256!,
            [server.origin],
          );
          await guards.commitApplicationAuthorityEnvelope({
            envelope,
            expectedRevision: null,
          });
          return envelope;
        },
        onError,
      });

      await service.start();
      applications.applyJobs(
        { selection: { ids: [jobId] } },
        "autonomous_submit",
      );
      const [app] = applications.forJobs([jobId]);
      if (!app) throw new Error("Expected queued application.");

      await vi.waitFor(
        () => {
          const current = applications.getApplication(app.id);
          if (current?.state === "failed") {
            throw new Error(`app failed: ${current.error ?? "unknown"}`);
          }
          expect(current?.state).toBe("submitted");
        },
        { timeout: 30_000 },
      );

      expect(onError).not.toHaveBeenCalled();
      const work = applications.getWork(app.id);
      expect(work?.reviewCard?.pageUrl).toBe(jobUrl);
      expect(work?.reviewCard?.attachments).toEqual([
        expect.objectContaining({
          field: "CV",
          fileName,
          savedSha256: resumeSha256,
        }),
      ]);
      expect(
        work?.reviewCard?.answers.map(({ question, answer }) => [
          question,
          answer,
        ]),
      ).toEqual([
        ["First name", "Alex"],
        ["Email", "alex@synthetic.example"],
      ]);
    } finally {
      service?.stop();
      await browser?.close();
      await new Promise<void>((resolve) =>
        server.server.close(() => resolve()),
      );
      jobs.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  45_000,
);

test("unlinked auxiliary employer ATS opened after a paywalled origin persists ATS pageUrl, answers, and native CV (not paywall state) in Chromium", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "nestor-paywall-aux-replica-"),
  );
  const dbPath = join(directory, "job-finder.sqlite");
  const resumeBytes = Buffer.from("%PDF-1.4\npaywall-aux-synthetic-resume\n");
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "alex-ats-resume.pdf";
  const resumePath = join(directory, fileName);
  await writeFile(resumePath, resumeBytes);

  const paywallServer = await startServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/onboarding/step_3") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>Subscribe to Board Pro</title></head>
<body>
  <main>
    <h1>Subscribe to apply</h1>
    <form>
      <fieldset>
        <legend>Plan</legend>
        <label><input type="radio" name="plan" value="Pro - $29.95/month" checked /> Pro - $29.95/month</label>
      </fieldset>
      <fieldset>
        <legend>Payment method</legend>
        <label><input type="radio" name="pay" value="Apple Pay" checked /> Apple Pay</label>
      </fieldset>
    </form>
  </main>
</body>
</html>`);
      return;
    }
    res.writeHead(404).end();
  });

  const atsServer = await startServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/acme/jobs/4092") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>Growth Engineer - Acme</title></head>
<body>
  <main>
    <h1>Growth Engineer</h1>
    <form id="ats-form">
      <label for="first-name">First Name</label>
      <input id="first-name" name="firstName" type="text" required />
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required />
      <label for="attach-cv">Attach</label>
      <input id="attach-cv" name="resume" type="file" accept=".pdf" />
      <button type="button" id="submit-btn">Submit Application</button>
    </form>
  </main>
  <script>
    document.getElementById("submit-btn").addEventListener("click", async () => {
      await fetch("/submit/4092", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ok: true }),
      });
      window.location.href = "/acme/jobs/4092/confirmation";
    });
  </script>
</body>
</html>`);
      return;
    }
    if (req.method === "POST" && url.pathname === "/submit/4092") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    if (
      req.method === "GET" &&
      url.pathname === "/acme/jobs/4092/confirmation"
    ) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><html><body><main><h1>Thank you for applying.</h1></main></body></html>",
      );
      return;
    }
    res.writeHead(404).end();
  });

  const jobs = openJobStore(dbPath);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let service: ReturnType<typeof createApplicationService> | null = null;

  try {
    const seed = createSeed();
    seed.settings.applicationAutomationMode = "autonomous_submit";
    seed.profile.baseResume.fileName = fileName;
    seed.profile.baseResume.storagePath = resumePath;
    seed.profile.baseResume.sha256 = resumeSha256;
    const profile = createProfileStore(jobs);
    profile.replace(seed.profile);
    const paywallUrl = `${paywallServer.origin}/onboarding/step_3?context=paywall`;
    const employerAtsUrl = `${atsServer.origin}/acme/jobs/4092`;
    const saved = jobs.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Growth Engineer",
          company: "Acme Labs",
          location: "Remote",
          workModes: ["remote"],
          url: paywallUrl,
          applyUrl: paywallUrl,
          sourceId: "replica-paywall",
          sourceLabel: "Paywall Board",
          sourceJobId: "paywall-1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Growth Engineer role (no employer ATS link in copy).",
        },
      ],
    });
    const [jobId] = saved.added as [number];
    if (jobId === undefined) throw new Error("Expected saved job id.");
    jobs.setStage([jobId], "shortlisted");
    approveOriginalResumesForTests(jobs, [jobId]);

    const applications = createApplicationStore(jobs);
    const guards = createSendGuards(jobs);
    const chromiumBrowser = await chromium.launch({ headless: true });
    browser = chromiumBrowser;
    const context = await chromiumBrowser.newContext();
    const runtime = createBrowserAgentRuntime({
      userDataDir: directory,
      browserHost: {
        connect: () => Promise.resolve(chromiumBrowser),
        getOpenBrowser: () => Promise.resolve(chromiumBrowser),
        close: () => chromiumBrowser.close(),
        assertAutomationSafe: () => undefined,
      },
    });
    const onError = vi.fn();
    let turn = 0;

    service = createApplicationService({
      jobs,
      applications,
      browser: runtime,
      concurrency: 1,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: async (messages) => {
          turn += 1;
          const allText = JSON.stringify(messages);
          const call = (
            name: string,
            args: object,
            id = `pw_turn_${turn}`,
          ) => ({
            toolCalls: [
              {
                id,
                type: "function" as const,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
          if (turn === 1) {
            return call("open_tab", { url: employerAtsUrl });
          }
          const atsPage = context
            .pages()
            .find(
              (candidate) =>
                !candidate.isClosed() &&
                candidate.url().includes("/acme/jobs/"),
            )!;
          const observation = await createApplyPageHands(
            createPlaywrightApplyPageMechanics(atsPage),
          ).observe();
          const controlRef = (label: string) =>
            observation.controls.find((entry) => entry.label.includes(label))!
              .ref;
          const actionRef = (label: string) =>
            observation.actions.find((entry) => entry.label.includes(label))!
              .ref;
          switch (turn) {
            case 2:
              return call("type", {
                ref: controlRef("First Name"),
                text: "Alex",
                storedFactId: "profile.firstName",
              });
            case 3:
              return call("type", {
                ref: controlRef("Email"),
                text: "alex@synthetic.example",
                storedFactId: "profile.email",
              });
            case 4:
              return call("upload", {
                ref: controlRef("Attach"),
                documentId: `document_resume_resume_${jobId}_${resumeSha256}`,
              });
            case 5:
              return call(
                "submit_application",
                { ref: actionRef("Submit Application") },
                "send_paywall_aux",
              );
            case 6: {
              const sendIdMatch = /sendCallId=([^\s,."\\]+)/u.exec(allText);
              return call("record_send_outcome", {
                sendCallId: sendIdMatch?.[1] ?? "send_paywall_aux",
                outcome: "confirmed",
                evidence: "Thank you for applying.",
              });
            }
            default:
              return call("finish", {
                reason: "Submitted directly on employer ATS.",
              });
          }
        },
      },
      documentManager: {
        listResumeTemplates: () => [],
        renderResumePreview: () => Promise.reject(Error("unused")),
        renderResumeArtifact: () => Promise.reject(Error("unused")),
      },
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile: profile.read(),
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: async ({ application, artifact }) => {
        const envelope = createAutonomousEnvelope(
          application.jobId,
          artifact.sha256!,
          [paywallServer.origin, atsServer.origin],
        );
        await guards.commitApplicationAuthorityEnvelope({
          envelope,
          expectedRevision: null,
        });
        return envelope;
      },
      onError,
    });

    await service.start();
    applications.applyJobs(
      { selection: { ids: [jobId] } },
      "autonomous_submit",
    );
    const [app] = applications.forJobs([jobId]);
    if (!app) throw new Error("Expected queued application.");

    await vi.waitFor(
      () => {
        const current = applications.getApplication(app.id);
        if (current?.state === "failed") {
          throw new Error(`app failed: ${current.error ?? "unknown"}`);
        }
        expect(current?.state).toBe("submitted");
      },
      { timeout: 30_000 },
    );

    expect(onError).not.toHaveBeenCalled();
    const work = applications.getWork(app.id);
    expect(work?.reviewCard?.pageUrl).toBe(employerAtsUrl);
    expect(
      work?.reviewCard?.answers.map(({ question, answer }) => [
        question,
        answer,
      ]),
    ).toEqual([
      ["First Name", "Alex"],
      ["Email", "alex@synthetic.example"],
    ]);
    expect(work?.reviewCard?.attachments).toEqual([
      expect.objectContaining({
        field: "Attach",
        fileName,
        savedSha256: resumeSha256,
      }),
    ]);
    expect(JSON.stringify(work?.reviewCard)).not.toContain("paywall");
    expect(JSON.stringify(work?.reviewCard)).not.toContain("Apple Pay");
  } finally {
    service?.stop();
    await browser?.close();
    await new Promise<void>((resolve) =>
      paywallServer.server.close(() => resolve()),
    );
    await new Promise<void>((resolve) =>
      atsServer.server.close(() => resolve()),
    );
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);

test("own_browser handoff after searching a careers listing excludes search-box noise and raw answerLibrary keys in Chromium", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nestor-own-browser-clean-"));
  const dbPath = join(directory, "job-finder.sqlite");
  const resumeBytes = Buffer.from("%PDF-1.4\nown-browser-clean-resume\n");
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const fileName = "alex-clean-handoff.pdf";
  const resumePath = join(directory, fileName);
  await writeFile(resumePath, resumeBytes);

  const server = await startServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/jobs") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>Open Roles</title></head>
<body>
  <main>
    <section>
      <h2>Join our team</h2>
      <input id="q" type="text" aria-label="search" placeholder="search" />
      <a href="/job/role-99">Senior Kotlin Developer</a>
    </section>
  </main>
</body>
</html>`);
      return;
    }
    if (req.method === "GET" && url.pathname === "/job/role-99") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>Senior Kotlin Developer</title></head>
<body>
  <main>
    <h1>Senior Kotlin Developer</h1>
    <form>
      <label for="full-name">Full name</label>
      <input id="full-name" name="fullName" type="text" required />
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required />
      <label for="pay">Expected pay (B2B - PLN/h netto)</label>
      <input id="pay" name="pay" type="text" />
      <label for="cv">CV</label>
      <input id="cv" name="cv" type="file" accept=".pdf" />
      <button type="button" id="apply-btn">Apply</button>
    </form>
  </main>
</body>
</html>`);
      return;
    }
    res.writeHead(404).end();
  });

  const jobs = openJobStore(dbPath);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let service: ReturnType<typeof createApplicationService> | null = null;

  try {
    const seed = createSeed();
    seed.settings.applicationAutomationMode = "autonomous_submit";
    seed.profile.baseResume.fileName = fileName;
    seed.profile.baseResume.storagePath = resumePath;
    seed.profile.baseResume.sha256 = resumeSha256;
    const profile = createProfileStore(jobs);
    profile.replace(seed.profile);
    const jobsListUrl = `${server.origin}/jobs`;
    const saved = jobs.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: "Senior Kotlin Developer",
          company: "CleanSheet Co",
          location: "Remote",
          workModes: ["remote"],
          url: jobsListUrl,
          applyUrl: jobsListUrl,
          sourceId: "replica-clean-sheet",
          sourceLabel: "CleanSheet",
          sourceJobId: "clean-1",
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Kotlin role.",
        },
      ],
    });
    const [jobId] = saved.added as [number];
    if (jobId === undefined) throw new Error("Expected saved job id.");
    jobs.setStage([jobId], "shortlisted");
    approveOriginalResumesForTests(jobs, [jobId]);

    const applications = createApplicationStore(jobs);
    const guards = createSendGuards(jobs);
    const chromiumBrowser = await chromium.launch({ headless: true });
    browser = chromiumBrowser;
    const context = await chromiumBrowser.newContext();
    const runtime = createBrowserAgentRuntime({
      userDataDir: directory,
      browserHost: {
        connect: () => Promise.resolve(chromiumBrowser),
        getOpenBrowser: () => Promise.resolve(chromiumBrowser),
        close: () => chromiumBrowser.close(),
        assertAutomationSafe: () => undefined,
      },
    });
    const onError = vi.fn();
    let turn = 0;

    service = createApplicationService({
      jobs,
      applications,
      browser: runtime,
      concurrency: 1,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: async () => {
          turn += 1;
          const currentPage = context
            .pages()
            .find((candidate) => !candidate.isClosed())!;
          const observation = await createApplyPageHands(
            createPlaywrightApplyPageMechanics(currentPage),
          ).observe();
          const controlRef = (label: string) =>
            observation.controls.find((entry) =>
              entry.label.toLowerCase().includes(label.toLowerCase()),
            )!.ref;
          const linkRef = (label: string) =>
            observation.links.find((entry) => entry.label.includes(label))!.ref;
          const call = (
            name: string,
            args: object,
            id = `ob_turn_${turn}`,
          ) => ({
            toolCalls: [
              {
                id,
                type: "function" as const,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });

          switch (turn) {
            case 1:
              return call("type", {
                ref: controlRef("search"),
                text: "Kotlin",
              });
            case 2:
              return call("follow_link", {
                ref: linkRef("Senior Kotlin Developer"),
              });
            case 3:
              return call("type", {
                ref: controlRef("Full name"),
                text: "Alex Synthetic",
                storedFactId: "profile.fullName",
                groundedIn: ["Profile full name"],
              });
            case 4:
              return call("type", {
                ref: controlRef("Email"),
                text: "alex@synthetic.example",
                storedFactId: "profile.email",
                groundedIn: ["Profile email"],
              });
            case 5:
              return call("type", {
                ref: controlRef("Expected pay"),
                text: "76",
                storedFactId: "answerLibrary.form_answer_31",
                groundedIn: [
                  "Expected pay: 76 PLN/h net",
                  "answerLibrary.form_answer_31",
                ],
              });
            case 6:
              return call("upload", {
                ref: controlRef("CV"),
                documentId: `document_resume_resume_${jobId}_${resumeSha256}`,
              });
            default:
              return call("finish", {
                reason: "Apply button blocked in this browser.",
                needsPerson: true,
                forPerson: [
                  {
                    onPage: "own_browser",
                    instructions: "Open the employer page and press Apply.",
                  },
                ],
              });
          }
        },
      },
      documentManager: {
        listResumeTemplates: () => [],
        renderResumePreview: () => Promise.reject(Error("unused")),
        renderResumeArtifact: () => Promise.reject(Error("unused")),
      },
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile: profile.read(),
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: async ({ application, artifact }) => {
        const envelope = createAutonomousEnvelope(
          application.jobId,
          artifact.sha256!,
          [server.origin],
        );
        await guards.commitApplicationAuthorityEnvelope({
          envelope,
          expectedRevision: null,
        });
        return envelope;
      },
      onError,
    });

    await service.start();
    applications.applyJobs(
      { selection: { ids: [jobId] } },
      "autonomous_submit",
    );
    const [app] = applications.forJobs([jobId]);
    if (!app) throw new Error("Expected queued application.");

    await vi.waitFor(
      () => {
        const current = applications.getApplication(app.id);
        if (current?.state === "failed") {
          throw new Error(`app failed: ${current.error ?? "unknown"}`);
        }
        expect(current?.state).toBe("blocked");
      },
      { timeout: 30_000 },
    );

    expect(onError).not.toHaveBeenCalled();
    const work = applications.getWork(app.id);
    expect(work?.reviewCard?.pageUrl).toBe(`${server.origin}/job/role-99`);
    expect(
      work?.reviewCard?.answers.map(({ question, answer }) => [
        question,
        answer,
      ]),
    ).toEqual([
      ["Full name", "Alex Synthetic"],
      ["Email", "alex@synthetic.example"],
      ["Expected pay (B2B - PLN/h netto)", "76"],
    ]);
    expect(work?.reviewCard?.attachments).toEqual([
      expect.objectContaining({
        field: "CV",
        fileName,
        savedSha256: resumeSha256,
      }),
    ]);
    const serialized = JSON.stringify(work?.reviewCard?.answers);
    expect(serialized).not.toContain("Kotlin");
    const payAnswer = work?.reviewCard?.answers.find((entry) =>
      entry.question.includes("Expected pay"),
    );
    expect(JSON.stringify(payAnswer?.groundedIn)).not.toContain(
      "answerLibrary.form_answer_31",
    );
    expect(JSON.stringify(payAnswer?.groundedIn)).not.toContain(
      "form_answer_31",
    );
  } finally {
    service?.stop();
    await browser?.close();
    await new Promise<void>((resolve) => server.server.close(() => resolve()));
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
