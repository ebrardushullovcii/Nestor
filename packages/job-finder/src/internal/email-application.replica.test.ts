import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import {
  ApplicationResumeArtifactSchema,
  CandidateProfileSchema,
  SubmissionOutcomeRecordSchema,
} from "@nestor/contracts";
import { createSendGuards, openJobStore } from "@nestor/db/job-store";
import {
  createApplyPageHands,
  runApplyAgent,
  type ApplyAgentConfig,
} from "@nestor/browser-agent";
import {
  createPlaywrightApplyPageMechanics,
  observeApplicationForm,
  executeExactlyOneFinalAction,
} from "@nestor/browser-runtime";
import { traceEvent, withTraceScope } from "@nestor/core/run-trace";
import { buildAttemptUploadReceiptsFromReview } from "../applications/verified-upload-receipts";
import { buildApplyReviewCard } from "./agent-application-preparation";
import { runApplicationSubmissionRuntime } from "./application-submission-runtime";

// A synthetic employer contact page and a synthetic mail client, served by
// local routes. Nothing leaves the test browser.
const employerPage = `<!doctype html><title>Kontakt</title><h1>Kontakt</h1>
<p>Bewerbungen bitte per E-Mail an jobs@employer.invalid.</p>
<form><label>E-Mail Adresse<input name="email"></label><button>Senden</button></form>`;
const composePage = `<!doctype html><title>Compose - Mail</title>
<div role="dialog" aria-label="New Message">
<label>To<input aria-label="To recipients" name="to"></label>
<label>Subject<input name="subjectbox" aria-label="Subject"></label>
<label>Message Body<textarea aria-label="Message Body" name="body"></textarea></label>
<div role="button" tabindex="0" aria-label="Send" id="send">Send</div>
</div><p id="status"></p>
<script>
document.getElementById("send").addEventListener("click", async () => {
  await fetch("/sync/send", { method: "POST", body: JSON.stringify({
    to: document.querySelector("[name=to]").value,
    subject: document.querySelector("[name=subjectbox]").value,
    body: document.querySelector("[name=body]").value }) });
  document.querySelector("[role=dialog]").remove();
  document.getElementById("status").textContent = "Message sent";
});
</script>`;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await browser?.close();
}, 30_000);

const traceLines = (dir: string): Record<string, unknown>[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) =>
      readFileSync(join(dir, file), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );

test("an application by email uses the send ledger and keeps mailbox work private", async () => {
  const dir = mkdtempSync(join(tmpdir(), "email-application-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const context: BrowserContext = await browser.newContext();
  const posts: string[] = [];
  await context.route("https://employer.invalid/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: employerPage,
    }),
  );
  await context.route("https://mail.google.com/**", async (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postData() ?? "");
      return route.fulfill({ status: 200, body: "{}" });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: composePage,
    });
  });
  const page = await context.newPage();
  const store = openJobStore(":memory:");
  const repository = createSendGuards(store);
  const body =
    "Dear hiring team, please find my application for the Engineer role attached.";
  let turn = 0;
  try {
    await page.goto("https://employer.invalid/kontakt");
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const recorded: { sendCallId: string; pageUrl: string | null }[] = [];
    const config: ApplyAgentConfig = {
      hands,
      authority: {
        mode: "autonomous_submit",
        submitAuthorized: true,
        allowedOrigins: [],
        preApprovedAttestationKinds: [],
        salaryDisclosure: "answer_from_profile",
      },
      application: {
        jobId: "job",
        applicationId: "application",
        startingUrl: "https://employer.invalid/kontakt",
      },
      siteLabel: "Synthetic employer",
      sources: {
        profile: CandidateProfileSchema.parse({
          id: "synthetic",
          fullName: "Alex Synthetic",
          yearsExperience: 3,
          baseResume: {
            id: "resume",
            fileName: "synthetic.txt",
            uploadedAt: "2026-11-07T00:00:00Z",
            textUpdatedAt: "2026-11-07T00:00:00Z",
            textContent: "Synthetic local resume.",
            extractionStatus: "ready",
          },
        }),
        resumeText: null,
        reusableAnswers: [],
        documents: [],
        posting: {
          title: "Engineer",
          company: "Synthetic",
          location: "Remote",
          description: "Apply by email.",
        },
      },
      submitApplication: async (decision) => {
        const sent = await runApplicationSubmissionRuntime({
          repository,
          source: "target_site",
          savedMode: "autonomous_submit",
          authorityEnvelopeId: "instruction",
          authorityRevision: 1,
          preflightId: "mail-send-preflight",
          idempotencyKey: decision.callId!,
          lineage: {
            runId: "run",
            jobId: "job",
            resultId: "result",
            applicationRecordId: "application",
            campaignId: null,
          },
          resumeBytes: new TextEncoder().encode("Synthetic local resume."),
          answers: { revision: 1, digest: "0".repeat(64) },
          capacity: { remainingRunCapacity: 1 },
          currentPolicyFacts: {
            policy: null,
            answers: { revision: 1, digest: "0".repeat(64) },
            mandatoryStops: [],
          },
          now: new Date().toISOString(),
          finalAction: decision,
          // The runtime hands over the bound form page, as the app does.
          browserRuntime: {
            observeApplicationForm: (_source, options) =>
              observeApplicationForm(page, options),
            executeExactlyOneFinalAction: async (_source, action) => {
              // The intent row exists before the press, and nothing was sent.
              expect(
                await repository.listSubmissionArmedMarkers(),
              ).toHaveLength(1);
              expect(posts).toEqual([]);
              return executeExactlyOneFinalAction(page, action);
            },
          },
        });
        expect(sent.status).toBe("outcome_uncertain");
        return {
          outcome: "outcome_uncertain",
          sendCallId: decision.callId!,
          content: `Send ledger: sendCallId=${decision.callId}, outcome_uncertain.`,
        };
      },
      recordSendOutcome: async (decision) => {
        recorded.push({
          sendCallId: decision.sendCallId,
          pageUrl: decision.pageUrl ?? null,
        });
        const key = await repository.getSubmissionIdempotencyRecord(
          decision.sendCallId,
        );
        const previous = await repository.getSubmissionOutcomeRecord(
          key!.outcomeId!,
        );
        const at = new Date().toISOString();
        const destination = new URL(decision.pageUrl!);
        await repository.resolveSubmissionOutcome({
          expectedOutcomeId: previous!.id,
          expectedIdempotencyRevision: key!.revision,
          outcome: SubmissionOutcomeRecordSchema.parse({
            ...previous,
            id: `${previous!.id}_model`,
            outcome: "submitted",
            verifiedAt: at,
            evidence: [
              {
                id: "mail-evidence",
                kind: "employer_site_state",
                observedAt: at,
                destination: {
                  origin: destination.origin,
                  safePath: destination.pathname,
                },
                artifactRefId: null,
                summary: decision.evidence,
              },
            ],
            retry: { eligible: false, blockReason: "submission_confirmed" },
            browserAction: {
              ...previous!.browserAction,
              reason: "model_observed_outcome",
            },
          }),
        });
        return { recorded: true, content: "Recorded confirmed." };
      },
    };
    const result = await withTraceScope(
      { applicationKey: "application_1_attempt_1" },
      () =>
        runApplyAgent(config, {
          chatWithTools: async () => {
            turn++;
            const observed = await hands.observe();
            const ref = (label: string) =>
              [
                ...observed.controls,
                ...observed.actions,
                ...observed.clickables,
              ].find((entry) => entry.label.includes(label))!.ref;
            let name: string, args: Record<string, unknown>;
            if (turn === 1) {
              name = "open_tab";
              args = {
                url: "https://mail.google.com/mail/u/0/#inbox?compose=new",
              };
            } else if (turn === 2) {
              name = "fill_fields";
              args = {
                fields: [
                  {
                    tool: "type",
                    ref: ref("To"),
                    text: "jobs@employer.invalid",
                  },
                  {
                    tool: "type",
                    ref: ref("Subject"),
                    text: "Application: Engineer",
                  },
                  { tool: "type", ref: ref("Message Body"), text: body },
                ],
              };
            } else if (turn === 3) {
              name = "submit_application";
              args = { ref: ref("Send") };
            } else if (turn === 4) {
              name = "record_send_outcome";
              args = {
                sendCallId: "mail-send",
                outcome: "confirmed",
                evidence: "The mail client showed Message sent.",
              };
            } else {
              name = "finish";
              args = { reason: "The application email was sent." };
            }
            const response = {
              toolCalls: [
                {
                  id: turn === 3 ? "mail-send" : `call-${turn}`,
                  type: "function" as const,
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            };
            traceEvent("provider_response_raw", { response });
            return response;
          },
        }),
    );
    expect(result.outcome).toBe("submitted");
    // One email left, through the ledger, to the mailbox destination.
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(body);
    expect(
      (await repository.getSubmissionPreflightRecord("mail-send-preflight"))
        ?.origin,
    ).toBe("https://mail.google.com");
    expect(recorded).toEqual([
      {
        sendCallId: "mail-send",
        pageUrl: "https://mail.google.com/mail/u/0/#inbox?compose=new",
      },
    ]);
    const outcomes = await repository.listSubmissionOutcomeRecords();
    expect(outcomes.map((row) => row.outcome)).toEqual([
      "outcome_uncertain",
      "submitted",
    ]);
    expect(outcomes[1]?.evidence[0]?.destination.origin).toBe(
      "https://mail.google.com",
    );
    // The tab that carried the send stays for final evidence until its form
    // tab closes.
    const mailbox = context
      .pages()
      .find((open) => open.url().startsWith("https://mail.google.com/"));
    expect(mailbox?.isClosed()).toBe(false);
    // Progress stays visible even though the mailbox view and payloads are private.
    const lines = traceLines(dir);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain(body);
    expect(raw).not.toContain("#inbox?compose=new");
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "private_tool_progress",
        name: "submit_application",
        phase: "finish",
        tabId: "tab1",
      }),
    );
    expect(outcomes[0]?.browserAction?.requestsAfterClick).toEqual([]);
    await page.close();
    await vi.waitFor(() => expect(mailbox?.isClosed()).toBe(true));
  } finally {
    await context.close();
    store.close();
  }
}, 60_000);

