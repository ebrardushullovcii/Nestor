import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  CandidateProfileSchema,
  type ApplicationAttemptProgress,
} from "@nestor/contracts";
import {
  createApplyPageHands,
  runApplyAgent,
  type ApplyAgentConfig,
  type LLMClient,
} from "@nestor/browser-agent";
import { createPlaywrightApplyPageSession } from "./apply-page-mechanics";
import {
  allowPrepareOnlyRunNavigation,
  ensurePrepareOnlyMutationGuard,
} from "./playwright-application-flow";

/**
 * Custom-dropzone Playwright replica regressions covering:
 * 1. Deferred-upload custom dropzone that unmounts `<input type="file">` on
 *    selection, renders an attached-file card, and posts the file only on
 *    final Submit (plus explicit Remove eviction).
 * 2. Programmatic file-chooser dropzone button with no mounted `<input type="file">`.
 * 3. Open shadow-DOM dropzone with synthetic drop and ellipsis-truncated chip.
 * 4. Silent no-op dropzone returning an explicit error instead of claiming success.
 */

let server: Server | null = null;
let browser: Browser | null = null;
let origin = "";
const submittedAttachments: Array<{
  fileName: string;
  size: number;
  sha256: string;
}> = [];
let submitGuardPostCount = 0;
let autosavePostCount = 0;

const syntheticPdfBytes = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n",
);
const syntheticPdfSha = createHash("sha256")
  .update(syntheticPdfBytes)
  .digest("hex");
const resumeFile = {
  name: "alex-vanguard-resume.pdf",
  mimeType: "application/pdf",
  bytes: syntheticPdfBytes,
};

