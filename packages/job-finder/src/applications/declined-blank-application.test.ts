import type { ApplyPageSession } from "@nestor/contracts";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  runAgentApplicationPreparation,
  type ApplyPreparationInput,
} from "../applying/preparation/agent-application-preparation";
import { createSeed } from "../test-fixtures";

const PAGE_URL = "https://careers.example.test/jobs/jane/apply";
const cleanups: string[] = [];

afterEach(async () => {
  for (const dir of cleanups.splice(0))
    await rm(dir, { recursive: true, force: true });
});

async function makeExecutionInput(
  mode: "confirm_before_submit" | "autonomous_submit",
): Promise<ApplyPreparationInput> {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-declined-blank-"));
  cleanups.push(dir);
  const filePath = path.join(dir, "resume.pdf");
  const bytes = Buffer.from("%PDF-1.4\n%synthetic\n");
  await writeFile(filePath, bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const seed = createSeed();
  const job = {
    ...seed.savedJobs[0]!,
    applicationUrl: PAGE_URL,
    canonicalUrl: PAGE_URL,
  };
  return {
    job,
    profile: seed.profile,
    settings: seed.settings,
    resumeArtifact: {
      id: "resume_1",
      jobId: job.id,
      source: "original_upload",
      sourceDocumentId: seed.profile.baseResume.id,
      exportArtifactId: null,
      fileName: "resume.pdf",
      filePath,
      sha256,
      approvedAt: new Date().toISOString(),
    },
    mode: "prepare_only",
    applyAutomationMode: mode,
    submitAuthorized: mode === "autonomous_submit",
    applicationPageBindingKey: "declined_blank_test",
    restorableByRefill: true,
    idempotencyKey: "declined_blank_test",
  };
}

function sessionWithEmptyForm(): ApplyPageSession {
  const bodyText = "This position requires legal residence in Canada.";
  const page = {
    url: PAGE_URL,
    title: "Apply - Jane",
    bodyText,
    controls: [
      {
        index: 0,
        tagName: "input",
        inputType: "text",
        role: "",
        label: "Full Name",
        groupLabel: "",
        placeholder: "",
        autocomplete: "",
        name: "full_name",
        id: "full_name",
        required: true,
        disabled: false,
        readOnly: false,
        visible: true,
        value: "",
        checked: false,
        multiple: false,
        options: [],
        selectedOptionLabel: "",
        invalid: false,
        validationMessage: "",
      },
    ],
    actions: [
      {
        index: 0,
        label: "Submit Application",
        visible: true,
        disabled: false,
      },
    ],
    links: [],
    headings: [{ level: 1, text: "Apply for Role" }],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
  };
  return {
    readPage: () => Promise.resolve(page),
    navigate: () => Promise.resolve({ ok: true, url: PAGE_URL }),
    clickElement: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    pressKey: (_ref, key) => Promise.resolve({ ok: true, observedValue: key }),
    scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
    wait: () => Promise.resolve(),
    goBack: () => Promise.resolve({ ok: true, url: PAGE_URL }),
    readText: () => Promise.resolve(bodyText),
    fillText: (_ref, value) =>
      Promise.resolve({ ok: true, observedValue: value }),
    chooseOption: (_ref, option) =>
      Promise.resolve({ ok: true, observedValue: option }),
    setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
    uploadFile: (_ref, file) =>
      Promise.resolve({ ok: true, observedValue: file.name }),
    clickAction: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
    followLink: () => Promise.resolve({ ok: true, url: PAGE_URL }),
    installPrepareOnlyGuard: () => Promise.resolve(),
    readBlockedAttempt: () => Promise.resolve(null),
    registerPreparedValue: () => Promise.resolve(),
    openIntermediateWriteWindow: () => Promise.resolve(),
    closeIntermediateWriteWindow: () => Promise.resolve(),
    closeUploadWindow: () => Promise.resolve(),
    clickAuthorizedFormAction: () =>
      Promise.resolve({ ok: true, observedValue: "clicked" }),
    readIntermediateWriteCount: () => 0,
    checkServiceWorker: () => Promise.resolve(null),
  };
}

test.each(["autonomous_submit", "confirm_before_submit"] as const)(
  "deliberately declined blank application in %s never returns state='ready'",
  async (mode) => {
    const executionInput = await makeExecutionInput(mode);
    const reason =
      "Did not apply: employer page explicitly requires Canadian residence, which conflicts with the applicant's location.";
    let calls = 0;
    const result = await runAgentApplicationPreparation({
      session: sessionWithEmptyForm(),
      executionInput,
      llmClient: {
        chatWithTools: (_messages, tools) => {
          if (tools[0]?.function.name === "match_application_answer") {
            return Promise.resolve({
              toolCalls: [
                {
                  id: "no_match",
                  type: "function" as const,
                  function: {
                    name: "match_application_answer",
                    arguments: JSON.stringify({
                      sourceId: null,
                      answer: null,
                    }),
                  },
                },
              ],
            });
          }
          calls += 1;
          if (calls > 5) throw new Error("Unexpected extra model turns");
          return Promise.resolve({
            toolCalls: [
              {
                id: `call_finish_${calls}`,
                type: "function" as const,
                function: {
                  name: "finish",
                  arguments: JSON.stringify({
                    reason,
                    employerPageLocation: {
                      pageUrl: PAGE_URL,
                      quote:
                        "This position requires legal residence in Canada.",
                    },
                  }),
                },
              },
            ],
          });
        },
      },
      startedAt: "2026-11-08T10:00:00.000Z",
      siteLabel: "Jane",
      now: () => new Date("2026-11-08T10:01:00.000Z"),
    });

    expect(result.state).toBe("cancelled");
    expect(result.detail).toBe(reason);
    expect(result.questions).toEqual([]);
    expect(result.blocker).toBeNull();
    expect(result.nextActionLabel).toBe("Not sent");
  },
);

test("explicit finish(outcome='declined') never returns state='ready' even after partial fills", async () => {
  const executionInput = await makeExecutionInput("autonomous_submit");
  const reason =
    "Declined after step 1: employer requires mandatory Thai fluency.";
  let calls = 0;
  let typed = "";
  const baseSession = sessionWithEmptyForm();
  const session: ApplyPageSession = {
    ...baseSession,
    readPage: async () => {
      const page = await baseSession.readPage();
      return {
        ...page,
        controls: page.controls.map((control) => ({
          ...control,
          value: typed,
        })),
      };
    },
    fillText: (_ref, value) => {
      typed = value;
      return Promise.resolve({ ok: true, observedValue: value });
    },
  };
  const result = await runAgentApplicationPreparation({
    session,
    executionInput,
    llmClient: {
      chatWithTools: () => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            toolCalls: [
              {
                id: "call_type_1",
                type: "function" as const,
                function: {
                  name: "type",
                  arguments: JSON.stringify({
                    ref: "c0",
                    text: "Alex Rivera",
                  }),
                },
              },
            ],
          });
        }
        return Promise.resolve({
          toolCalls: [
            {
              id: `call_decline_${calls}`,
              type: "function" as const,
              function: {
                name: "finish",
                arguments: JSON.stringify({
                  outcome: "declined",
                  reason,
                }),
              },
            },
          ],
        });
      },
    },
    startedAt: "2026-11-08T10:00:00.000Z",
    siteLabel: "Amity",
    now: () => new Date("2026-11-08T10:01:00.000Z"),
  });

  expect(result.state).toBe("cancelled");
  expect(result.detail).toBe(reason);
  expect(result.nextActionLabel).toBe("Not sent");
});