test("auxiliary webmail compose retains verified PDF attachment receipt through hash autosave and submit_application", async () => {
  const dir = mkdtempSync(join(tmpdir(), "email-application-pdf-receipt-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const context: BrowserContext = await browser.newContext();
  const posts: string[] = [];
  const resumeBytes = new TextEncoder().encode(
    "%PDF-1.4\nSynthetic auxiliary email resume PDF.\n",
  );
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const resumeFileName = "alex-synthetic-resume.pdf";
  const resumeDocumentId = "document_resume_synth_aux_pdf";
  const composeWithPdf = `<!doctype html><title>Compose - Mail</title>
<input type="file" name="Filedata" aria-label="Attach files" style="display:none" id="file-input">
<div role="dialog" aria-label="New Message">
<label>To<input aria-label="To recipients" name="to"></label>
<label>Subject<input name="subjectbox" aria-label="Subject"></label>
<label>Message Body<textarea aria-label="Message Body" name="body"></textarea></label>
<div id="attachments"></div>
<div role="button" tabindex="0" aria-label="Send" id="send">Send</div>
</div><p id="status"></p>
<script>
let attachedName = "";
document.getElementById("file-input").addEventListener("change", (event) => {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  attachedName = file.name;
  // Simulate webmail clearing the body-level hidden file input while rendering
  // a visible attachment chip in the compose dialog and autosaving draft hash.
  input.value = "";
  const chip = document.createElement("div");
  chip.textContent = attachedName + " (12K)";
  document.getElementById("attachments").appendChild(chip);
  window.location.hash = "#inbox?compose=draft-saved-402";
});
document.getElementById("send").addEventListener("click", async () => {
  await fetch("/sync/send", { method: "POST", body: JSON.stringify({
    to: document.querySelector("[name=to]").value,
    subject: document.querySelector("[name=subjectbox]").value,
    body: document.querySelector("[name=body]").value,
    attachment: attachedName }) });
  document.querySelector("[role=dialog]").remove();
  document.getElementById("status").textContent = "Message sent";
});
</script>`;

  await context.route("https://employer.invalid/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: employerPage,
    }),
  );
  await context.route("https://mail.google.com/**", async (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postData() ?? "");
      return route.fulfill({ status: 200, body: "{}" });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: composeWithPdf,
    });
  });

  const page = await context.newPage();
  const store = openJobStore(":memory:");
  const repository = createSendGuards(store);
  const body =
    "Dear hiring team, please find my tailored CV attached for the Engineer role.";
  let turn = 0;
  let capturedPrePress: Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  try {
    await page.goto("https://employer.invalid/jobs/engineer");
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const config: ApplyAgentConfig = {
      hands,
      authority: {
        mode: "autonomous_submit",
        submitAuthorized: true,
        allowedOrigins: [],
        preApprovedAttestationKinds: [],
        salaryDisclosure: "answer_from_profile",
      },
      application: {
        jobId: "job-email-pdf",
        applicationId: "application-email-pdf",
        startingUrl: "https://employer.invalid/jobs/engineer",
      },
      siteLabel: "Synthetic employer",
      sources: {
        profile: CandidateProfileSchema.parse({
          id: "synthetic",
          fullName: "Alex Synthetic",
          yearsExperience: 3,
          baseResume: {
            id: "resume",
            fileName: resumeFileName,
            uploadedAt: "2026-12-07T00:00:00Z",
            textUpdatedAt: "2026-12-07T00:00:00Z",
            textContent: "Synthetic local resume.",
            extractionStatus: "ready",
          },
        }),
        resumeText: null,
        reusableAnswers: [],
        documents: [
          {
            id: resumeDocumentId,
            kind: "resume",
            label: "Your CV",
            fileName: resumeFileName,
            mimeType: "application/pdf",
            loadBytes: () => Promise.resolve(resumeBytes),
          },
        ],
        posting: {
          title: "Engineer",
          company: "Synthetic",
          location: "Remote",
          description: "Apply by email with your CV.",
        },
      },
      submitApplication: async (decision, prePress) => {
        capturedPrePress = prePress;
        const sent = await runApplicationSubmissionRuntime({
          repository,
          source: "target_site",
          savedMode: "autonomous_submit",
          authorityEnvelopeId: "instruction-email-pdf",
          authorityRevision: 1,
          preflightId: "mail-pdf-send-preflight",
          idempotencyKey: decision.callId!,
          lineage: {
            runId: "run-email-pdf",
            jobId: "job-email-pdf",
            resultId: "result-email-pdf",
            applicationRecordId: "application-email-pdf",
            campaignId: null,
          },
          resumeBytes,
          answers: { revision: 1, digest: "0".repeat(64) },
          capacity: { remainingRunCapacity: 1 },
          currentPolicyFacts: {
            policy: null,
            answers: { revision: 1, digest: "0".repeat(64) },
            mandatoryStops: [],
          },
          now: new Date().toISOString(),
          finalAction: decision,
          browserRuntime: {
            observeApplicationForm: async (_source, options) => {
              const observed = await observeApplicationForm(page, options);
              // Simulate Gmail draft-autosave hash mutation between preflight
              // observation and the single final click.
              const aux = context
                .pages()
                .find((open) => open.url().startsWith("https://mail.google.com/"));
              if (aux) {
                await aux.evaluate(() => {
                  window.location.hash = "#inbox?compose=draft-saved-402-v2";
                });
              }
              return observed;
            },
            executeExactlyOneFinalAction: async (_source, action) => {
              // Pre-send intent row exists before the Send click fires.
              expect(
                await repository.listSubmissionArmedMarkers(),
              ).toHaveLength(1);
              expect(posts).toEqual([]);
              return executeExactlyOneFinalAction(page, action);
            },
          },
        });
        expect(sent.status).toBe("outcome_uncertain");
        return {
          outcome: "outcome_uncertain",
          sendCallId: decision.callId!,
          content: `Send ledger: sendCallId=${decision.callId}, outcome_uncertain.`,
        };
      },
      recordSendOutcome: async (decision) => {
        const key = await repository.getSubmissionIdempotencyRecord(
          decision.sendCallId,
        );
        const previous = await repository.getSubmissionOutcomeRecord(
          key!.outcomeId!,
        );
        const at = new Date().toISOString();
        const destination = new URL(decision.pageUrl!);
        await repository.resolveSubmissionOutcome({
          expectedOutcomeId: previous!.id,
          expectedIdempotencyRevision: key!.revision,
          outcome: SubmissionOutcomeRecordSchema.parse({
            ...previous,
            id: `${previous!.id}_model`,
            outcome: "submitted",
            verifiedAt: at,
            evidence: [
              {
                id: "mail-pdf-evidence",
                kind: "employer_site_state",
                observedAt: at,
                destination: {
                  origin: destination.origin,
                  safePath: destination.pathname,
                },
                artifactRefId: null,
                summary: decision.evidence,
              },
            ],
            retry: { eligible: false, blockReason: "submission_confirmed" },
            browserAction: {
              ...previous!.browserAction,
              reason: "model_observed_outcome",
            },
          }),
        });
        return { recorded: true, content: "Recorded confirmed." };
      },
    };
    const result = await withTraceScope(
      { applicationKey: "application_email_pdf_attempt_1" },
      () =>
        runApplyAgent(config, {
          chatWithTools: async () => {
            turn++;
            const observed = await hands.observe();
            const ref = (label: string) =>
              [
                ...observed.controls,
                ...observed.actions,
                ...observed.clickables,
              ].find((entry) => entry.label.includes(label))!.ref;
            let name: string, args: Record<string, unknown>;
            if (turn === 1) {
              name = "open_tab";
              args = {
                url: "https://mail.google.com/mail/u/0/#inbox?compose=new",
              };
            } else if (turn === 2) {
              name = "fill_fields";
              args = {
                fields: [
                  {
                    tool: "type",
                    ref: ref("To"),
                    text: "jobs@employer.invalid",
                  },
                  {
                    tool: "type",
                    ref: ref("Subject"),
                    text: "Application: Engineer",
                  },
                  { tool: "type", ref: ref("Message Body"), text: body },
                  {
                    tool: "upload",
                    ref: ref("Attach files"),
                    documentId: resumeDocumentId,
                  },
                ],
              };
            } else if (turn === 3) {
              name = "submit_application";
              args = { ref: ref("Send") };
            } else if (turn === 4) {
              name = "record_send_outcome";
              args = {
                sendCallId: "mail-pdf-send",
                outcome: "confirmed",
                evidence: "The mail client showed Message sent.",
              };
            } else {
              name = "finish";
              args = { reason: "The application email with CV was sent." };
            }
            const response = {
              toolCalls: [
                {
                  id: turn === 3 ? "mail-pdf-send" : `call-pdf-${turn}`,
                  type: "function" as const,
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            };
            traceEvent("provider_response_raw", { response });
            return response;
          },
        }),
    );

    expect(result.outcome).toBe("submitted");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(resumeFileName);
    expect(capturedPrePress).toMatchObject({
      observation: { pageUrl: "https://employer.invalid/jobs/engineer" },
      review: {
        reviewAttachments: [
          {
            fileName: resumeFileName,
            documentId: resumeDocumentId,
            savedSha256: resumeSha256,
            controlLabel: "Email attachment",
          },
        ],
      },
    });
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
        controlLabel: "Email attachment",
      },
    ]);

    const reviewCard = buildApplyReviewCard({
      result,
      siteLabel: "Synthetic employer",
      preparedAt: "2026-12-07T18:00:00.000Z",
    });
    expect(reviewCard.attachments).toMatchObject([
      {
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
        field: "Email attachment",
        label: "Your CV",
      },
    ]);
    const currentArtifact = ApplicationResumeArtifactSchema.parse({
      id: "synth_aux_pdf",
      jobId: "job-email-pdf",
      source: "tailored_export",
      sourceDocumentId: null,
      exportArtifactId: "export_synth_aux_pdf",
      fileName: resumeFileName,
      filePath: "/synthetic/alex-synthetic-resume.pdf",
      level: "tailored",
      sha256: resumeSha256,
      approvedAt: "2026-12-07T18:00:00.000Z",
    });
    const uploadReceipts = buildAttemptUploadReceiptsFromReview({
      attachments: reviewCard.attachments,
      pageUrl: reviewCard.pageUrl,
      attempt: 1,
      currentArtifact,
      attachmentArtifacts: [],
      findResumeArtifact: () => currentArtifact,
    });
    expect(uploadReceipts).toMatchObject([
      {
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
        field: "Email attachment",
        origin: "https://employer.invalid",
        pageUrl: "https://employer.invalid/jobs/engineer",
      },
    ]);

    const rawTrace = JSON.stringify(traceLines(dir));
    const durableReceipts = JSON.stringify({ reviewCard, uploadReceipts });
    for (const forbidden of [
      body,
      "#inbox?compose=",
      "mail.google.com",
    ]) {
      expect(durableReceipts).not.toContain(forbidden);
      expect(rawTrace).not.toContain(forbidden);
    }

    const mailbox = context
      .pages()
      .find((open) => open.url().startsWith("https://mail.google.com/"));
    await page.close();
    await vi.waitFor(() => expect(mailbox?.isClosed()).toBe(true));
  } finally {
    await context.close();
    store.close();
  }
}, 60_000);

