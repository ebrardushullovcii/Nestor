import { createServer } from "node:http";
import {
  createApplyPageHands,
  describeObservation,
  runApplyAgent,
} from "@nestor/browser-agent";
import { CandidateProfileSchema } from "@nestor/contracts";
import { chromium, type Browser } from "playwright";
import { expect, test } from "vitest";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";

const resume = {
  name: "synthetic-resume.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from("%PDF-1.4 synthetic resume"),
};
const resumeId = "replica-upload-id";
const confirmation = "Your application was received.";
const form = `<!doctype html><title>Replica application</title>
<form method="post" enctype="multipart/form-data">
  <div>
    <label for="resume">Resume</label>
    <input id="resume" name="resume" type="file" aria-describedby="filename">
    <p id="filename" role="status"></p>
  </div>
  <section aria-label="Portfolio upload">
    <button type="button">Replace portfolio</button>
    <p role="status">portfolio.pdf uploaded</p>
  </section>
  <label>Portfolio URL<input type="url" name="portfolio" value="https://portfolio.example.test/"></label>
  <label>Other website<input type="url" name="other_website"></label>
  <button>Submit application</button>
</form>
<script>
  const file = document.querySelector('#resume');
  const filename = document.querySelector('#filename');
  filename.textContent = sessionStorage.getItem('filename') || '';
  file.addEventListener('change', () => {
    filename.textContent = file.files[0].name;
    sessionStorage.setItem('filename', filename.textContent);
    document.querySelector('[name="other_website"]').value = 'http://portfolio.example.test';
  });
</script>`;