const pages: Record<string, string> = {
  "/company/demo/publication/posting-1": `<!doctype html>
    <section><h2>Resume *</h2><resume-field></resume-field></section>
    <button disabled>Continue</button>
    <script>
      const scenario = location.search.slice(1);
      const root = document.querySelector("resume-field").attachShadow({mode:"open"});
      root.innerHTML = '<label>Resume<input type="file" required></label><span></span>';
      const next = document.querySelector("button");
      root.querySelector("input").onchange = async event => {
        const input = event.target;
        const file = input.files[0];
        const data = new FormData();
        data.append("file", file);
        const response = await fetch("/attachment/resume" + location.search, {method:"POST", body:data});
        input.value = "";
        root.querySelector("span").textContent = response.ok ? file.name : "Upload failed";
        next.disabled = false;
      };
      next.onclick = () => {
        const posting = scenario === "other" ? "posting-2" : "posting-1";
        history.pushState(null, "", "/company/demo/publication/" + posting + "/screening");
        document.body.replaceChildren();
        for (const question of ["Can you relocate?", "Do you need sponsorship?"]) {
          const group = document.createElement("div");
          group.setAttribute("role", "radiogroup");
          group.setAttribute("aria-label", question);
          for (const option of ["Yes", "No"]) {
            const radio = document.createElement("choice-radio");
            radio.setAttribute("role", "radio");
            radio.setAttribute("aria-checked", String(option === (scenario === "other" ? "Yes" : "No")));
            radio.setAttribute("aria-label", question);
            const mode = question === "Can you relocate?" ? "closed" : "open";
            if (mode === "closed") radio.setAttribute("label", option);
            radio.attachShadow({mode}).innerHTML = "<span>" + option + "</span><span hidden>hidden</span>";
            group.append(radio);
          }
          document.body.append(group);
        }
        const send = document.createElement("button");
        send.textContent = "Submit application";
        send.onclick = () => document.body.replaceChildren("Submitted");
        document.body.append(send);
      };
    </script>`,
  "/repair/apply/1": `<!doctype html><title>Upload repair</title>
    <form method="post" enctype="multipart/form-data">
      <label>First name<input name="first" value="Unchanged"></label>
      <div><span>On file: ${resumeFile.name}</span>
        <label for="resume">Resume</label>
        <input id="resume" name="resume" type="file" hidden>
      </div>
      <button type="button" onclick="document.getElementById('resume').click()">Choose file</button>
    </form>
    <script>
      let changes = 0;
      document.addEventListener('change', event => {
        const input = event.target;
        document.body.dataset.changes = String(++changes);
        if (changes === 1) {
          input.value = '';
          const fresh = document.createElement('input');
          fresh.type = 'file';
          fresh.id = fresh.name = 'resume';
          fresh.hidden = true;
          input.replaceWith(fresh);
        } else if (!event.isTrusted) {
          input.setCustomValidity('Select this document using the file picker');
        } else {
          input.setCustomValidity('');
        }
      });
    </script>`,
  "/deferred-dropzone/apply/1": `<!doctype html>
    <title>Custom Dropzone Application</title>
    <h1>Software Engineer application, step 1 of 4</h1>
    <form id="app-form">
      <section>
        <h2>Import your profile</h2>
        <div class="dropzone-box">
          <label for="import-resume">Import your profile from resume</label>
          <input id="import-resume" type="file" accept=".pdf" style="display:none">
        </div>
      </section>
      <section>
        <h2>Resume</h2>
        <div id="resume-slot">
          <div id="resume-dropzone" class="dropzone">
            <p>Drop Resume Here</p>
            <p>Or</p>
            <label for="upload-resume">Upload Resume</label>
            <input id="upload-resume" name="resume" type="file" accept=".pdf,.docx" style="display:none">
          </div>
        </div>
      </section>
      <section>
        <h2>Cover Letter</h2>
        <div class="dropzone-box">
          <p>Drop Cover Letter Here</p>
          <p>Or</p>
          <label for="upload-cover">Upload Cover Letter</label>
          <input id="upload-cover" name="cover" type="file" accept=".pdf,.docx" style="display:none">
        </div>
      </section>
      <label for="full-name">Full Name</label>
      <input id="full-name" name="fullName" type="text" required>
      <button type="submit" id="submit-btn">Submit</button>
    </form>
    <p id="confirmation"></p>
    <script>
      let bufferedResume = null;
      const slot = document.getElementById('resume-slot');
      function mountDropzone() {
        slot.innerHTML =
          '<div id="resume-dropzone" class="dropzone">' +
            '<p>Drop Resume Here</p><p>Or</p>' +
            '<label for="upload-resume">Upload Resume</label>' +
            '<input id="upload-resume" name="resume" type="file" accept=".pdf,.docx" style="display:none">' +
          '</div>';
        const input = document.getElementById('upload-resume');
        input.addEventListener('change', () => {
          const picked = input.files?.[0];
          if (!picked) return;
          bufferedResume = picked;
          // Unmount the file input immediately and display the attached-file card.
          slot.innerHTML =
            '<div id="resume-card">' +
              '<span id="resume-filename"></span>' +
              '<button type="button" id="remove-resume">Remove Resume</button>' +
            '</div>';
          document.getElementById('resume-filename').textContent = picked.name;
          document.getElementById('remove-resume').addEventListener('click', () => {
            bufferedResume = null;
            mountDropzone();
          });
        });
      }
      mountDropzone();
      document.getElementById('app-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (bufferedResume) {
          const body = new FormData();
          body.append('file', bufferedResume);
          await fetch('/deferred-dropzone/child/attachments', { method: 'POST', body });
        }
        document.getElementById('confirmation').textContent = 'Application submitted';
      });
    </script>`,

  "/programmatic-chooser/apply/1": `<!doctype html>
    <title>Programmatic File Chooser</title>
    <h1>Backend Engineer</h1>
    <form id="prog-form">
      <div id="custom-zone">
        <button type="button" id="prog-upload-btn">Upload Resume</button>
        <p id="prog-attached"></p>
      </div>
      <button type="submit">Submit</button>
    </form>
    <script>
      document.getElementById('prog-upload-btn').addEventListener('click', () => {
        const dynamicInput = document.createElement('input');
        dynamicInput.type = 'file';
        dynamicInput.accept = '.pdf';
        dynamicInput.addEventListener('change', () => {
          const picked = dynamicInput.files?.[0];
          if (!picked) return;
          document.getElementById('prog-attached').textContent = 'Attached: ' + picked.name;
        });
        dynamicInput.click();
      });
    </script>`,

  "/shadow-dropzone/apply/1": `<!doctype html>
    <title>Shadow Dropzone</title>
    <h1>Platform Engineer</h1>
    <form>
      <custom-resume-dropzone></custom-resume-dropzone>
      <button type="submit">Submit</button>
    </form>
    <script>
      customElements.define('custom-resume-dropzone', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML =
            '<div id="zone" data-dropzone style="border:2px dashed #666;padding:16px">' +
              '<p>Resume *</p>' +
              '<label for="shadow-resume">Drop or select (.pdf)</label>' +
              '<input id="shadow-resume" type="file" accept=".pdf" style="display:none">' +
              '<p id="chip">Total 0 file selected</p>' +
            '</div>';
          const zone = root.getElementById('zone');
          const input = root.getElementById('shadow-resume');
          const chip = root.getElementById('chip');
          const acceptFile = (file) => {
            input.value = '';
            const truncated = file.name.slice(0, 12) + '...pdf';
            chip.textContent = 'Total 1 file selected\\n' + truncated + '\\nremove';
          };
          zone.addEventListener('dragover', (event) => event.preventDefault());
          zone.addEventListener('drop', (event) => {
            event.preventDefault();
            const dropped = event.dataTransfer?.files?.[0];
            if (dropped) acceptFile(dropped);
          });
        }
      });
    </script>`,

  "/inert-dropzone/apply/1": `<!doctype html>
    <title>Broken Dropzone</title>
    <h1>Systems Engineer</h1>
    <form>
      <div id="broken-zone" data-dropzone style="border:2px dashed #666;padding:16px">
        Drop Resume Here
      </div>
      <div id="discard-zone" data-dropzone style="border:2px dashed #666;padding:16px">
        Drop Discarded Here
      </div>
      <button type="submit">Submit</button>
    </form>
    <script>
      const discard = document.getElementById('discard-zone');
      discard.addEventListener('dragover', (event) => event.preventDefault());
      discard.addEventListener('drop', (event) => {
        event.preventDefault();
        // Unrelated autosave fires while the drop handler discards the PDF.
        void fetch('/inert-dropzone/autosave', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ draft: 'autosave' }),
        });
      });
    </script>`,

  "/submit-guard/apply/1": `<!doctype html>
    <title>Submit Guard</title>
    <h1>Security Engineer</h1>
    <form id="guard-form" method="POST" action="/submit-guard/submit">
      <label for="candidate-name">Full Name</label>
      <input id="candidate-name" name="fullName" type="text" value="Alex Vanguard">
      <input id="native-submit" type="submit" value="Submit">
      <button id="button-submit" type="submit">Submit Application</button>
    </form>
    <closed-submit-host></closed-submit-host>
    <script>
      window.__submitEvents = 0;
      document.getElementById('guard-form').addEventListener('submit', (event) => {
        event.preventDefault();
        window.__submitEvents += 1;
        void fetch('/submit-guard/submit', { method: 'POST', body: 'submitted' });
      });
      customElements.define('closed-submit-host', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'closed' });
          root.innerHTML =
            '<form id="closed-form">' +
              '<input id="closed-submit" type="submit" value="Submit">' +
            '</form>';
          root.getElementById('closed-form').addEventListener('submit', (event) => {
            event.preventDefault();
            window.__submitEvents += 1;
            void fetch('/submit-guard/submit', { method: 'POST', body: 'closed-submitted' });
          });
        }
      });
    </script>`,
};