test("Gmail-style XSSI upload, draft sync, progressbar, pre-existing inbox mention, and action-button attachment chip persist verified PDF receipts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "email-gmail-chip-receipt-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const context: BrowserContext = await browser.newContext();
  const posts: string[] = [];
  const resumeBytes = new TextEncoder().encode(
    "%PDF-1.4\nSynthetic Gmail-style auxiliary resume PDF.\n",
  );
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const resumeFileName = "alex-synthetic-resume.pdf";
  const resumeDocumentId = "document_resume_synth_gmail_replica";
  const gmailStyleCompose = `<!doctype html><title>Inbox - Mail</title>
<div id="inbox-list"><p>Earlier sent thread: ${resumeFileName}</p></div>
<input type="file" name="Filedata" aria-label="Attach files" style="display:none" id="file-input">
<div role="dialog" aria-label="New Message">
  <label>To<input aria-label="To recipients" name="to"></label>
  <label>Subject<input name="subjectbox" aria-label="Subject"></label>
  <label>Message Body<textarea aria-label="Message Body" name="body"></textarea></label>
  <div id="progress-slot"></div>
  <div id="attachments"></div>
  <div role="button" tabindex="0" aria-label="Send" id="send">Send</div>
</div><p id="status"></p>
<script>
let attachedName = "";
document.getElementById("file-input").addEventListener("change", async (event) => {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  attachedName = file.name;
  input.value = "";
  const progress = document.createElement("div");
  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-label", "Uploading attachment");
  document.getElementById("progress-slot").appendChild(progress);
  const formData = new FormData();
  formData.append("file", file);
  await fetch("/upload/scotty", { method: "POST", body: formData });
  await fetch("/sync/u/0/i/s", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draftAttachment: file.name }),
  });
  progress.remove();
  // Gmail renders completed attachment chips as role="button" with a trailing
  // period in aria-label and aria-hidden visual label text.
  const chip = document.createElement("div");
  chip.setAttribute("role", "button");
  chip.setAttribute("tabindex", "0");
  chip.setAttribute(
    "aria-label",
    "Attachment: " + file.name + ". Press enter to view the attachment and delete to remove it",
  );
  chip.innerHTML = '<span aria-hidden="true">' + file.name + ' (61K)</span>';
  document.getElementById("attachments").appendChild(chip);
  window.location.hash = "#inbox?compose=draft-gmail-432";
});
document.getElementById("send").addEventListener("click", async () => {
  await fetch("/sync/send", {
    method: "POST",
    body: JSON.stringify({
      to: document.querySelector("[name=to]").value,
      subject: document.querySelector("[name=subjectbox]").value,
      body: document.querySelector("[name=body]").value,
      attachment: attachedName,
    }),
  });
  document.querySelector("[role=dialog]").remove();
  document.getElementById("status").textContent = "Message sent";
});
</script>`;

  await context.route("https://employer.invalid/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: employerPage,
    }),
  );
  await context.route("https://mail.google.com/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.pathname === "/upload/scotty") {
      // Simulate Google XSSI-prefixed 200 OK JSON without a standard uploadId.
      return route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: `)]}'\n{"error":null,"failed":false,"sessionStatus":{"state":"FINALIZED"}}`,
      });
    }
    if (route.request().method() === "POST" && url.pathname === "/sync/u/0/i/s") {
      // Simulate Gmail draft-sync XSSI response carrying unrelated inbox text.
      return route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: `)]}'\n{"error":"Unrelated background sync warning","items":["Build failed"]}`,
      });
    }
    if (route.request().method() === "POST" && url.pathname === "/sync/send") {
      posts.push(route.request().postData() ?? "");
      return route.fulfill({ status: 200, body: "{}" });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: gmailStyleCompose,
    });
  });

  const page = await context.newPage();
  const store = openJobStore(":memory:");
  const repository = createSendGuards(store);
  const body =
    "Dear hiring team, please find my tailored CV attached for the Backend role.";
  let turn = 0;
  let capturedPrePress: Parameters<
    NonNullable<ApplyAgentConfig["submitApplication"]>
  >[1];
  const savedProgress: Parameters<
    NonNullable<ApplyAgentConfig["saveAttemptProgress"]>
  >[0][] = [];
  try {
    await page.goto("https://employer.invalid/jobs/backend");
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const config: ApplyAgentConfig = {
      hands,
      authority: {
        mode: "autonomous_submit",
        submitAuthorized: true,
        allowedOrigins: [],
        preApprovedAttestationKinds: [],
        salaryDisclosure: "answer_from_profile",
      },
      application: {
        jobId: "job-gmail-replica",
        applicationId: "application-gmail-replica",
        startingUrl: "https://employer.invalid/jobs/backend",
      },
      siteLabel: "Synthetic employer",
      sources: {
        profile: CandidateProfileSchema.parse({
          id: "synthetic",
          fullName: "Alex Synthetic",
          yearsExperience: 4,
          baseResume: {
            id: "resume",
            fileName: resumeFileName,
            uploadedAt: "2026-12-08T00:00:00Z",
            textUpdatedAt: "2026-12-08T00:00:00Z",
            textContent: "Synthetic local resume.",
            extractionStatus: "ready",
          },
        }),
        resumeText: null,
        reusableAnswers: [],
        documents: [
          {
            id: resumeDocumentId,
            kind: "resume",
            label: "Your CV",
            fileName: resumeFileName,
            mimeType: "application/pdf",
            loadBytes: () => Promise.resolve(resumeBytes),
          },
        ],
        posting: {
          title: "Backend Engineer",
          company: "Synthetic",
          location: "Remote",
          description: "Apply by email with your CV.",
        },
      },
      saveAttemptProgress: (progress) => savedProgress.push(progress),
      submitApplication: async (decision, prePress) => {
        capturedPrePress = prePress;
        const sent = await runApplicationSubmissionRuntime({
          repository,
          source: "target_site",
          savedMode: "autonomous_submit",
          authorityEnvelopeId: "instruction-gmail-replica",
          authorityRevision: 1,
          preflightId: "gmail-replica-preflight",
          idempotencyKey: decision.callId!,
          lineage: {
            runId: "run-gmail-replica",
            jobId: "job-gmail-replica",
            resultId: "result-gmail-replica",
            applicationRecordId: "application-gmail-replica",
            campaignId: null,
          },
          resumeBytes,
          answers: { revision: 1, digest: "0".repeat(64) },
          capacity: { remainingRunCapacity: 1 },
          currentPolicyFacts: {
            policy: null,
            answers: { revision: 1, digest: "0".repeat(64) },
            mandatoryStops: [],
          },
          now: new Date().toISOString(),
          finalAction: decision,
          browserRuntime: {
            observeApplicationForm: (_source, options) =>
              observeApplicationForm(page, options),
            executeExactlyOneFinalAction: (_source, action) =>
              executeExactlyOneFinalAction(page, action),
          },
        });
        expect(sent.status).toBe("outcome_uncertain");
        return {
          outcome: "outcome_uncertain",
          sendCallId: decision.callId!,
          content: `Send ledger: sendCallId=${decision.callId}, outcome_uncertain.`,
        };
      },
      recordSendOutcome: async (decision) => {
        const key = await repository.getSubmissionIdempotencyRecord(
          decision.sendCallId,
        );
        const previous = await repository.getSubmissionOutcomeRecord(
          key!.outcomeId!,
        );
        const at = new Date().toISOString();
        const destination = new URL(decision.pageUrl!);
        await repository.resolveSubmissionOutcome({
          expectedOutcomeId: previous!.id,
          expectedIdempotencyRevision: key!.revision,
          outcome: SubmissionOutcomeRecordSchema.parse({
            ...previous,
            id: `${previous!.id}_model`,
            outcome: "submitted",
            verifiedAt: at,
            evidence: [
              {
                id: "gmail-replica-evidence",
                kind: "employer_site_state",
                observedAt: at,
                destination: {
                  origin: destination.origin,
                  safePath: destination.pathname,
                },
                artifactRefId: null,
                summary: decision.evidence,
              },
            ],
            retry: { eligible: false, blockReason: "submission_confirmed" },
            browserAction: {
              ...previous!.browserAction,
              reason: "model_observed_outcome",
            },
          }),
        });
        return { recorded: true, content: "Recorded confirmed." };
      },
    };
    const result = await withTraceScope(
      { applicationKey: "application_gmail_replica_attempt_1" },
      () =>
        runApplyAgent(config, {
          chatWithTools: async () => {
            turn++;
            const observed = await hands.observe();
            const ref = (label: string) =>
              [
                ...observed.controls,
                ...observed.actions,
                ...observed.clickables,
              ].find((entry) => entry.label.includes(label))!.ref;
            let name: string, args: Record<string, unknown>;
            if (turn === 1) {
              name = "open_tab";
              args = {
                url: "https://mail.google.com/mail/u/0/#inbox?compose=new",
              };
            } else if (turn === 2) {
              name = "fill_fields";
              args = {
                fields: [
                  { tool: "type", ref: ref("To"), text: "jobs@employer.invalid" },
                  {
                    tool: "type",
                    ref: ref("Subject"),
                    text: "Application: Backend Engineer",
                  },
                  { tool: "type", ref: ref("Message Body"), text: body },
                  {
                    tool: "upload",
                    ref: ref("Attach files"),
                    documentId: resumeDocumentId,
                  },
                ],
              };
            } else if (turn === 3) {
              name = "observe";
              args = {};
            } else if (turn === 4) {
              name = "submit_application";
              args = { ref: ref("Send") };
            } else if (turn === 5) {
              name = "record_send_outcome";
              args = {
                sendCallId: "gmail-replica-send",
                outcome: "confirmed",
                evidence: "Message sent.",
              };
            } else {
              name = "finish";
              args = { reason: "Sent application email with CV." };
            }
            const response = {
              toolCalls: [
                {
                  id: turn === 4 ? "gmail-replica-send" : `call-gmail-${turn}`,
                  type: "function" as const,
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            };
            traceEvent("provider_response_raw", { response });
            return response;
          },
        }),
    );

    expect(result.outcome).toBe("submitted");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(resumeFileName);
    expect(capturedPrePress).toMatchObject({
      observation: { pageUrl: "https://employer.invalid/jobs/backend" },
      review: {
        reviewAttachments: [
          {
            fileName: resumeFileName,
            documentId: resumeDocumentId,
            savedSha256: resumeSha256,
            controlLabel: "Email attachment",
          },
        ],
      },
    });
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
        controlLabel: "Email attachment",
      },
    ]);
    expect(
      savedProgress.some((entry) =>
        entry.uploadedFiles.some(
          (file) =>
            file.field === "Email attachment" &&
            file.fileName === resumeFileName &&
            file.documentId === resumeDocumentId,
        ),
      ),
    ).toBe(true);
    const reviewCard = buildApplyReviewCard({
      result,
      siteLabel: "Synthetic employer",
      preparedAt: "2026-12-08T00:00:00.000Z",
    });
    const currentArtifact = ApplicationResumeArtifactSchema.parse({
      id: "synth_gmail_replica",
      jobId: "job-gmail-replica",
      source: "tailored_export",
      sourceDocumentId: null,
      exportArtifactId: "export_synth_gmail_replica",
      fileName: resumeFileName,
      filePath: "/synthetic/alex-synthetic-resume.pdf",
      level: "tailored",
      sha256: resumeSha256,
      approvedAt: "2026-12-08T00:00:00.000Z",
    });
    const uploadReceipts = buildAttemptUploadReceiptsFromReview({
      attachments: reviewCard.attachments,
      pageUrl: reviewCard.pageUrl,
      attempt: 1,
      currentArtifact,
      attachmentArtifacts: [],
      findResumeArtifact: () => currentArtifact,
    });
    expect(uploadReceipts).toMatchObject([
      {
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
        field: "Email attachment",
        origin: "https://employer.invalid",
        pageUrl: "https://employer.invalid/jobs/backend",
      },
    ]);
    const rawTrace = JSON.stringify(traceLines(dir));
    const durable = JSON.stringify({ reviewCard, uploadReceipts, savedProgress });
    for (const forbidden of [body, "#inbox?compose=", "mail.google.com"]) {
      expect(durable).not.toContain(forbidden);
      expect(rawTrace).not.toContain(forbidden);
    }
  } finally {
    await context.close();
    store.close();
  }
}, 60_000);