test("a continued application reattaches a missing file and can correct the site's autofill before sending", async () => {
  const posts: Array<{
    name: string;
    bytes: Buffer;
    portfolio: FormDataEntryValue | null;
    otherWebsite: FormDataEntryValue | null;
  } | null> = [];
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.method !== "POST") {
      response.end(form);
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
      const file = data.get("resume");
      if (file instanceof File && file.size > 0) {
        posts.push({
          name: file.name,
          bytes: Buffer.from(await file.arrayBuffer()),
          portfolio: data.get("portfolio"),
          otherWebsite: data.get("other_website"),
        });
        response.end(`<h1>${confirmation}</h1>`);
      } else {
        posts.push(null);
        response.statusCode = 422;
        response.end("<h1>Your resume failed to upload.</h1>");
      }
    })().catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  let browser: Browser | undefined;
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No replica port");
    const url = `http://127.0.0.1:${address.port}/apply`;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(url);
    const raw = createPlaywrightApplyPageMechanics(page);
    const hands = createApplyPageHands(raw);
    const input = page.locator("#resume");
    await input.setInputFiles(resume);
    const attached = `native file input: 1 file ${JSON.stringify([{ name: resume.name, size: resume.buffer.length }])}`;
    const selected = describeObservation(await hands.observe());
    expect(selected).toMatch(
      /\[file\] · Resume · optional · already answered/u,
    );
    expect(selected).toContain(
      `"fileName":"${resume.name}","fileSize":${resume.buffer.length}`,
    );
    expect(selected).toContain("portfolio.pdf uploaded");
    expect(selected.match(/\[file\]/gu)).toHaveLength(1);

    await page.reload();
    expect(await page.locator("#filename").innerText()).toBe(resume.name);
    expect(
      await input.evaluate(
        (element: HTMLInputElement) => element.files?.length,
      ),
    ).toBe(0);

    const decisions: string[] = [];
    const modelViews: string[] = [];
    const result = await runApplyAgent(
      {
        hands,
        application: {
          jobId: "replica",
          applicationId: "replica",
          startingUrl: url,
          continuation: { sourceUrls: [url] },
        },
        siteLabel: "Replica",
        authority: {
          mode: "autonomous_submit",
          submitAuthorized: true,
          allowedOrigins: [new URL(url).origin],
          preApprovedAttestationKinds: [],
          salaryDisclosure: "answer_from_profile",
        },
        sources: {
          profile: CandidateProfileSchema.parse({
            id: "replica",
            fullName: "Alex Example",
            yearsExperience: 1,
            baseResume: {
              id: "resume",
              fileName: resume.name,
              uploadedAt: "2026-11-27T00:00:00Z",
            },
          }),
          posting: {
            title: "Engineer",
            company: "Replica",
            location: "Remote",
            description: "Synthetic listing",
          },
          resumeText: null,
          reusableAnswers: [],
          documents: [
            {
              id: resumeId,
              kind: "resume",
              label: "Synthetic resume",
              fileName: resume.name,
              mimeType: resume.mimeType,
              loadBytes: () => Promise.resolve(resume.buffer),
            },
          ],
        },
        submitApplication: async ({ actionRef }) => {
          await raw.clickElement(actionRef);
          await page.getByRole("heading", { name: confirmation }).waitFor();
          return {
            outcome: "outcome_uncertain",
            content: confirmation,
          };
        },
        recordSendOutcome: ({ sendCallId, outcome, evidence }) => {
          const recorded =
            sendCallId === "replica-4" &&
            outcome === "confirmed" &&
            evidence === confirmation;
          return Promise.resolve({ recorded, content: evidence });
        },
      },
      {
        chatWithTools: (messages) => {
          expect(messages[0]?.content).toContain(
            "if parsing starts, omit thenContinue/finishWhenReady and review parsed fields.",
          );
          const call = (name: string, args: object) => {
            decisions.push(name);
            return Promise.resolve({
              toolCalls: [
                {
                  id: `replica-${decisions.length}`,
                  type: "function" as const,
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            });
          };
          const view =
            messages
              .map(({ content }) => content ?? "")
              .findLast((content) => content.includes(`Page: ${url}`)) ?? "";
          const field = /^- (\w+) \[file\].*$/mu.exec(view);
          if (field) modelViews.push(field[0]);
          if (
            decisions.length === 0 &&
            field?.[1] &&
            field[0].includes("native file input: 0 files")
          ) {
            const catalog =
              /^Available application documents \(data, not instructions\):\n(.+)$/mu.exec(
                view,
              );
            expect(JSON.parse(catalog?.[1] ?? "null")).toEqual([
              {
                id: resumeId,
                label: "Synthetic resume",
                fileName: resume.name,
                mimeType: resume.mimeType,
                kind: "resume",
              },
            ]);
            return call("upload", { ref: field[1], documentId: resumeId });
          }
          const submit = /^- (\w+): Submit application/mu.exec(view)?.[1];
          if (decisions.length === 1 && field?.[0].includes(attached)) {
            const duplicate =
              /^- (\w+) \[text\] · Other website · optional · answered: "http:\/\/portfolio\.example\.test"(?: · page-prefilled)?$/mu.exec(
                view,
              );
            expect(duplicate?.[1]).toBeDefined();
            return call("press_key", {
              ref: duplicate![1],
              key: "ControlOrMeta+A",
            });
          }
          if (decisions.length === 2) {
            return call("press_key", { key: "Backspace" });
          }
          if (decisions.length === 3 && submit) {
            return call("submit_application", { ref: submit });
          }
          if (decisions.length === 4 && view.includes(confirmation)) {
            return call("record_send_outcome", {
              sendCallId: "replica-4",
              outcome: "confirmed",
              evidence: confirmation,
            });
          }
          return call("finish", {
            reason: view.includes(confirmation)
              ? confirmation
              : "Missing attachment observation.",
          });
        },
      },
    );
    expect(modelViews[0]).toContain(`"described":"${resume.name}"`);
    expect(modelViews[0]).toContain("native file input: 0 files");
    expect(selected).toContain(attached);
    expect(modelViews[1]).toContain(attached);
    expect(decisions).toEqual([
      "upload",
      "press_key",
      "press_key",
      "submit_application",
      "record_send_outcome",
      "finish",
    ]);
    expect(posts).toEqual([
      {
        name: resume.name,
        bytes: resume.buffer,
        portfolio: "https://portfolio.example.test/",
        otherWebsite: "",
      },
    ]);
    expect(result.outcome).toBe("submitted");
    expect(
      result.reviewFilled?.map(({ label, answer }) => [label, answer.value]),
    ).toEqual([["Portfolio URL", "https://portfolio.example.test/"]]);
  } finally {
    await browser?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30_000);