beforeAll(async () => {
  server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (
        req.method === "POST" &&
        (url.pathname === "/deferred-dropzone/child/attachments" ||
          url.pathname === "/attachment/resume")
      ) {
        const chunks: Buffer[] = [];
        for await (const chunk of req as AsyncIterable<Uint8Array>) {
          chunks.push(Buffer.from(chunk));
        }
        const form = await new Request("http://replica/", {
          method: "POST",
          headers: { "content-type": req.headers["content-type"] ?? "" },
          body: Buffer.concat(chunks),
        }).formData();
        const uploaded = form.get("file");
        if (uploaded instanceof File) {
          const buf = Buffer.from(await uploaded.arrayBuffer());
          submittedAttachments.push({
            fileName: uploaded.name,
            size: uploaded.size,
            sha256: createHash("sha256").update(buf).digest("hex"),
          });
        }
        if (url.pathname === "/attachment/resume") {
          res.setHeader("content-type", "application/json");
          if (url.search === "?rejected") {
            res.statusCode = 422;
            res.end(JSON.stringify({ error: "Upload failed" }));
          } else {
            res.end(
              JSON.stringify({
                fileId: "synthetic-resume-123",
                fileName: resumeFile.name,
              }),
            );
          }
          return;
        }
        res.statusCode = 201;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: "att-1" }));
        return;
      }
      if (
        req.method === "POST" &&
        url.pathname === "/inert-dropzone/autosave"
      ) {
        autosavePostCount += 1;
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/submit-guard/submit") {
        submitGuardPostCount += 1;
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ submitted: true }));
        return;
      }
      const html = pages[url.pathname];
      if (!html) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(html);
    })();
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Replica server did not bind a port.");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