test("aggregator to auxiliary employer ATS own_browser handoff preserves employer URL, answers, and CV in Chromium", async () => {
  const context: BrowserContext = await browser.newContext();
  const resumeBytes = new TextEncoder().encode(
    "%PDF-1.4\nSynthetic auxiliary ATS resume PDF.\n",
  );
  const resumeSha256 = createHash("sha256").update(resumeBytes).digest("hex");
  const resumeFileName = "alex-synthetic-resume.pdf";
  const resumeDocumentId = "document_resume_synth_ats_handoff";
  const aggregatorUrl = "https://board.invalid/jobs/engineer-role";
  const atsUrlWithChallenge =
    "https://careers.employer.invalid/job?gh_jid=4965522101&__cf_chl_tk=opaque-cf";
  const expectedAtsUrl =
    "https://careers.employer.invalid/job?gh_jid=4965522101";

  const aggregatorHtml = `<!doctype html><title>Engineer Role - Board</title>
<h1>Senior Engineer</h1>
<dl>
  <dt>Company size</dt><dd>51-200</dd>
  <dt>Location</dt><dd>Amsterdam</dd>
</dl>
<aside>
  <label>Salary filter<input name="salary_filter" value="100k"></label>
</aside>
<a href="${atsUrlWithChallenge}" target="_blank">Apply on employer site</a>`;

  const atsHtml = `<!doctype html><title>Apply - Employer Careers</title>
<h1>Senior Engineer</h1>
<form>
  <label>Full name<input name="full_name" aria-label="Full name"></label>
  <label>LinkedIn<input name="linkedin" aria-label="LinkedIn"></label>
  <label for="cv">Resume/CV</label>
  <input id="cv" type="file" name="resume" aria-label="Resume/CV">
  <div id="cv-chip"></div>
  <button type="button" id="submit">Submit application</button>
</form>
<script>
document.getElementById("cv").addEventListener("change", async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append("file", file);
  await fetch("/api/upload", { method: "POST", body: formData });
  document.getElementById("cv-chip").textContent = file.name;
});
</script>`;

  await context.route("https://board.invalid/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: aggregatorHtml,
    }),
  );
  await context.route("https://careers.employer.invalid/**", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.pathname === "/api/upload") {
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ uploadId: "ats-upload-438" }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: atsHtml,
    });
  });

  const page = await context.newPage();
  const savedProgress: Parameters<
    NonNullable<ApplyAgentConfig["saveAttemptProgress"]>
  >[0][] = [];
  let turn = 0;
  try {
    await page.goto(aggregatorUrl);
    const hands = createApplyPageHands(
      createPlaywrightApplyPageMechanics(page),
    );
    const config: ApplyAgentConfig = {
      hands,
      authority: {
        mode: "autonomous_submit",
        submitAuthorized: true,
        allowedOrigins: [],
        preApprovedAttestationKinds: [],
        salaryDisclosure: "answer_from_profile",
      },
      application: {
        jobId: "job-aux-ats",
        applicationId: "application-aux-ats",
        startingUrl: aggregatorUrl,
      },
      siteLabel: "Synthetic Employer",
      sources: {
        profile: CandidateProfileSchema.parse({
          id: "synthetic",
          fullName: "Alex Synthetic",
          yearsExperience: 4,
          baseResume: {
            id: "resume",
            fileName: resumeFileName,
            uploadedAt: "2026-12-08T00:00:00Z",
            textUpdatedAt: "2026-12-08T00:00:00Z",
            textContent: "Synthetic local resume.",
            extractionStatus: "ready",
          },
        }),
        resumeText: null,
        reusableAnswers: [],
        documents: [
          {
            id: resumeDocumentId,
            kind: "resume",
            label: "Your CV",
            fileName: resumeFileName,
            mimeType: "application/pdf",
            loadBytes: () => Promise.resolve(resumeBytes),
          },
        ],
        posting: {
          title: "Senior Engineer",
          company: "Synthetic Employer",
          location: "Remote",
          description: "Apply on employer ATS.",
        },
      },
      saveAttemptProgress: (progress) => savedProgress.push(progress),
    };
    const result = await runApplyAgent(config, {
      chatWithTools: async () => {
        turn++;
        const observed = await hands.observe();
        const ref = (label: string) =>
          [
            ...observed.controls,
            ...observed.actions,
            ...observed.clickables,
          ].find((entry) => entry.label.includes(label))!.ref;
        let name: string, args: Record<string, unknown>;
        if (turn === 1) {
          name = "open_tab";
          args = { url: atsUrlWithChallenge };
        } else if (turn === 2) {
          name = "fill_fields";
          args = {
            fields: [
              { tool: "type", ref: ref("Full name"), text: "Alex Synthetic" },
              {
                tool: "type",
                ref: ref("LinkedIn"),
                text: "https://linkedin.example/in/alex",
              },
              {
                tool: "upload",
                ref: ref("Resume/CV"),
                documentId: resumeDocumentId,
              },
            ],
          };
        } else {
          name = "finish";
          args = {
            reason: "Turnstile verification requires your own browser.",
            needsPerson: true,
            forPerson: [
              {
                onPage: "own_browser",
                instructions:
                  "Complete Cloudflare Turnstile and submit on the employer ATS form.",
              },
            ],
          };
        }
        return {
          toolCalls: [
            {
              id: `call-ats-${turn}`,
              type: "function" as const,
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        };
      },
    });

    expect(result.outcome).toBe("paused");
    expect(result.finalUrl).toBe(expectedAtsUrl);
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([
      ["Full name", "Alex Synthetic"],
      ["LinkedIn", "https://linkedin.example/in/alex"],
    ]);
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
        controlLabel: "Resume/CV",
      },
    ]);
    expect(savedProgress.at(-1)).toMatchObject({
      pageUrl: "https://careers.employer.invalid/job",
      uploadedFiles: [
        {
          field: "Resume/CV",
          fileName: resumeFileName,
          documentId: resumeDocumentId,
        },
      ],
    });
    const reviewCard = buildApplyReviewCard({
      result,
      siteLabel: "Synthetic Employer",
      preparedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(reviewCard.pageUrl).toBe(expectedAtsUrl);
    expect(reviewCard.answers.map((entry) => entry.question)).toEqual([
      "Full name",
      "LinkedIn",
    ]);
    expect(reviewCard.attachments).toMatchObject([
      {
        field: "Resume/CV",
        fileName: resumeFileName,
        documentId: resumeDocumentId,
        savedSha256: resumeSha256,
      },
    ]);
  } finally {
    await context.close();
  }
}, 60_000);