function buildAgentConfig(
  pageUrl: string,
  session: ReturnType<typeof createPlaywrightApplyPageSession>,
  overrides: Partial<ApplyAgentConfig> = {},
): ApplyAgentConfig {
  return {
    hands: createApplyPageHands(session),
    authority: {
      mode: "prepare_only",
      submitAuthorized: false,
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
      allowedOrigins: [origin],
    },
    sources: {
      profile: CandidateProfileSchema.parse({
        id: "synthetic-dropzone-candidate",
        fullName: "Alex Vanguard",
        email: "alex.vanguard@example.test",
        yearsExperience: 6,
        baseResume: {
          id: "synthetic-base",
          fileName: resumeFile.name,
          uploadedAt: "2026-12-01T00:00:00.000Z",
          textContent: "Alex Vanguard — Software Engineer",
          textUpdatedAt: "2026-12-01T00:00:00.000Z",
          extractionStatus: "ready",
        },
      }),
      resumeText: null,
      posting: {
        title: "Software Engineer",
        company: "Synthetic Corp",
        location: "Remote",
        description: "Synthetic dropzone regression fixture.",
      },
      reusableAnswers: [],
      documents: [
        {
          id: "document_resume_synthetic",
          kind: "resume",
          label: "Tailored resume",
          fileName: resumeFile.name,
          mimeType: resumeFile.mimeType,
          loadBytes: () => Promise.resolve(resumeFile.bytes),
        },
      ],
    },
    application: {
      jobId: "synthetic-dropzone-job",
      applicationId: "synthetic-dropzone-app",
      startingUrl: pageUrl,
    },
    siteLabel: "Synthetic Corp",
    ...overrides,
  };
}

function scriptedModel(
  steps: Array<{ name: string; args: Record<string, unknown> }>,
): { client: LLMClient; prompts: string[] } {
  const prompts: string[] = [];
  let index = 0;
  const client: LLMClient = {
    chatWithTools: (messages) => {
      prompts.push(JSON.stringify(messages));
      const step = steps[index++] ?? {
        name: "finish",
        args: { reason: "Finished replica check." },
      };
      return Promise.resolve({
        toolCalls: [
          {
            id: `call-${index}`,
            type: "function",
            function: {
              name: step.name,
              arguments: JSON.stringify(step.args),
            },
          },
        ],
      });
    },
  };
  return { client, prompts };
}

async function openReplica(
  path: string,
  options?: { authorizeSubmit?: boolean },
) {
  const context = await browser!.newContext();
  const page = await context.newPage();
  const url = `${origin}${path}`;
  if (!options?.authorizeSubmit) {
    await ensurePrepareOnlyMutationGuard(page, false);
    allowPrepareOnlyRunNavigation(page, url);
  }
  await page.goto(url);
  const session = createPlaywrightApplyPageSession({ page });
  if (!options?.authorizeSubmit) {
    await session.installPrepareOnlyGuard({
      intermediateMutationsAuthorized: false,
      attachmentUploadsAuthorized: true,
      allowedOrigins: [origin],
    });
  }
  return { context, page, session, url };
}

test.each([
  ["accepted", "posting-1", "No", "file_uploaded"],
  ["rejected", "posting-1", "No", "upload_unconfirmed"],
  ["other", "posting-2", "Yes", "upload_unconfirmed"],
])(
  "screening records shadow radio answers and only the same posting's accepted resume (%s)",
  async (scenario, posting, answerValue, mode) => {
    const start = "/company/demo/publication/posting-1";
    const { context, page, session, url } = await openReplica(
      start + "?" + scenario,
      { authorizeSubmit: true },
    );
    try {
      const progress: ApplicationAttemptProgress[] = [];
      const snapshots: Parameters<
        NonNullable<ApplyAgentConfig["submitApplication"]>
      >[1][] = [];
      const documentId = "document_resume_synthetic";
      const before = submittedAttachments.length;
      const observations: Awaited<ReturnType<typeof session.readPage>>[] = [];
      const screeningUrl =
        origin + "/company/demo/publication/" + posting + "/screening";
      const { client } = scriptedModel([
        { name: "upload", args: { ref: "c0", documentId } },
        { name: "click", args: { ref: "a0" } },
        { name: "submit_application", args: { ref: "a1" } },
      ]);
      const config = buildAgentConfig(url, session, {
        intermediateWritesAuthorized: true,
        saveAttemptProgress: (entry) => progress.push(entry),
        submitApplication: async ({ actionRef }, snapshot) => {
          snapshots.push(snapshot);
          observations.push(await session.readPage());
          await session.clickElement(actionRef, { applicationSend: true });
          return {
            sendCallId: "screening",
            outcome: "submitted",
            content: "Submitted",
          };
        },
      });
      config.authority.mode = "autonomous_submit";
      config.authority.submitAuthorized = true;
      const result = await runApplyAgent(config, client);
      expect(submittedAttachments.slice(before)).toEqual([
        {
          fileName: resumeFile.name,
          size: syntheticPdfBytes.length,
          sha256: syntheticPdfSha,
        },
      ]);
      expect(snapshots).toHaveLength(1);
      expect(observations).toMatchObject([
        {
          url: screeningUrl,
          uploads: [
            {
              fileName: resumeFile.name,
              network: scenario === "rejected" ? "rejected" : "accepted",
            },
          ],
        },
      ]);
      expect(result.outcome).toBe("submitted");
      expect(await page.locator("body").innerText()).toBe("Submitted");
      for (const review of [snapshots[0]!.review, result]) {
        expect(review.reviewFilled).toMatchObject([
          {
            label: "Can you relocate?",
            answer: { value: answerValue, sourceKind: "observed" },
          },
          {
            label: "Do you need sponsorship?",
            answer: { value: answerValue, sourceKind: "observed" },
          },
        ]);
        expect(review.reviewAttachments).toMatchObject(
          mode === "file_uploaded"
            ? [
                {
                  fileName: resumeFile.name,
                  documentId,
                  savedSha256: syntheticPdfSha,
                },
              ]
            : [],
        );
        expect(review.attachmentReceipt?.mode).toBe(mode);
      }
      expect(progress.at(-1)).toMatchObject({
        pageUrl: screeningUrl,
        filledValues: [
          { field: "Can you relocate?", value: answerValue },
          { field: "Do you need sponsorship?", value: answerValue },
        ],
        uploadedFiles:
          mode === "file_uploaded"
            ? [{ documentId, pageUrl: origin + start }]
            : [],
      });
    } finally {
      await context.close();
    }
  },
);

test("deferred custom dropzone unmounts input on upload, evicts in-run on Remove, and posts exact PDF bytes on Submit", async () => {
  // Part 1: upload -> in-run Remove -> finish evicts the receipt in the same run.
  const removalRun = await openReplica("/deferred-dropzone/apply/1");
  try {
    const initial = await removalRun.session.readPage();
    const resumeControl = initial.controls.find(
      (control) => control.id === "upload-resume",
    )!;
    expect(resumeControl).toBeDefined();
    const resumeRef = resumeControl.ref ?? `c${resumeControl.index}`;

    const progressLog: ApplicationAttemptProgress[] = [];
    let removeRef = "";
    const prompts: string[] = [];
    let turn = 0;
    const removalClient: LLMClient = {
      chatWithTools: async (messages) => {
        prompts.push(JSON.stringify(messages));
        turn += 1;
        if (turn === 1) {
          return {
            toolCalls: [
              {
                id: "rm-1",
                type: "function",
                function: {
                  name: "upload",
                  arguments: JSON.stringify({
                    ref: resumeRef,
                    documentId: "document_resume_synthetic",
                  }),
                },
              },
            ],
          };
        }
        if (turn === 2) {
          const afterUpload = await removalRun.session.readPage();
          const removeAction = afterUpload.actions.find(
            (action) => action.label === "Remove Resume",
          )!;
          expect(removeAction).toBeDefined();
          removeRef = removeAction.ref ?? `a${removeAction.index}`;
          return {
            toolCalls: [
              {
                id: "rm-2",
                type: "function",
                function: {
                  name: "click",
                  arguments: JSON.stringify({ ref: removeRef }),
                },
              },
            ],
          };
        }
        return {
          toolCalls: [
            {
              id: "rm-3",
              type: "function",
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  reason: "Removed attached resume.",
                }),
              },
            },
          ],
        };
      },
    };

    const removedResult = await runApplyAgent(
      buildAgentConfig(removalRun.url, removalRun.session, {
        saveAttemptProgress: (progress) => progressLog.push(progress),
      }),
      removalClient,
    );

    expect(prompts[0]).toContain("Uploaded files recorded: none.");
    expect(prompts[0]).toContain(`${resumeRef} (Upload Resume)`);
    expect(prompts[1]).toContain(
      `Attached ${resumeFile.name} to Upload Resume.`,
    );
    expect(prompts[1]).toContain(
      `Uploaded files recorded: ${resumeFile.name} (Upload Resume).`,
    );
    expect(prompts[2]).toContain("Uploaded files recorded: none.");
    expect(removedResult.reviewAttachments).toEqual([]);
    expect(progressLog.at(-1)?.uploadedFiles ?? []).toEqual([]);
  } finally {
    await removalRun.context.close();
  }

  // Part 2: upload -> fill -> Submit posts exact deferred PDF bytes to loopback server.
  submittedAttachments.length = 0;
  const submitRun = await openReplica("/deferred-dropzone/apply/1", {
    authorizeSubmit: true,
  });
  try {
    const initial = await submitRun.session.readPage();
    const resumeRef =
      initial.controls.find((control) => control.id === "upload-resume")?.ref ??
      "c1";
    const nameRef =
      initial.controls.find((control) => control.id === "full-name")?.ref ??
      "c3";
    const submitRef =
      initial.actions.find((action) => action.label === "Submit")?.ref ?? "a0";

    const { client, prompts } = scriptedModel([
      {
        name: "upload",
        args: { ref: resumeRef, documentId: "document_resume_synthetic" },
      },
      { name: "type", args: { ref: nameRef, text: "Alex Vanguard" } },
      { name: "submit_application", args: { ref: submitRef } },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "send-deferred-1",
          outcome: "confirmed",
          evidence: "Application submitted",
        },
      },
      {
        name: "finish",
        args: { reason: "Submitted with deferred PDF." },
      },
    ]);

    const result = await runApplyAgent(
      buildAgentConfig(submitRun.url, submitRun.session, {
        authority: {
          mode: "autonomous_submit",
          submitAuthorized: true,
          preApprovedAttestationKinds: [],
          salaryDisclosure: "pause_for_user",
          allowedOrigins: [origin],
        },
        submitApplication: async (decision) => {
          const pressed = await submitRun.session.clickElement(
            decision.actionRef,
            { applicationSend: true },
          );
          expect(pressed.ok).toBe(true);
          return {
            sendCallId: "send-deferred-1",
            outcome: "submitted",
            content: "Send ledger: sendCallId=send-deferred-1, submitted.",
          };
        },
        recordSendOutcome: (args) =>
          Promise.resolve({
            recorded: true,
            sendCallId: args.sendCallId ?? "send-deferred-1",
            content: `Recorded ${args.outcome}.`,
          }),
      }),
      client,
    );

    expect(prompts[1]).toContain(
      `Uploaded files recorded: ${resumeFile.name} (Upload Resume).`,
    );
    expect(result.outcome).toBe("submitted");
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: resumeFile.name,
        controlLabel: "Upload Resume",
        documentId: "document_resume_synthetic",
        savedSha256: syntheticPdfSha,
      },
    ]);
    expect(submittedAttachments).toEqual([
      {
        fileName: resumeFile.name,
        size: resumeFile.bytes.byteLength,
        sha256: syntheticPdfSha,
      },
    ]);
  } finally {
    await submitRun.context.close();
  }
}, 30_000);

test("an unchanged saved filename cannot confirm a new PDF; the native picker repairs a redrawn field on the same form", async () => {
  const { context, page, session, url } = await openReplica("/repair/apply/1");
  try {
    const initial = await session.readPage();
    const original = initial.controls.find((entry) => entry.id === "resume")!;
    const ref = original.ref ?? `c${original.index}`;
    const config = buildAgentConfig(url, session);
    const views: string[] = [];
    const result = await runApplyAgent(config, {
      chatWithTools: async (messages) => {
        views.push(JSON.stringify(messages));
        const current = (await session.readPage()).controls.find(
          (entry) => entry.id === "resume",
        )!;
        const currentRef = current.ref ?? `c${current.index}`;
        const finish = views.length === 4;
        return {
          toolCalls: [
            {
              id: "repair-" + views.length,
              type: "function",
              function: {
                name: finish ? "finish" : "upload",
                arguments: JSON.stringify(
                  finish
                    ? { reason: "Read the retained file." }
                    : {
                        ref: currentRef,
                        documentId: "document_resume_synthetic",
                        method: views.length === 3 ? "chooser" : "input",
                      },
                ),
              },
            },
          ],
        };
      },
    });
    expect(views).toHaveLength(4);
    expect(views[1]).toContain(`The page replaced ${ref} with`);
    expect(views[1]).toContain("filename was already present");
    expect(views[1]).not.toContain(`Attached ${resumeFile.name} to`);
    expect(views[2]).toContain("Select this document using the file picker");
    expect(views[2]).not.toContain(`Attached ${resumeFile.name} to`);
    expect(views[3]).toContain(
      "native file input holds the file for submission",
    );
    expect(views.join("")).not.toMatch(/nestor-selection-|fakepath/iu);
    expect(result.reviewAttachments).toMatchObject([
      { fileName: resumeFile.name, savedSha256: syntheticPdfSha },
    ]);
    expect(page.url()).toBe(url);
    expect(await page.locator("body").getAttribute("data-changes")).toBe("3");
    expect(await page.locator('[name="first"]').inputValue()).toBe("Unchanged");
    const sentBytes = await page
      .locator("form")
      .evaluate(async (form: HTMLFormElement) => {
        const file = new FormData(form).get("resume") as File;
        return Array.from(new Uint8Array(await file.arrayBuffer()));
      });
    expect(sentBytes).toEqual([...syntheticPdfBytes]);
  } finally {
    await context.close();
  }
}, 30_000);

test("programmatic file-chooser dropzone button with no mounted file input attaches and records PDF", async () => {
  const { context, session, url } = await openReplica(
    "/programmatic-chooser/apply/1",
  );
  try {
    const initial = await session.readPage();
    expect(initial.controls.filter((c) => c.inputType === "file")).toEqual([]);
    const uploadButton = initial.actions.find(
      (action) => action.label === "Upload Resume",
    )!;
    expect(uploadButton).toBeDefined();
    const buttonRef = uploadButton.ref ?? `a${uploadButton.index}`;

    const { client, prompts } = scriptedModel([
      {
        name: "upload",
        args: { ref: buttonRef, documentId: "document_resume_synthetic" },
      },
      {
        name: "finish",
        args: { reason: "Attached via programmatic chooser." },
      },
    ]);

    const result = await runApplyAgent(buildAgentConfig(url, session), client);

    expect(prompts[1]).toContain(
      `Attached ${resumeFile.name} to Upload Resume.`,
    );
    expect(prompts[1]).toContain(
      `Uploaded files recorded: ${resumeFile.name} (Upload Resume).`,
    );
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: resumeFile.name,
        controlLabel: "Upload Resume",
        documentId: "document_resume_synthetic",
        savedSha256: syntheticPdfSha,
      },
    ]);
  } finally {
    await context.close();
  }
}, 30_000);

test("open shadow-DOM dropzone binds synthetic drop and records truncated filename chip", async () => {
  const { context, session, url } = await openReplica(
    "/shadow-dropzone/apply/1",
  );
  try {
    const initial = await session.readPage();
    const shadowFile = initial.controls.find(
      (control) => control.id === "shadow-resume",
    )!;
    expect(shadowFile).toBeDefined();
    expect(shadowFile.upload?.nearby).toContain("Total 0 file selected");
    const fileRef = shadowFile.ref ?? `c${shadowFile.index}`;

    const { client, prompts } = scriptedModel([
      {
        name: "upload",
        args: {
          ref: fileRef,
          documentId: "document_resume_synthetic",
          method: "drop",
        },
      },
      { name: "finish", args: { reason: "Attached via shadow dropzone." } },
    ]);

    const result = await runApplyAgent(buildAgentConfig(url, session), client);

    expect(prompts[1]).toContain(`Attached ${resumeFile.name}`);
    expect(result.reviewAttachments).toMatchObject([
      {
        fileName: resumeFile.name,
        documentId: "document_resume_synthetic",
        savedSha256: syntheticPdfSha,
      },
    ]);
  } finally {
    await context.close();
  }
}, 30_000);

test("inert and discarding dropzones (even with preventDefault + unrelated autosave) return an explicit error and record zero attachments", async () => {
  autosavePostCount = 0;
  const { context, session, url } = await openReplica(
    "/inert-dropzone/apply/1",
    { authorizeSubmit: true },
  );
  try {
    const initial = await session.readPage();
    const brokenZone = initial.clickables.find((entry) =>
      entry.label.includes("Drop Resume Here"),
    )!;
    const discardZone = initial.clickables.find((entry) =>
      entry.label.includes("Drop Discarded Here"),
    )!;
    expect(brokenZone).toBeDefined();
    expect(discardZone).toBeDefined();
    const brokenRef = brokenZone.ref ?? `e${brokenZone.index}`;
    const discardRef = discardZone.ref ?? `e${discardZone.index}`;

    const { client, prompts } = scriptedModel([
      {
        name: "upload",
        args: {
          ref: brokenRef,
          documentId: "document_resume_synthetic",
          method: "drop",
        },
      },
      {
        name: "upload",
        args: {
          ref: discardRef,
          documentId: "document_resume_synthetic",
          method: "drop",
        },
      },
      {
        name: "finish",
        args: { reason: "Dropzones ignored or discarded drop." },
      },
    ]);

    const result = await runApplyAgent(buildAgentConfig(url, session), client);

    expect(prompts[1]).toContain(
      "Dropping the file onto this control did not confirm attachment",
    );
    expect(prompts[2]).toContain(
      "Dropping the file onto this control did not confirm attachment",
    );
    expect(prompts[2]).not.toContain(`Attached ${resumeFile.name}`);
    expect(result.reviewAttachments).toEqual([]);
    expect(autosavePostCount).toBeGreaterThanOrEqual(1);
    const afterPage = await session.readPage();
    expect(afterPage.uploads ?? []).toEqual([]);
  } finally {
    await context.close();
  }
}, 30_000);

test("upload rejects native submit inputs, submit buttons, and closed-shadow submit controls with zero submits and zero POSTs", async () => {
  submitGuardPostCount = 0;
  const { context, page, session, url } = await openReplica(
    "/submit-guard/apply/1",
    { authorizeSubmit: true },
  );
  try {
    const initial = await session.readPage();
    const nativeSubmit = initial.actions.find(
      (action) => action.label === "Submit" && action.submitsForm,
    )!;
    const buttonSubmit = initial.actions.find(
      (action) => action.label === "Submit Application" && action.submitsForm,
    )!;
    const closedSubmit = initial.clickables.find(
      (entry) => entry.ref?.startsWith("s") && entry.label === "Submit",
    )!;
    expect(nativeSubmit).toBeDefined();
    expect(buttonSubmit).toBeDefined();
    expect(closedSubmit).toBeDefined();

    // Direct runtime calls must refuse before any click or drop gesture.
    for (const ref of [
      nativeSubmit.ref!,
      buttonSubmit.ref!,
      closedSubmit.ref!,
    ]) {
      const directResult = await session.uploadFile(ref, {
        ...resumeFile,
        method: "chooser",
      });
      expect(directResult.ok).toBe(false);
    }

    // Policy executor + agent path must also refuse every send control without calling submit.
    const { client, prompts } = scriptedModel([
      {
        name: "upload",
        args: {
          ref: nativeSubmit.ref!,
          documentId: "document_resume_synthetic",
        },
      },
      {
        name: "upload",
        args: {
          ref: buttonSubmit.ref!,
          documentId: "document_resume_synthetic",
        },
      },
      {
        name: "upload",
        args: {
          ref: closedSubmit.ref!,
          documentId: "document_resume_synthetic",
        },
      },
      { name: "finish", args: { reason: "Verified submit controls refused." } },
    ]);
    const result = await runApplyAgent(buildAgentConfig(url, session), client);

    expect(prompts[1]).toContain("cannot be used as a file upload target");
    expect(prompts[2]).toContain("cannot be used as a file upload target");
    expect(prompts[3]).toContain("cannot be used as a file upload target");
    expect(result.reviewAttachments).toEqual([]);
    expect(
      await page.evaluate(
        () => (window as unknown as { __submitEvents?: number }).__submitEvents,
      ),
    ).toBe(0);
    expect(submitGuardPostCount).toBe(0);
  } finally {
    await context.close();
  }
}, 30_000);
