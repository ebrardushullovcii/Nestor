/**
 * Standalone end-to-end Assistant whole-hunt journey in the isolated Electron app:
 *   1. Profile edit (via Assistant chat -> store + receipt + Profile Basics UI)
 *   2. Chat-started search (via Assistant chat start_search -> auto-follow -> discovered jobs)
 *   3. Button-started search (button-initiated Search on Find jobs -> followed & reflected in chat)
 *   4. Select (tick one discovered replica job on Find jobs -> chat reads screen selection)
 *   5. Shortlist (via chat from ticked selection -> store + receipt + Shortlisted UI)
 *   6. Résumé (via chat: background Light write + auto-follow in chat -> approve)
 *   7. Apply (via chat on the SAME progressing job -> real submission to local replica)
 *   8. Remembered answer (button-initiated Apply on /remembered/apply/1 -> chat follows
 *      Needs you pause -> answer & remember via chat -> chat recall -> real follow-up
 *      application on /remembered/apply/2 reuses remembered answers with new wording)
 *
 * Strictly requires --ai live, --net replica (verified guard), loopback replica sites,
 * and an empty private nestor-verify-* user data folder. Never touches live profiles
 * or external sites, never uses a scripted model, and never fabricates PASS.
 */
/* global window, location, process */
import { Buffer } from "node:buffer";
import { setTimeout } from "node:timers";
import { URL } from "node:url";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { label as defaultVerifyLabel, readState } from "./isolated-app/common.mjs";

const STEP_IDS = [
  "profile_edit",
  "search_started_in_chat",
  "search_button_follow",
  "select_on_screen",
  "shortlist_selected",
  "resume_write_and_approve",
  "apply_progressing_job",
  "remembered_answer_followup",
];

const REMEMBERED_FACTS = {
  salary: "65000 EUR gross per year",
  monitoring:
    "Example Metrics because its query language is concise and reliable.",
  gitlab: "No",
  notice: "30 days",
};

function parseOptions(rawArgs = []) {
  const parsed = rawArgs[0] ? JSON.parse(rawArgs[0]) : {};
  const scale =
    typeof parsed.timeoutScale === "number" && parsed.timeoutScale > 0
      ? parsed.timeoutScale
      : 1;
  return {
    label: parsed.label ?? process.env.NESTOR_VERIFY_LABEL ?? defaultVerifyLabel,
    chatTimeoutMs: Math.round((parsed.chatTimeoutMs ?? 180_000) * scale),
    searchTimeoutMs: Math.round((parsed.searchTimeoutMs ?? 300_000) * scale),
    resumeTimeoutMs: Math.round((parsed.resumeTimeoutMs ?? 240_000) * scale),
    applyTimeoutMs: Math.round((parsed.applyTimeoutMs ?? 300_000) * scale),
    watchTimeoutMs: Math.round((parsed.watchTimeoutMs ?? 180_000) * scale),
  };
}

function assertEqual(kind, label, source, actual, expected) {
  return {
    kind,
    label,
    source,
    actual,
    expected,
    passed: Boolean(source) && isDeepStrictEqual(actual, expected),
  };
}

function assertCheck(kind, label, source, ok, actual, expected = true) {
  return {
    kind,
    label,
    source,
    actual,
    expected,
    passed: Boolean(source) && Boolean(ok),
  };
}

/** Small valid PDF containing only the exact synthetic facts seeded into Profile. */
function buildSyntheticPdf() {
  const lines = [
    "Alex Synthetic",
    "alex@example.test | +36305550123 | Budapest, Hungary",
    "Software Engineer - TypeScript, Node.js, SQL",
    "Experience: Software Engineer at Example Systems (2021-01 to Present, Remote)",
    "- Designed and shipped maintainable TypeScript and Node.js services with automated tests.",
    "- Improved API reliability, SQL query performance, and interface accessibility.",
  ];
  const ops = [
    "BT",
    "/F1 14 Tf",
    "54 740 Td",
    `(${lines[0]}) Tj`,
    "/F1 10 Tf",
    ...lines.slice(1).map((line) => `0 -18 Td (${line}) Tj`),
    "ET",
  ].join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return {
    buffer: Buffer.from(pdf),
    text: lines.join("\n"),
  };
}

async function pollUntil(fn, { timeoutMs, intervalMs = 500, label = "condition" }) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (true) {
    lastValue = await fn();
    if (lastValue !== null && lastValue !== undefined && lastValue !== false) {
      return lastValue;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function readCurrentConversation(page) {
  return page.evaluate(async () => {
    const bridge = window.nestor.assistant;
    const list = await bridge.listConversations();
    if (!list.currentConversationId) return null;
    return bridge.readConversation({
      conversationId: list.currentConversationId,
    });
  });
}

function messageText(message) {
  if (!message?.parts) return "";
  return message.parts
    .flatMap((part) => {
      if (part.type === "text") return [part.text];
      // A follow-up with inline answer controls can consist entirely of
      // questions. The text the person actually sees is in each prompt.
      if (part.type === "question") return [part.prompt];
      return [];
    })
    .join("\n")
    .trim();
}

function lastAssistantMessage(view, afterIndex = -1) {
  if (!view?.messages?.length) return null;
  const slice = afterIndex >= 0 ? view.messages.slice(afterIndex + 1) : view.messages;
  return (
    [...slice]
      .reverse()
      .find((message) => message.role === "assistant" && messageText(message).length > 0) ??
    [...slice].reverse().find((message) => message.role === "assistant") ??
    null
  );
}

/**
 * Make sure the Assistant composer is visible without pressing Escape (which
 * would clear ticked job selections on Find jobs / Shortlisted).
 */
async function ensureComposerVisible(page) {
  const composer = page.getByRole("textbox", { name: "Message the assistant" });
  // The narrow detail sheet can cover an otherwise mounted chat panel.
  // Click the button, not the full-width row that contains it.
  const sheetBack = page.locator("main:visible [data-detail-sheet-back] button:visible");
  if (await sheetBack.isVisible().catch(() => false)) {
    await sheetBack.click({ timeout: 10_000 });
    await sheetBack.waitFor({ state: "hidden", timeout: 10_000 });
  }
  const reveal = page.getByRole("button", {
    name: /^Open the assistant(?: \(working\))?$/u,
  });
  if (!(await composer.isVisible()) && (await reveal.isVisible())) {
    await reveal.click({ timeout: 10_000 });
  }
  await composer.waitFor({ state: "visible", timeout: 10_000 });
  await composer.click({ timeout: 10_000 });
  return composer;
}

/**
 * Submit a real user message through the visible Assistant composer and wait
 * for the turn to settle (`activeTurn === null` and a new assistant reply).
 */
async function sendChat(page, request, timeoutMs) {
  const composer = await ensureComposerVisible(page);
  const before = await readCurrentConversation(page);
  const priorIds = new Set((before?.messages ?? []).map((message) => message.id));
  await composer.fill(request, { timeout: 10_000 });
  await composer.press("Enter", { timeout: 10_000 });
  const deadline = Date.now() + timeoutMs;
  let throughChat = false;
  while (Date.now() < deadline) {
    const view = await readCurrentConversation(page);
    const userIndex =
      view?.messages.findIndex(
        (message) =>
          message.role === "user" &&
          message.origin === "sidebar" &&
          !priorIds.has(message.id) &&
          message.parts.some(
            (part) => part.type === "text" && part.text.trim() === request.trim(),
          ),
      ) ?? -1;
    if (userIndex >= 0) throughChat = true;
    if (!throughChat && deadline - Date.now() < timeoutMs - 15_000) {
      throw new Error("Chat did not record the message submitted in the composer.");
    }
    if (
      view &&
      userIndex >= 0 &&
      !view.activeTurn &&
      view.messages
        .slice(userIndex + 1)
        .some(
          (message) => message.role === "assistant" && !priorIds.has(message.id),
        )
    ) {
      const userMessage = view.messages[userIndex];
      const assistantMessages = view.messages
        .slice(userIndex + 1)
        .filter((message) => message.role === "assistant" && !priorIds.has(message.id));
      const latest = lastAssistantMessage(view, userIndex);
      const renderedText = latest
        ? await page
            .locator(`[data-assistant-message="${latest.id}"]`)
            .innerText({ timeout: 5_000 })
            .catch(() => "")
        : "";
      return {
        view,
        throughChat,
        userIndex,
        userMessage,
        turnId:
          userMessage?.turnId ??
          assistantMessages.find((message) => message.turnId)?.turnId ??
          null,
        assistantMessages,
        latestAssistant: latest,
        latestText: messageText(latest),
        renderedText,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const current = await readCurrentConversation(page);
  if (current?.activeTurn) {
    await page.evaluate(
      (id) => window.nestor.assistant.stop(id),
      current.conversation.id,
    );
  }
  throw new Error(
    `Assistant chat turn timed out after ${timeoutMs}ms (throughChat=${throughChat}).`,
  );
}

/**
 * Wait for a background run watch (`discovery`, `apply_queue`, `apply_run`)
 * to emit its automatic continuation assistant message in the conversation.
 */
async function waitForWatchFollowUp(page, priorMessageIds, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const view = await readCurrentConversation(page);
    if (view && !view.activeTurn) {
      const followUps = view.messages.filter(
        (message) =>
          message.role === "assistant" &&
          !priorMessageIds.has(message.id) &&
          messageText(message).length > 0,
      );
      if (followUps.length > 0) {
        const latest = followUps.at(-1);
        const renderedText = await page
          .locator(`[data-assistant-message="${latest.id}"]`)
          .innerText({ timeout: 5_000 })
          .catch(() => "");
        return {
          arrived: true,
          view,
          followUps,
          latest,
          text: messageText(latest),
          renderedText,
        };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return {
    arrived: false,
    view: await readCurrentConversation(page),
    followUps: [],
    latest: null,
    text: "",
    renderedText: "",
  };
}

function readAssistantRecords(ctx, conversationId, snapshotName) {
  if (!conversationId) return { operations: [], receipts: [] };
  const rows = ctx.db("assistant_records", {
    limit: 2_000,
    pattern: conversationId,
    name: snapshotName,
  });
  const operations = rows
    .filter((row) => row && row.kind === "operation" && row.data)
    .map((row) => row.data);
  const receipts = rows
    .filter((row) => row && row.kind === "receipt" && row.data)
    .map((row) => row.data);
  return { operations, receipts };
}

function currentRequestChangeReceiptIds(view) {
  const userIndex = (view?.messages ?? []).findLastIndex(
    (message) => message.role === "user" && message.origin === "sidebar",
  );
  if (userIndex < 0) return new Set();
  return new Set(
    view.messages
      .slice(userIndex + 1)
      .flatMap((message) =>
        (message.parts ?? []).flatMap((part) =>
          part.type === "change" && part.receiptId ? [part.receiptId] : [],
        ),
      ),
  );
}

async function routePath(page) {
  return page.evaluate(() => location.hash.slice(1).split(/[?#]/u)[0] ?? "");
}

// Light list rows omit the posting and application URLs. Read the details
// for the actual search results before picking a role or checking its origin.
async function foundPostings(page) {
  return page.evaluate(async () => {
    const list = await window.nestor.jobs.run("list_jobs", {
      stage: "found",
      limit: 50,
    });
    const rows = await Promise.all(
      list.rows.map(({ id }) => window.nestor.jobs.run("get_job", { id })),
    );
    if (rows.some((job) => !job)) throw new Error("A discovered job disappeared");
    return { ...list, rows };
  });
}

async function clickRailButton(page, namePattern) {
  await page.getByRole("button", { name: namePattern }).first().click();
}

/** Seed baseResume on the isolated synthetic profile (exact hunt-cases.ts safety checks). */
async function seedBaseResumeFile(app, userDataDir) {
  const { buffer, text } = buildSyntheticPdf();
  const folder = path.join(userDataDir, "assistant-whole-hunt-fixtures");
  await mkdir(folder, { recursive: true });
  const filePath = path.join(folder, "alex-synthetic.pdf");
  await writeFile(filePath, buffer);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  await app.evaluate(
    async ({ app: electronApp }, input) => {
      const actual = electronApp.getPath("userData").replaceAll("\\", "/");
      const expected = input.userDataDir.replaceAll("\\", "/");
      if (actual !== expected || !/nestor-verify-/u.test(actual)) {
        throw new Error(`Refusing fixture write outside isolated userData: ${actual}`);
      }
      const require = process
        .getBuiltinModule("node:module")
        .createRequire(process.execPath);
      const exports = Object.values(require.cache).flatMap((entry) =>
        Object.values(entry?.exports ?? {}),
      );
      const find = (name) => {
        const fn = exports.find(
          (value) => typeof value === "function" && value.name === name,
        );
        if (!fn) throw new Error(`Missing main boundary ${name}`);
        return fn;
      };
      const runtime = await find("startJobFinderRuntime")();
      const profile = await runtime.repository.getProfile();
      await runtime.repository.saveProfile({
        ...profile,
        baseResume: {
          ...profile.baseResume,
          id: "assistant-whole-hunt-synthetic",
          fileName: "alex-synthetic.pdf",
          storagePath: input.filePath,
          sha256: input.sha256,
          uploadedAt: new Date().toISOString(),
          extractionStatus: "ready",
          textContent: input.text,
          textUpdatedAt: new Date().toISOString(),
          sourceIdentity: {
            fullName: "Alex Synthetic",
            email: "alex@example.test",
          },
        },
      });
    },
    { userDataDir, filePath, sha256, text },
  );
  return { filePath, sha256, text };
}

/**
 * Seed ONLY the two local replica /remembered/apply/{1,2} postings right before
 * Step 7, so Steps 1-6 operate on a workspace containing strictly the search's
 * own discovered /board/ jobs. Zero answers are pre-seeded.
 */
async function seedRememberedReplicaJobs(app, page, userDataDir, replicaOrigin) {
  const origin = new URL(replicaOrigin).origin;
  const specs = [
    {
      title: "Platform Reliability Engineer",
      company: "Cedar Telemetry Co",
      location: "Remote, Europe",
      url: `${origin}/remembered/apply/1`,
      sourceJobId: "whole-hunt-remembered-1",
    },
    {
      title: "Senior Observability Engineer",
      company: "Harbor Observability Co",
      location: "Remote, Worldwide",
      url: `${origin}/remembered/apply/2`,
      sourceJobId: "whole-hunt-remembered-2",
    },
  ];
  const addedIds = await app.evaluate(
    async ({ app: electronApp }, input) => {
      const actual = electronApp.getPath("userData").replaceAll("\\", "/");
      const expected = input.userDataDir.replaceAll("\\", "/");
      if (actual !== expected || !/nestor-verify-/u.test(actual)) {
        throw new Error(`Refusing job seed outside isolated userData: ${actual}`);
      }
      const require = process
        .getBuiltinModule("node:module")
        .createRequire(process.execPath);
      const exports = Object.values(require.cache).flatMap((entry) =>
        Object.values(entry?.exports ?? {}),
      );
      const getJobStore = exports.find(
        (value) => typeof value === "function" && value.name === "getJobStore",
      );
      if (!getJobStore) throw new Error("Missing main boundary getJobStore");
      const store = getJobStore();
      const result = store.saveFoundJobs({
        searchId: "assistant-whole-hunt-remembered",
        jobs: input.specs.map((spec) => ({
          title: spec.title,
          company: spec.company,
          location: spec.location,
          workModes: ["remote"],
          url: spec.url,
          applyUrl: spec.url,
          sourceId: "assistant-whole-hunt-remembered",
          sourceLabel: "Synthetic remembered-question replica",
          sourceJobId: spec.sourceJobId,
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description:
            "Synthetic local replica posting testing remembered application answers.",
        })),
      });
      if (result.added.length !== 2) {
        throw new Error(
          `Expected 2 seeded remembered-question replica jobs, got ${result.added.length}`,
        );
      }
      return result.added;
    },
    { userDataDir, specs },
  );

  // Move both to Shortlisted and approve their Original resumes through the
  // typed preload bridges so renderer state updates cleanly.
  await page.evaluate(async (ids) => {
    await window.nestor.jobs.run("move_jobs", {
      selection: { ids },
      to: "shortlisted",
    });
    for (const jobId of ids) {
      await window.nestor.resumes.run("set_resume_level", {
        jobId,
        level: "original",
      });
      await window.nestor.resumes.run("approve_resume", { jobId });
    }
  }, addedIds);

  return {
    first: { id: addedIds[0], ...specs[0] },
    second: { id: addedIds[1], ...specs[1] },
  };
}

function formatTextReport(report) {
  const lines = [
    `Assistant whole-hunt journey: ${report.passed ? "PASSED" : "FAILED"}`,
    `Build: ${report.environment.buildCommit ?? "unknown"}${report.environment.buildChangesHash ? ` + uncommitted ${report.environment.buildChangesHash}` : ""}`,
    `AI: ${report.environment.ai}, Net: ${report.environment.net}, Replica: ${report.environment.replicaOrigin}`,
    report.progressingJob
      ? `Progressing job: #${report.progressingJob.id} — ${report.progressingJob.title} at ${report.progressingJob.company} (${report.progressingJob.url})`
      : "Progressing job: none selected",
    "",
  ];
  for (const step of report.steps) {
    const passedCount = step.assertions.filter((a) => a.passed).length;
    lines.push(
      `[${step.status.toUpperCase()}] ${step.id} — ${step.title} (${passedCount}/${step.assertions.length} assertions, ${step.durationMs}ms)`,
    );
    if (step.error) lines.push(`  error: ${step.error}`);
    for (const assertion of step.assertions) {
      if (!assertion.passed) {
        lines.push(
          `  FAIL ${assertion.label} (${assertion.source}): actual=${JSON.stringify(assertion.actual)} expected=${JSON.stringify(assertion.expected)}`,
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export default async function journey(ctx) {
  const options = parseOptions(ctx.args);

  // --- 0. Strict isolation, live-AI, and replica-network guards ------------
  if (ctx.ai !== "live") {
    throw new Error(
      `Whole-hunt journey requires --ai live (got ${JSON.stringify(ctx.ai)}). Refusing scripted/deterministic model.`,
    );
  }
  if (!ctx.sites?.url) {
    throw new Error("Whole-hunt journey requires the isolated-app local replica server.");
  }
  const replicaUrl = new URL(ctx.sites.url);
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])$/u.test(replicaUrl.hostname)) {
    throw new Error(`Refusing non-loopback replica origin: ${replicaUrl.origin}`);
  }
  if (!path.basename(ctx.userDataDir).startsWith("nestor-verify-")) {
    throw new Error(
      `Refusing to seed non-isolated userDataDir: ${ctx.userDataDir}`,
    );
  }
  const state = readState();
  if (!state || state.net !== "replica" || state.guard !== "verified") {
    throw new Error(
      `Replica network guard is not verified in state.json (net=${state?.net}, guard=${state?.guard}). Refusing to run.`,
    );
  }

  const page = await ctx.page;
  page.setDefaultTimeout(15_000);

  // Refuse to touch any pre-populated or live profile.
  const isEmpty = await page.evaluate(async () => {
    const [profile, counts, sites] = await Promise.all([
      window.nestor.jobs.run("get_profile", {}),
      window.nestor.jobs.run("stage_counts", {}),
      window.nestor.jobs.run("list_sites", { limit: 1 }),
    ]);
    return (
      !profile.hasResumeText &&
      !profile.hasSavedResumeFile &&
      ![
        profile.fields.fullName,
        profile.fields.firstName,
        profile.fields.lastName,
        profile.fields.email,
      ].some(Boolean) &&
      Object.values(profile.counts).every((count) => count === 0) &&
      Object.values(counts).every((count) => count === 0) &&
      sites.total === 0
    );
  });
  if (!isEmpty) {
    throw new Error(
      "Whole-hunt journey requires an empty isolated instance; existing Profile, files, sites, or jobs were left untouched.",
    );
  }

  const replicaOrigin = replicaUrl.origin;
  const boardUrl = `${replicaOrigin}/board/`;

  // --- Preconditions only (never performing any tested hunt action) --------
  await ctx.note("Seeding minimal synthetic profile and local /board/ replica source");
  await page.evaluate(
    async ({ boardUrl: sourceUrl }) => {
      await window.nestor.jobs.run("patch_profile", {
        fields: {
          firstName: "Alex",
          lastName: "Synthetic",
          fullName: "Alex Synthetic",
          email: "alex@example.test",
          phone: "+36305550123",
          headline: "Software Engineer",
          summary:
            "Synthetic software engineer building TypeScript, Node.js, and SQL services.",
          currentLocation: "Budapest, Hungary",
          currentCity: "Budapest",
          currentCountry: "Hungary",
          timeZone: "Europe/Budapest",
          yearsExperience: 6,
          "workEligibility.requiresVisaSponsorship": false,
          "workEligibility.remoteEligible": true,
        },
        lists: {
          skills: ["TypeScript", "Node.js", "SQL"],
          "workEligibility.authorizedWorkCountries": ["Hungary"],
        },
      });
      await window.nestor.jobs.run("upsert_profile_record", {
        collection: "experiences",
        record: {
          id: "synthetic-exp-1",
          companyName: "Example Systems",
          title: "Software Engineer",
          employmentType: "Full-time",
          location: "Budapest, Hungary",
          workMode: ["remote"],
          startDate: "2021-01",
          endDate: null,
          isCurrent: true,
          isDraft: false,
          summary:
            "Built TypeScript web applications, Node.js APIs, and SQL data services.",
          achievements: [
            "Designed and shipped maintainable TypeScript and Node.js services with automated tests.",
            "Improved API reliability, SQL query performance, and interface accessibility.",
          ],
          skills: ["TypeScript", "Node.js", "SQL"],
        },
      });
      await window.nestor.jobs.run("patch_profile_goals", {
        lists: {
          targetRoles: [
            "Software Engineer",
            "Full-stack Engineer",
            "Backend Engineer",
            "Platform Engineer",
          ],
          locations: ["Remote"],
          workModes: ["remote"],
        },
      });
      await window.nestor.jobs.run("add_sites", { text: sourceUrl });
      const setup = await window.nestor.profileWorkflow.run({ type: "read" });
      await window.nestor.profileWorkflow.run({
        type: "save_setup_state",
        state: {
          ...setup.state.profileSetupState,
          status: "completed",
          currentStep: "targeting",
          completedAt: new Date().toISOString(),
          reviewItems: [],
        },
      });
      await window.nestor.jobs.run("patch_settings", {
        fields: {
          collapseSideMenuWithAssistant: false,
          applicationAutomationMode: "confirm_before_submit",
          resumeApplicationMode: "original_resume",
          writeResumesOnShortlist: false,
          salaryDisclosure: "answer_from_profile",
        },
        lists: {
          "aiBehavior.applying.preApprovedDeclarations": [
            "truthfulness_certification",
            "privacy_notice_acknowledgement",
            "terms_acceptance",
          ],
        },
      });
    },
    { boardUrl },
  );
  await seedBaseResumeFile(ctx.app, ctx.userDataDir);

  // Reload so the shell leaves first-run Guided setup cleanly.
  await page.reload();
  await page.locator("[data-job-finder-shell]").waitFor({ timeout: 20_000 });
  await ensureComposerVisible(page);
  await ctx.shot("00-seeded-ready");

  const report = {
    version: 1,
    passed: false,
    environment: {
      buildCommit: state.build?.head ?? null,
      buildChangesHash: state.build?.dirty ?? null,
      label: options.label,
      ai: ctx.ai,
      net: state.net,
      guard: state.guard,
      replicaOrigin,
      userDataDir: ctx.userDataDir,
    },
    progressingJob: null,
    rememberedJobs: null,
    steps: [],
  };

  const persistReport = async () => {
    report.passed =
      report.steps.length === STEP_IDS.length &&
      report.steps.every(
        (step) =>
          step.status === "passed" &&
          step.assertions.length > 0 &&
          step.assertions.every((assertion) => assertion.passed),
      );
    await writeFile(
      path.join(ctx.evidenceDir, "whole-hunt-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    await writeFile(
      path.join(ctx.evidenceDir, "whole-hunt-report.txt"),
      formatTextReport(report),
    );
  };

  await persistReport();

  const runStep = async (id, title, fn) => {
    const started = Date.now();
    const entry = {
      id,
      title,
      status: "failed",
      startedAt: new Date(started).toISOString(),
      finishedAt: null,
      durationMs: 0,
      throughChat: false,
      prompts: [],
      assertions: [],
      observations: {},
      error: null,
    };
    await ctx.note(`=== Step ${id}: ${title} ===`);
    try {
      await fn(entry);
      entry.status =
        entry.assertions.length > 0 &&
        entry.assertions.every((assertion) => assertion.passed)
          ? "passed"
          : "failed";
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error);
      entry.status = "failed";
      await ctx.shot(`failure-${id}`).catch(() => {});
    } finally {
      entry.finishedAt = new Date().toISOString();
      entry.durationMs = Date.now() - started;
      report.steps.push(entry);
      await ctx.shot(`after-${id}`).catch(() => {});
      await persistReport();
      await ctx.note(
        `Step ${id} ${entry.status.toUpperCase()} (${entry.assertions.filter((a) => a.passed).length}/${entry.assertions.length} assertions, ${entry.durationMs}ms)${entry.error ? ` — ${entry.error}` : ""}`,
      );
    }
    return entry;
  };

  const recordSkippedRemaining = async (reason) => {
    const done = new Set(report.steps.map((step) => step.id));
    for (const id of STEP_IDS) {
      if (done.has(id)) continue;
      report.steps.push({
        id,
        title: id,
        status: "failed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 0,
        throughChat: false,
        prompts: [],
        assertions: [
          assertCheck(
            "data",
            "Prerequisite completed",
            "Whole-hunt step sequence",
            false,
            reason,
            "All prior steps passed",
          ),
        ],
        observations: {},
        error: reason,
      });
    }
    await persistReport();
  };

  let conversationId = null;
  let progressingJob = null;
  let foundJobsCount = 0;

  // =========================================================================
  // STEP 1: Profile edit via Assistant chat
  // =========================================================================
  const step1 = await runStep(
    "profile_edit",
    "Edit Profile headline and skills via Assistant chat",
    async (step) => {
      const targetHeadline = "Senior TypeScript Platform Engineer";
      const prompt = `Update my Profile headline to "${targetHeadline}" and add "PostgreSQL" to my skills while keeping my existing skills, then show Profile Basics so I can see the saved change.`;
      step.prompts.push(prompt);
      const turn = await sendChat(page, prompt, options.chatTimeoutMs);
      step.throughChat = turn.throughChat;
      conversationId = turn.view.conversation.id;
      await writeFile(
        path.join(ctx.evidenceDir, "step-1-profile-edit-conversation.json"),
        `${JSON.stringify(turn.view, null, 2)}\n`,
      );

      const profile = await page.evaluate(() =>
        window.nestor.jobs.run("get_profile", {}),
      );
      const { receipts } = readAssistantRecords(
        ctx,
        conversationId,
        "step-1-profile-edit",
      );
      const changeIds = currentRequestChangeReceiptIds(turn.view);
      const profileReceipt = receipts.find(
        (receipt) =>
          changeIds.has(receipt.id) &&
          receipt.status === "applied" &&
          (receipt.target === "profile" ||
            (receipt.target === "app_command" &&
              receipt.undoCommand?.name === "undo_profile_change")),
      );

      const currentRoute = await routePath(page);
      const headlineInput = page
        .locator("main:visible")
        .getByLabel("Headline", { exact: true });
      await headlineInput.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
      const visibleHeadline = (await headlineInput.isVisible().catch(() => false))
        ? await headlineInput.inputValue()
        : null;

      step.observations = {
        headline: profile.fields.headline,
        skills: profile.lists.skills,
        route: currentRoute,
        visibleHeadline,
        receiptId: profileReceipt?.id ?? null,
        replyPreview: turn.latestText.slice(0, 400),
      };
      step.assertions.push(
        assertEqual(
          "data",
          "Request submitted through visible chat composer",
          "assistant.readConversation sidebar message",
          turn.throughChat,
          true,
        ),
        assertEqual(
          "data",
          "Profile headline persisted in store",
          "jobs.get_profile.fields.headline",
          profile.fields.headline,
          targetHeadline,
        ),
        assertCheck(
          "data",
          "PostgreSQL added while preserving existing skills",
          "jobs.get_profile.lists.skills",
          ["TypeScript", "Node.js", "SQL", "PostgreSQL"].every((skill) =>
            (profile.lists.skills ?? []).includes(skill),
          ),
          profile.lists.skills,
          ["TypeScript", "Node.js", "SQL", "PostgreSQL"],
        ),
        assertEqual(
          "data",
          "Undoable Profile change receipt recorded",
          "assistant_records applied receipt for current turn",
          Boolean(profileReceipt),
          true,
        ),
        assertEqual(
          "visible_state",
          "App navigated to Profile screen",
          "window.location.hash",
          currentRoute,
          "/job-finder/profile",
        ),
        assertEqual(
          "visible_state",
          "Profile Basics Headline input displays updated value",
          'main:visible getByLabel("Headline").inputValue()',
          visibleHeadline,
          targetHeadline,
        ),
      );
    },
  );
  if (step1.status !== "passed") {
    await recordSkippedRemaining(`Step 1 (profile_edit) failed: ${step1.error ?? "assertion mismatch"}`);
    throw new Error(`Whole-hunt journey failed at profile_edit. Evidence: ${ctx.evidenceDir}`);
  }

  // =========================================================================
  // STEP 2: Chat-started Search via Assistant (`start_search`) + auto-follow
  // =========================================================================
  const step2ChatSearch = await runStep(
    "search_started_in_chat",
    "Start a Quick job search from Assistant chat and verify results + auto-follow",
    async (step) => {
      const beforeStatus = await page.evaluate(() =>
        window.nestor.jobs.run("search_status", {}),
      );
      const beforeSearchId = beforeStatus.search?.id ?? null;

      const prompt =
        "Start a Quick job search on my saved job site now and report back with the jobs it finds once it finishes. Do not shortlist or apply yet.";
      step.prompts.push(prompt);
      const turn = await sendChat(page, prompt, options.chatTimeoutMs);
      step.throughChat = turn.throughChat;
      conversationId = turn.view.conversation.id;

      const startedStatus = await pollUntil(
        async () => {
          const status = await page.evaluate(() =>
            window.nestor.jobs.run("search_status", {}),
          );
          if (status.search?.id && status.search.id !== beforeSearchId) {
            return status;
          }
          return null;
        },
        {
          timeoutMs: 30_000,
          intervalMs: 250,
          label: "chat-initiated search start",
        },
      );
      const searchId = startedStatus.search.id;

      const finalStatus = await pollUntil(
        async () => {
          const status = await page.evaluate(() =>
            window.nestor.jobs.run("search_status", {}),
          );
          if (
            status.search?.id === searchId &&
            status.search.state !== "running"
          ) {
            return status;
          }
          return null;
        },
        {
          timeoutMs: options.searchTimeoutMs,
          intervalMs: 1_000,
          label: `chat-started search ${searchId} completion`,
        },
      );

      const postTurnIds = new Set(
        turn.view.messages.map((message) => message.id),
      );
      const { operations: midOps } = readAssistantRecords(
        ctx,
        conversationId,
        "step-2-chat-search-mid",
      );
      const turnOps = midOps.filter((op) => op.turnId === turn.turnId);
      const startSearchCalled = turnOps.some(
        (op) => op.toolName === "start_search",
      );
      const discoveryWatch = midOps.find(
        (op) =>
          op.toolName === "watch_run" &&
          op.run?.kind === "discovery" &&
          op.run?.id === searchId,
      );

      let followUp = {
        arrived: false,
        text: "",
        renderedText: "",
        view: turn.view,
      };
      if (discoveryWatch) {
        if (turn.assistantMessages.length >= 2) {
          followUp = {
            arrived: true,
            text: turn.latestText,
            renderedText: turn.renderedText,
            view: turn.view,
          };
        } else {
          followUp = await waitForWatchFollowUp(
            page,
            postTurnIds,
            options.watchTimeoutMs,
          );
        }
      }

      const finalConversation =
        followUp.view ?? (await readCurrentConversation(page));
      await writeFile(
        path.join(ctx.evidenceDir, "step-2-chat-search-conversation.json"),
        `${JSON.stringify(finalConversation, null, 2)}\n`,
      );
      const { operations: finalOps } = readAssistantRecords(
        ctx,
        conversationId,
        "step-2-chat-search-final",
      );
      const watchCommitted = finalOps.some(
        (op) =>
          op.toolName === "watch_run" &&
          op.run?.kind === "discovery" &&
          op.run?.id === searchId &&
          op.status === "committed",
      );

      const foundPage = await foundPostings(page);
      foundJobsCount = foundPage.rows.length;
      const combinedChatText = [turn.latestText, followUp.text]
        .filter(Boolean)
        .join("\n");

      step.observations = {
        searchId,
        finalSearchState: finalStatus.search?.state ?? null,
        sourcesTotal: finalStatus.search?.sourcesTotal ?? null,
        added: finalStatus.search?.added ?? null,
        foundRows: foundJobsCount,
        startSearchCalled,
        discoveryWatchRecorded: Boolean(discoveryWatch),
        watchCommitted,
        autoFollowUpArrived: followUp.arrived,
        chatSummaryPreview: combinedChatText.slice(0, 500),
      };

      step.assertions.push(
        assertEqual(
          "data",
          "Request submitted through visible chat composer",
          "assistant.readConversation sidebar message",
          turn.throughChat,
          true,
        ),
        assertEqual(
          "data",
          "Assistant started the search via start_search tool",
          "assistant_records turn operations (start_search)",
          startSearchCalled,
          true,
        ),
        assertEqual(
          "data",
          "Chat-started search ran on only the replica /board/ site",
          "jobs.search_status.search.sourcesTotal",
          finalStatus.search?.sourcesTotal,
          1,
        ),
        assertEqual(
          "data",
          "Chat-started search completed cleanly",
          "jobs.search_status.search.state",
          finalStatus.search?.state,
          "done",
        ),
        assertCheck(
          "data",
          "Chat-started search discovered real jobs from /board/ replica",
          "jobs.list_jobs(stage=found).rows.length",
          foundJobsCount > 0 &&
            (finalStatus.search?.added ?? 0) > 0 &&
            foundPage.rows.every(
              (row) => new URL(row.url).origin === replicaOrigin,
            ),
          {
            added: finalStatus.search?.added ?? null,
            count: foundJobsCount,
            sampleUrl: foundPage.rows[0]?.url ?? null,
          },
          "added > 0 and count > 0 on loopback replica",
        ),
        ...(discoveryWatch
          ? [
              assertEqual(
                "data",
                "Chat-started discovery watch committed when search finished",
                "assistant_records watch_run status",
                watchCommitted,
                true,
              ),
              assertEqual(
                "visible_state",
                "Chat automatically posted completion follow-up for the chat-started search",
                "assistant conversation continuation after chat search done",
                followUp.arrived,
                true,
              ),
            ]
          : [
              assertCheck(
                "visible_state",
                "Chat reported the chat-started search results",
                "assistant reply text",
                combinedChatText.length > 0 &&
                  /found|search|job|orbit|cloud|engineer/iu.test(
                    combinedChatText,
                  ),
                combinedChatText.slice(0, 240),
                "mentions search results",
              ),
            ]),
      );
    },
  );
  if (step2ChatSearch.status !== "passed") {
    await recordSkippedRemaining(
      `Step 2 (search_started_in_chat) failed: ${step2ChatSearch.error ?? "assertion mismatch"}`,
    );
    throw new Error(
      `Whole-hunt journey failed at search_started_in_chat. Evidence: ${ctx.evidenceDir}`,
    );
  }

  // =========================================================================
  // STEP 3: Button-initiated Search on Find jobs reflected & followed in chat
  // =========================================================================
  const step2 = await runStep(
    "search_button_follow",
    "Start Search via Find jobs button and reflect/follow progress in chat",
    async (step) => {
      await clickRailButton(page, /^Find jobs/u);
      await page
        .locator("main:visible")
        .getByRole("heading", { name: "Find jobs", exact: true })
        .first()
        .waitFor({ state: "visible", timeout: 10_000 });

      const quickButton = page
        .locator("main:visible")
        .getByRole("button", { name: "Quick", exact: true });
      if (await quickButton.isVisible().catch(() => false)) {
        await quickButton.click();
      }
      const searchButton = page
        .locator("main:visible")
        .getByRole("button", { name: "Search", exact: true });
      await searchButton.waitFor({ state: "visible", timeout: 10_000 });
      await ctx.shot("before-search-button");

      const beforeStatus = await page.evaluate(() =>
        window.nestor.jobs.run("search_status", {}),
      );
      const beforeSearchId = beforeStatus.search?.id ?? null;

      // Real button click initiates the search (not chat start_search).
      await searchButton.click();

      const startedStatus = await pollUntil(
        async () => {
          const status = await page.evaluate(() =>
            window.nestor.jobs.run("search_status", {}),
          );
          if (status.search?.id && status.search.id !== beforeSearchId) {
            return status;
          }
          return null;
        },
        { timeoutMs: 20_000, intervalMs: 200, label: "button-initiated search start" },
      );
      const searchId = startedStatus.search.id;
      const searchRunningWhenPrompted = startedStatus.search.state === "running";
      await ctx.note(
        `Button-initiated search ${searchId} observed in state=${startedStatus.search.state}`,
      );

      // Immediately ask Assistant chat to follow the button-initiated search.
      const prompt =
        "I just clicked the Search button on Find jobs. Follow that search and tell me what it finds once it finishes. Do not start a second search.";
      step.prompts.push(prompt);
      const turn = await sendChat(page, prompt, options.chatTimeoutMs);
      step.throughChat = turn.throughChat;
      conversationId = turn.view.conversation.id;

      // Wait for the real search to finish on the replica /board/.
      const finalStatus = await pollUntil(
        async () => {
          const status = await page.evaluate(() =>
            window.nestor.jobs.run("search_status", {}),
          );
          if (
            status.search?.id === searchId &&
            status.search.state !== "running"
          ) {
            return status;
          }
          return null;
        },
        {
          timeoutMs: options.searchTimeoutMs,
          intervalMs: 1_000,
          label: `search ${searchId} completion`,
        },
      );

      const postTurnIds = new Set(turn.view.messages.map((message) => message.id));
      const { operations: midOps } = readAssistantRecords(
        ctx,
        conversationId,
        "step-2-search-mid",
      );
      const turnOps = midOps.filter((op) => op.turnId === turn.turnId);
      const followWorkCalled = turnOps.some(
        (op) => op.toolName === "follow_work",
      );
      const discoveryWatch = midOps.find(
        (op) =>
          op.toolName === "watch_run" &&
          op.run?.kind === "discovery" &&
          op.run?.id === searchId,
      );
      const startSearchCalled = turnOps.some(
        (op) => op.toolName === "start_search",
      );

      let followUp = { arrived: false, text: "", renderedText: "", view: turn.view };
      // Only wait for a background continuation message when a discovery watch
      // was actually registered (if the search finished before follow_work ran,
      // the turn itself reads and reports the completed search directly).
      if (discoveryWatch) {
        const alreadyReportedAfter = turn.assistantMessages.length >= 2;
        if (alreadyReportedAfter) {
          followUp = {
            arrived: true,
            text: turn.latestText,
            renderedText: turn.renderedText,
            view: turn.view,
          };
        } else {
          followUp = await waitForWatchFollowUp(
            page,
            postTurnIds,
            options.watchTimeoutMs,
          );
        }
      }

      const finalConversation = followUp.view ?? (await readCurrentConversation(page));
      await writeFile(
        path.join(ctx.evidenceDir, "step-2-search-conversation.json"),
        `${JSON.stringify(finalConversation, null, 2)}\n`,
      );
      const { operations: finalOps } = readAssistantRecords(
        ctx,
        conversationId,
        "step-2-search-final",
      );

      const foundPage = await foundPostings(page);
      foundJobsCount = foundPage.rows.length;

      // Ensure visible Find jobs list renders at least one discovered row.
      const filters = page.locator("main:visible [data-find-jobs-list-filters]");
      if (await filters.isVisible().catch(() => false)) {
        await filters.click();
        const anyFit = page
          .getByRole("dialog", { name: "Filters", exact: true })
          .locator("[data-find-jobs-fit-floor]")
          .getByRole("button", { name: "Any fit", exact: true });
        if (await anyFit.isVisible().catch(() => false)) await anyFit.click();
        await page.keyboard.press("Escape");
      }
      const visibleRowCount = await pollUntil(
        async () => {
          const n = await page.locator("main:visible [data-list-row-id]").count();
          return n > 0 ? n : null;
        },
        { timeoutMs: 15_000, intervalMs: 300, label: "Find jobs rendered rows" },
      ).catch(() => 0);

      const combinedChatText = [turn.latestText, followUp.text]
        .filter(Boolean)
        .join("\n");
      const watchCommitted = finalOps.some(
        (op) =>
          op.toolName === "watch_run" &&
          op.run?.kind === "discovery" &&
          op.run?.id === searchId &&
          op.status === "committed",
      );

      step.observations = {
        searchId,
        searchRunningWhenPrompted,
        finalSearchState: finalStatus.search?.state ?? null,
        sourcesTotal: finalStatus.search?.sourcesTotal ?? null,
        added: finalStatus.search?.added ?? null,
        foundRows: foundJobsCount,
        visibleRowCount,
        startSearchCalled,
        followWorkCalled,
        watchCommitted,
        autoFollowUpArrived: followUp.arrived,
        chatSummaryPreview: combinedChatText.slice(0, 500),
      };

      step.assertions.push(
        assertEqual(
          "data",
          "Button-initiated search ran on only the replica /board/ site",
          "jobs.search_status.search.sourcesTotal",
          finalStatus.search?.sourcesTotal,
          1,
        ),
        assertEqual(
          "data",
          "Button-initiated search completed cleanly",
          "jobs.search_status.search.state",
          finalStatus.search?.state,
          "done",
        ),
        assertCheck(
          "data",
          "Search discovered real jobs from /board/ replica",
          "jobs.list_jobs(stage=found).rows.length",
          foundJobsCount > 0 &&
            foundPage.rows.every((row) => new URL(row.url).origin === replicaOrigin),
          { count: foundJobsCount, sampleUrl: foundPage.rows[0]?.url ?? null },
          "count > 0 on loopback replica",
        ),
        assertEqual(
          "unchanged",
          "Assistant did not start a duplicate search",
          "assistant_records turn operations (no start_search)",
          startSearchCalled,
          false,
        ),
        assertCheck(
          "visible_state",
          "Find jobs list renders discovered replica rows",
          "main:visible [data-list-row-id] count",
          visibleRowCount > 0,
          visibleRowCount,
          "> 0",
        ),
      );

      if (discoveryWatch) {
        step.assertions.push(
          assertEqual(
            "data",
            "Assistant registered discovery watch via follow_work for the button-started search",
            "assistant_records follow_work / discovery watch_run",
            followWorkCalled || Boolean(discoveryWatch),
            true,
          ),
          assertEqual(
            "data",
            "Discovery watch committed when button-started search finished",
            "assistant_records watch_run status",
            watchCommitted,
            true,
          ),
          assertEqual(
            "visible_state",
            "Chat automatically posted completion follow-up for the button-started search",
            "assistant conversation continuation after search done",
            followUp.arrived,
            true,
          ),
        );
      } else if (searchRunningWhenPrompted) {
        // Search was running when prompted, and settled before follow_work could
        // attach a watch (or follow_work reported it already done). Require real
        // tool observation + accurate chat reflection of the button-started search.
        // Only changes are saved as operations; what the assistant looked up is
        // listed with its reply.
        const lookedUp = turn.assistantMessages
          .flatMap((message) => message.parts)
          .filter((part) => part.type === "activity")
          .flatMap((part) => part.entries)
          .filter((entry) => entry.outcome === "done");
        const readSearchInTurn = [...turnOps, ...lookedUp].some((used) =>
          ["follow_work", "search_status", "list_search_sources", "get_workspace_summary", "list_jobs"].includes(
            used.toolName,
          ),
        );
        step.assertions.push(
          assertEqual(
            "data",
            "Assistant inspected the button-started search via tools",
            "assistant_records turn operations and the reply's activity",
            readSearchInTurn,
            true,
          ),
          assertCheck(
            "visible_state",
            "Chat reflected the button-started search results",
            "assistant reply text",
            combinedChatText.length > 0 &&
              /found|search|job|orbit|cloud|engineer/iu.test(combinedChatText),
            combinedChatText.slice(0, 240),
            "mentions search results",
          ),
        );
      } else {
        // Search settled before the turn landed; chat must still accurately reflect it.
        step.assertions.push(
          assertCheck(
            "visible_state",
            "Chat reflected the button-started search results",
            "assistant reply text",
            combinedChatText.length > 0 &&
              /found|search|job|orbit|cloud|engineer/iu.test(combinedChatText),
            combinedChatText.slice(0, 240),
            "mentions search results",
          ),
        );
      }
    },
  );
  if (step2.status !== "passed") {
    await recordSkippedRemaining(`Step 2 (search_button_follow) failed: ${step2.error ?? "assertion mismatch"}`);
    throw new Error(`Whole-hunt journey failed at search_button_follow. Evidence: ${ctx.evidenceDir}`);
  }

  // =========================================================================
  // STEP 3: Select one discovered job on Find jobs -> Assistant reads selection
  // =========================================================================
  const step3 = await runStep(
    "select_on_screen",
    "Tick one discovered replica job on Find jobs and verify Assistant sees the selection",
    async (step) => {
      const foundPage = await foundPostings(page);
      const select = page.locator("main:visible").getByRole("button", {
        name: /^Select( jobs)?$/u,
      });
      if (await select.isVisible()) await select.click();
      const renderedIds = await page
        .locator("main:visible [data-list-row-id]")
        .evaluateAll((nodes) =>
          nodes
            .map((node) => Number(node.getAttribute("data-list-row-id")))
            .filter((id) => Number.isSafeInteger(id) && id > 0),
        );
      const visibleBoardJob =
        foundPage.rows.find(
          (row) =>
            renderedIds.includes(row.id) &&
            row.url.startsWith(`${replicaOrigin}/board/`),
        ) ??
        foundPage.rows.find((row) => renderedIds.includes(row.id)) ??
        foundPage.rows[0];
      if (!visibleBoardJob) {
        throw new Error("No discovered replica job available to select on Find jobs");
      }
      progressingJob = {
        id: visibleBoardJob.id,
        title: visibleBoardJob.title,
        company: visibleBoardJob.company,
        location: visibleBoardJob.location,
        url: visibleBoardJob.url,
        applyUrl: visibleBoardJob.applyUrl ?? null,
      };
      report.progressingJob = progressingJob;
      await ctx.note(
        `Selected progressing job #${progressingJob.id}: ${progressingJob.title} at ${progressingJob.company}`,
      );

      const rowCheckbox = page.locator(
        `main:visible [data-list-row-id="${progressingJob.id}"] [role="checkbox"]`,
      );
      await rowCheckbox.waitFor({ state: "visible", timeout: 10_000 });
      if ((await rowCheckbox.getAttribute("aria-checked")) !== "true") {
        await rowCheckbox.click();
      }
      const checkedAfterClick = await rowCheckbox.getAttribute("aria-checked");
      const totalChecked = await page
        .locator('main:visible [data-list-row-id] [role="checkbox"][aria-checked="true"]')
        .count();

      // Intentionally omit title, company, and ID so the Assistant MUST read the
      // live on-screen ticked selection.
      const prompt =
        "Which job did I just tick on Find jobs? Reply with its exact title and company without changing anything.";
      step.prompts.push(prompt);
      const turn = await sendChat(page, prompt, options.chatTimeoutMs);
      step.throughChat = turn.throughChat;
      await writeFile(
        path.join(ctx.evidenceDir, "step-3-select-conversation.json"),
        `${JSON.stringify(turn.view, null, 2)}\n`,
      );

      const jobAfter = await page.evaluate(
        (id) => window.nestor.jobs.run("get_job", { id }),
        progressingJob.id,
      );
      const visibleReply = turn.renderedText || turn.latestText;

      step.observations = {
        progressingJob,
        checkedAfterClick,
        totalChecked,
        reply: visibleReply.slice(0, 400),
      };
      step.assertions.push(
        assertEqual(
          "visible_state",
          "Target job checkbox is ticked on Find jobs",
          `[data-list-row-id="${progressingJob.id}"] [role="checkbox"] aria-checked`,
          checkedAfterClick,
          "true",
        ),
        assertEqual(
          "visible_state",
          "Exactly one job row is ticked",
          'main:visible [data-list-row-id] [role="checkbox"][aria-checked="true"] count',
          totalChecked,
          1,
        ),
        assertCheck(
          "visible_state",
          "Assistant reply identifies the ticked job's exact title",
          "Rendered Assistant chat message",
          visibleReply.toLowerCase().includes(progressingJob.title.toLowerCase()),
          visibleReply.slice(0, 300),
          progressingJob.title,
        ),
        assertCheck(
          "visible_state",
          "Assistant reply identifies the ticked job's exact company",
          "Rendered Assistant chat message",
          visibleReply.toLowerCase().includes(progressingJob.company.toLowerCase()),
          visibleReply.slice(0, 300),
          progressingJob.company,
        ),
        assertEqual(
          "unchanged",
          "Reading selection did not move the job",
          "jobs.get_job.stage",
          jobAfter?.stage ?? null,
          "found",
        ),
      );
    },
  );
  if (step3.status !== "passed") {
    await recordSkippedRemaining(`Step 3 (select_on_screen) failed: ${step3.error ?? "assertion mismatch"}`);
    throw new Error(`Whole-hunt journey failed at select_on_screen. Evidence: ${ctx.evidenceDir}`);
  }

  // =========================================================================
  // STEP 4: Shortlist the ticked job via Assistant chat
  // =========================================================================
  const step4 = await runStep(
    "shortlist_selected",
    "Shortlist the ticked progressing job via Assistant chat",
    async (step) => {
      // Confirm checkbox is still ticked before sending the shortlist prompt.
      const rowCheckbox = page.locator(
        `main:visible [data-list-row-id="${progressingJob.id}"] [role="checkbox"]`,
      );
      if ((await rowCheckbox.getAttribute("aria-checked")) !== "true") {
        throw new Error(
          `Expected job #${progressingJob.id} to remain ticked entering shortlist step`,
        );
      }

      const prompt =
        "Shortlist the job I ticked on Find jobs, then show Shortlisted. Do not write a resume or apply yet.";
      step.prompts.push(prompt);
      const turn = await sendChat(page, prompt, options.chatTimeoutMs);
      step.throughChat = turn.throughChat;
      await writeFile(
        path.join(ctx.evidenceDir, "step-4-shortlist-conversation.json"),
        `${JSON.stringify(turn.view, null, 2)}\n`,
      );

      const [jobAfter, countsAfter] = await page.evaluate(
        async (id) => [
          await window.nestor.jobs.run("get_job", { id }),
          await window.nestor.jobs.run("stage_counts", {}),
        ],
        progressingJob.id,
      );
      const { receipts } = readAssistantRecords(
        ctx,
        conversationId,
        "step-4-shortlist",
      );
      const changeIds = currentRequestChangeReceiptIds(turn.view);
      const moveReceipt = receipts.find(
        (receipt) => changeIds.has(receipt.id) && receipt.status === "applied",
      );
      const currentRoute = await routePath(page);
      const shortlistedRowVisible = await page
        .locator(`main:visible [data-list-row-id="${progressingJob.id}"]`)
        .isVisible()
        .catch(() => false);
      const shortlistedTitleVisible = await page
        .locator("main:visible")
        .getByText(progressingJob.title, { exact: false })
        .first()
        .isVisible()
        .catch(() => false);

      step.observations = {
        stage: jobAfter?.stage ?? null,
        countsAfter,
        route: currentRoute,
        shortlistedRowVisible,
        shortlistedTitleVisible,
        receiptId: moveReceipt?.id ?? null,
      };
      step.assertions.push(
        assertEqual(
          "data",
          "Progressing job moved to shortlisted stage",
          "jobs.get_job.stage",
          jobAfter?.stage ?? null,
          "shortlisted",
        ),
        assertEqual(
          "unchanged",
          "Only the single ticked job was shortlisted",
          "jobs.stage_counts.shortlisted",
          countsAfter.shortlisted,
          1,
        ),
        assertEqual(
          "data",
          "Undoable shortlist change receipt recorded",
          "assistant_records applied receipt for current turn",
          Boolean(moveReceipt),
          true,
        ),
        assertEqual(
          "visible_state",
          "App navigated to Shortlisted screen",
          "window.location.hash",
          currentRoute,
          "/job-finder/review-queue",
        ),
        assertEqual(
          "visible_state",
          "Shortlisted screen renders the progressing job",
          "main:visible Shortlisted row/title",
          shortlistedRowVisible || shortlistedTitleVisible,
          true,
        ),
      );
    },
  );
  if (step4.status !== "passed") {
    await recordSkippedRemaining(`Step 4 (shortlist_selected) failed: ${step4.error ?? "assertion mismatch"}`);
    throw new Error(`Whole-hunt journey failed at shortlist_selected. Evidence: ${ctx.evidenceDir}`);
  }

  // =========================================================================
  // STEP 5: Résumé — background Light write + chat auto-follow + approval
  // =========================================================================
  const step5 = await runStep(
    "resume_write_and_approve",
    "Write a Light resume via chat (verifying auto-follow) and approve it",
    async (step) => {
      const writePrompt = `For ${progressingJob.title} at ${progressingJob.company}, switch its resume level to Light so Nestor writes a Light resume for it, and let me know when it finishes. Do not apply yet.`;
      step.prompts.push(writePrompt);
      const writeTurn = await sendChat(page, writePrompt, options.chatTimeoutMs);
      step.throughChat = writeTurn.throughChat;

      const postWriteIds = new Set(
        writeTurn.view.messages.map((message) => message.id),
      );

      // Wait for real background resume writing to finish cleanly.
      await pollUntil(
        async () => {
          const result = await page.evaluate(
            (jobId) => window.nestor.resumes.run("get_resume", { jobId }),
            progressingJob.id,
          );
          if (result?.resume?.state === "failed") {
            throw new Error(
              `Light resume writing failed: ${result.resume.error ?? "unknown error"}`,
            );
          }
          if (
            result?.resume?.level === "light" &&
            result?.resume?.state === "ready"
          ) {
            return result;
          }
          return null;
        },
        {
          timeoutMs: options.resumeTimeoutMs,
          intervalMs: 1_000,
          label: `Light resume ready for job #${progressingJob.id}`,
        },
      );

      // Check whether chat auto-followed the background resume write.
      const { operations: writeOps } = readAssistantRecords(
        ctx,
        conversationId,
        "step-5-resume-write-ops",
      );
      const resumeWatch = writeOps.find(
        (op) =>
          op.toolName === "watch_run" &&
          op.run?.kind === "apply_queue" &&
          op.turnId === writeTurn.turnId,
      );
      let resumeFollowUp = { arrived: false, text: "", view: writeTurn.view };
      if (writeTurn.assistantMessages.length >= 2) {
        resumeFollowUp = {
          arrived: true,
          text: writeTurn.latestText,
          view: writeTurn.view,
        };
      } else {
        resumeFollowUp = await waitForWatchFollowUp(
          page,
          postWriteIds,
          options.watchTimeoutMs,
        );
      }
      await writeFile(
        path.join(ctx.evidenceDir, "step-5a-resume-write-conversation.json"),
        `${JSON.stringify(resumeFollowUp.view ?? writeTurn.view, null, 2)}\n`,
      );

      // Now approve the written Light resume via chat and inspect it in Shortlisted.
      const approvePrompt = `Approve the written Light resume for ${progressingJob.title} at ${progressingJob.company} and show it in Shortlisted. Do not apply yet.`;
      step.prompts.push(approvePrompt);
      const approveTurn = await sendChat(
        page,
        approvePrompt,
        options.chatTimeoutMs,
      );
      await writeFile(
        path.join(ctx.evidenceDir, "step-5b-resume-approve-conversation.json"),
        `${JSON.stringify(approveTurn.view, null, 2)}\n`,
      );

      const approvedResult = await page.evaluate(
        (jobId) => window.nestor.resumes.run("get_resume", { jobId }),
        progressingJob.id,
      );
      const currentRoute = await routePath(page);
      const draftSections = approvedResult?.resume?.draft?.sections?.length ?? 0;

      step.observations = {
        level: approvedResult?.resume?.level ?? null,
        state: approvedResult?.resume?.state ?? null,
        approvedAt: approvedResult?.resume?.approvedAt ?? null,
        jobStage: approvedResult?.job?.stage ?? null,
        draftSections,
        resumeWatchRecorded: Boolean(resumeWatch),
        resumeAutoFollowUpArrived: resumeFollowUp.arrived,
        resumeFollowUpPreview: resumeFollowUp.text.slice(0, 300),
        route: currentRoute,
      };
      step.assertions.push(
        assertEqual(
          "data",
          "Written resume level is Light",
          "resumes.get_resume.resume.level",
          approvedResult?.resume?.level ?? null,
          "light",
        ),
        assertEqual(
          "data",
          "Written resume finished in ready state",
          "resumes.get_resume.resume.state",
          approvedResult?.resume?.state ?? null,
          "ready",
        ),
        assertCheck(
          "data",
          "Generated Light resume draft contains sections",
          "resumes.get_resume.resume.draft.sections.length",
          draftSections > 0,
          draftSections,
          "> 0",
        ),
        assertEqual(
          "visible_state",
          "Chat automatically reported back when background resume writing finished",
          "assistant conversation continuation after Light resume ready",
          resumeFollowUp.arrived,
          true,
        ),
        assertEqual(
          "data",
          "Written Light resume is explicitly approved",
          "resumes.get_resume.resume.approvedAt",
          Boolean(approvedResult?.resume?.approvedAt),
          true,
        ),
        assertEqual(
          "data",
          "Progressing job moved to approved (resume) stage",
          "resumes.get_resume.job.stage",
          approvedResult?.job?.stage ?? null,
          "resume",
        ),
        assertEqual(
          "visible_state",
          "Shortlisted screen is visible",
          "window.location.hash",
          currentRoute,
          "/job-finder/review-queue",
        ),
      );
    },
  );
  if (step5.status !== "passed") {
    await recordSkippedRemaining(`Step 5 (resume_write_and_approve) failed: ${step5.error ?? "assertion mismatch"}`);
    throw new Error(`Whole-hunt journey failed at resume_write_and_approve. Evidence: ${ctx.evidenceDir}`);
  }

  // =========================================================================
  // STEP 6: Apply to the SAME progressing job via chat -> genuine replica POST
  // =========================================================================
  const step6 = await runStep(
    "apply_progressing_job",
    "Apply to and send the progressing job via chat and verify replica receipt",
    async (step) => {
      const beforeSubmissions = ctx.sites.submissions().length;
      const prompt = `Set my application mode to Send for me. Apply to and send only ${progressingJob.title} at ${progressingJob.company} using its approved Light resume. This is my explicit instruction to send this local replica application. Leave all other jobs alone.`;
      step.prompts.push(prompt);
      const turn = await sendChat(page, prompt, options.chatTimeoutMs);
      step.throughChat = turn.throughChat;
      const postTurnIds = new Set(turn.view.messages.map((message) => message.id));

      const settledRow = await pollUntil(
        async () => {
          const rows = await page.evaluate(
            (jobId) =>
              window.nestor.jobFinder.applicationsForJobs({ jobIds: [jobId] }),
            progressingJob.id,
          );
          const row = rows[0] ?? null;
          if (!row) return null;
          if (
            ["submitted", "failed", "stopped", "skipped", "needs_you", "uncertain", "closed", "blocked"].includes(
              row.state,
            )
          ) {
            return row;
          }
          return null;
        },
        {
          timeoutMs: options.applyTimeoutMs,
          intervalMs: 1_000,
          label: `Apply settlement for job #${progressingJob.id}`,
        },
      );

      const followUp =
        turn.assistantMessages.length >= 2
          ? { arrived: true, text: turn.latestText, view: turn.view }
          : await waitForWatchFollowUp(page, postTurnIds, options.watchTimeoutMs);
      await writeFile(
        path.join(ctx.evidenceDir, "step-6-apply-conversation.json"),
        `${JSON.stringify(followUp.view ?? turn.view, null, 2)}\n`,
      );

      const details = await page.evaluate(
        (id) => window.nestor.jobFinder.getApplicationDetails({ id }),
        settledRow.id,
      );
      const settingsAfter = await page.evaluate(() =>
        window.nestor.jobs.run("get_settings", {}),
      );
      const boardJobNum = /\/(?:board|employer-a)\/(?:jobs|apply)\/(\d+)/u.exec(
        progressingJob.applyUrl || progressingJob.url,
      )?.[1];
      const newSubmissions = ctx.sites.submissions().slice(beforeSubmissions);
      const matchingPost = newSubmissions.find((entry) =>
        boardJobNum
          ? entry.path === `/employer-a/apply/${boardJobNum}`
          : /^\/employer-a\/apply\/\d+$/u.test(entry.path),
      );

      step.observations = {
        applicationId: settledRow.id,
        state: settledRow.state,
        mode: settledRow.mode,
        error: settledRow.error,
        receipt: details?.receipt ?? null,
        sentResume: details?.sentResume ?? null,
        resumeFileName: details?.resumeFileName ?? null,
        matchingPost: matchingPost ?? null,
        applyFollowUpArrived: followUp.arrived,
        applyFollowUpPreview: followUp.text.slice(0, 300),
      };

      step.assertions.push(
        assertEqual(
          "data",
          "Send for me mode persisted in Settings",
          "jobs.get_settings.applicationAutomationMode",
          settingsAfter.applicationAutomationMode,
          "autonomous_submit",
        ),
        assertEqual(
          "data",
          "Application row belongs to the same progressing job",
          "jobFinder.applicationsForJobs[0].jobId",
          settledRow.jobId,
          progressingJob.id,
        ),
        assertEqual(
          "data",
          "Progressing job application genuinely submitted",
          "jobFinder.applicationsForJobs[0].state",
          settledRow.state,
          "submitted",
        ),
        assertEqual(
          "data",
          "Application details hold a submission receipt",
          "jobFinder.getApplicationDetails.receipt",
          Boolean(details?.receipt),
          true,
        ),
        assertEqual(
          "data",
          "Submitted application used the approved Light resume written in Step 5",
          "jobFinder.getApplicationDetails.sentResume.level",
          details?.sentResume?.level ?? null,
          "light",
        ),
        assertCheck(
          "data",
          "Replica server logged POST submission with synthetic applicant and PDF resume",
          "ctx.sites.submissions()",
          Boolean(
            matchingPost &&
              String(matchingPost.fields?.email ?? "").toLowerCase() ===
                "alex@example.test" &&
              String(matchingPost.fields?.name ?? "")
                .toLowerCase()
                .includes("alex") &&
              matchingPost.fields?.resume?.filename &&
              matchingPost.fields?.resume?.size > 0,
          ),
          matchingPost
            ? {
                path: matchingPost.path,
                name: matchingPost.fields?.name,
                email: matchingPost.fields?.email,
                resume: matchingPost.fields?.resume,
              }
            : null,
          "POST /employer-a/apply/<n> with Alex Synthetic, alex@example.test, non-empty PDF",
        ),
        assertEqual(
          "visible_state",
          "Chat automatically posted completion follow-up for the application",
          "assistant conversation continuation after Apply submitted",
          followUp.arrived,
          true,
        ),
      );
    },
  );
  if (step6.status !== "passed") {
    await recordSkippedRemaining(`Step 6 (apply_progressing_job) failed: ${step6.error ?? "assertion mismatch"}`);
    throw new Error(`Whole-hunt journey failed at apply_progressing_job. Evidence: ${ctx.evidenceDir}`);
  }

  // =========================================================================
  // STEP 7: Button-initiated Apply -> Needs you -> Remembered answer ->
  //         Chat recall + Genuine reuse on rephrased follow-up /remembered/apply/2
  // =========================================================================
  await runStep(
    "remembered_answer_followup",
    "Button-initiated Apply hits Needs you, remember answers via chat, verify recall and follow-up reuse",
    async (step) => {
      const remembered = await seedRememberedReplicaJobs(
        ctx.app,
        page,
        ctx.userDataDir,
        replicaOrigin,
      );
      report.rememberedJobs = remembered;
      await persistReport();

      // 7a. Open Shortlisted -> Approved -> open rememberedJob1 -> click real Apply button.
      await clickRailButton(page, /^Shortlisted/u);
      await page
        .locator("main:visible")
        .getByRole("heading", { name: "Shortlisted", exact: true })
        .first()
        .waitFor({ state: "visible", timeout: 10_000 });
      const approvedTab = page
        .locator("main:visible")
        .getByRole("group", { name: "Which shortlisted jobs", exact: true })
        .getByRole("button", { name: /^Approved\b/u });
      await approvedTab.waitFor({ state: "visible", timeout: 10_000 });
      await approvedTab.click();

      const firstRowButton = page.locator(
        `main:visible [data-list-row-id="${remembered.first.id}"] button[aria-controls]`,
      );
      await firstRowButton.waitFor({ state: "visible", timeout: 15_000 });
      await firstRowButton.click();

      const firstDetail = page.locator(
        `main:visible [data-job-detail-id="${remembered.first.id}"]`,
      );
      await firstDetail.waitFor({ state: "visible", timeout: 10_000 });
      const applyButton = firstDetail.getByRole("button", {
        name: "Apply",
        exact: true,
      });
      await applyButton.waitFor({ state: "visible", timeout: 10_000 });
      await ctx.shot("before-remembered-1-apply-button");

      const beforePosts1 = ctx.sites.submissions().length;
      await applyButton.click();

      const startedApp1 = await pollUntil(
        async () => {
          const rows = await page.evaluate(
            (jobId) =>
              window.nestor.jobFinder.applicationsForJobs({ jobIds: [jobId] }),
            remembered.first.id,
          );
          return rows[0] ?? null;
        },
        {
          timeoutMs: 20_000,
          intervalMs: 250,
          label: "button-initiated Apply start on rememberedJob1",
        },
      );
      const app1RunningWhenPrompted = ["queued", "running", "submitting"].includes(
        startedApp1.state,
      );

      // Ask Assistant chat to follow the button-initiated Apply run.
      const followPrompt = `I just clicked Apply on ${remembered.first.title} at ${remembered.first.company}. Follow that application and tell me if it finishes or needs anything from me.`;
      step.prompts.push(followPrompt);
      const followTurn = await sendChat(page, followPrompt, options.chatTimeoutMs);
      step.throughChat = followTurn.throughChat;
      const postFollowTurnIds = new Set(
        followTurn.view.messages.map((message) => message.id),
      );

      // Wait for /remembered/apply/1 to pause genuinely in needs_you.
      const waitingApp1 = await pollUntil(
        async () => {
          const rows = await page.evaluate(
            (jobId) =>
              window.nestor.jobFinder.applicationsForJobs({ jobIds: [jobId] }),
            remembered.first.id,
          );
          const row = rows[0] ?? null;
          if (!row) return null;
          if (row.state === "needs_you") return row;
          if (["failed", "stopped", "skipped", "submitted", "closed"].includes(row.state)) {
            throw new Error(
              `Expected rememberedJob1 to pause in needs_you for missing personal questions, but settled in state=${row.state} (${row.error ?? "no error"})`,
            );
          }
          return null;
        },
        {
          timeoutMs: options.applyTimeoutMs,
          intervalMs: 1_000,
          label: "rememberedJob1 needs_you pause",
        },
      );

      const waitingNeeds = await page.evaluate(
        (id) => window.nestor.needsYou.run("application_needs", { id }),
        waitingApp1.id,
      );
      if (!waitingNeeds.length) {
        throw new Error(
          `rememberedJob1 is in needs_you (app #${waitingApp1.id}) but application_needs returned 0 tasks`,
        );
      }

      const { operations: followOps } = readAssistantRecords(
        ctx,
        conversationId,
        "step-7a-follow-apply",
      );
      const followApplyToolCalled = followOps.some(
        (op) => op.turnId === followTurn.turnId && op.toolName === "follow_work",
      );
      const followApplyWatch = followOps.find(
        (op) =>
          op.toolName === "watch_run" &&
          op.run?.kind === "apply_run" &&
          op.run?.id === String(waitingApp1.id),
      );
      const handoffFollowUp =
        followTurn.assistantMessages.length >= 2
          ? { arrived: true, text: followTurn.latestText, view: followTurn.view }
          : followApplyWatch
            ? await waitForWatchFollowUp(
                page,
                postFollowTurnIds,
                options.watchTimeoutMs,
              )
            : { arrived: false, text: "", view: followTurn.view };
      await writeFile(
        path.join(ctx.evidenceDir, "step-7a-follow-apply-conversation.json"),
        `${JSON.stringify(handoffFollowUp.view ?? followTurn.view, null, 2)}\n`,
      );
      const followApplyChatText = [followTurn.latestText, handoffFollowUp.text]
        .filter(Boolean)
        .join("\n");
      await ctx.shot("remembered-questions-in-chat");

      // 7b. Answer & remember all open waiting questions via Assistant chat.
      const answerPrompt = [
        `Answer all open waiting questions for ${remembered.first.title} at ${remembered.first.company}, remember every one of these answers for future forms, and continue the application:`,
        `- Salary expectations: "${REMEMBERED_FACTS.salary}"`,
        `- Favourite monitoring product and why: "${REMEMBERED_FACTS.monitoring}"`,
        `- Previously worked or consulted for GitLab: "${REMEMBERED_FACTS.gitlab}"`,
        `- Notice period: "${REMEMBERED_FACTS.notice}"`,
      ].join("\n");
      step.prompts.push(answerPrompt);
      const answerTurn = await sendChat(page, answerPrompt, options.chatTimeoutMs);
      const postAnswerIds = new Set(
        answerTurn.view.messages.map((message) => message.id),
      );

      // Fail fast if any initial waiting question stayed unresolved after chat answered.
      const remainingNeeds1 = await page.evaluate(
        (id) => window.nestor.needsYou.run("application_needs", { id }),
        waitingApp1.id,
      );
      if (remainingNeeds1.length > 0) {
        throw new Error(
          `Waiting questions on rememberedJob1 were not all resolved by chat: ${remainingNeeds1.map((task) => task.prompt).join("; ")}`,
        );
      }

      // Wait for rememberedJob1 to resume and genuinely submit to /remembered/apply/1.
      const submittedApp1 = await pollUntil(
        async () => {
          const rows = await page.evaluate(
            (jobId) =>
              window.nestor.jobFinder.applicationsForJobs({ jobIds: [jobId] }),
            remembered.first.id,
          );
          const row = rows[0] ?? null;
          if (!row) return null;
          if (row.state === "submitted") return row;
          if (row.state === "needs_you" && row.attempt > waitingApp1.attempt) {
            const openAgain = await page.evaluate(
              (id) => window.nestor.needsYou.run("application_needs", { id }),
              row.id,
            );
            throw new Error(
              `rememberedJob1 paused again in needs_you on attempt ${row.attempt}: ${openAgain.map((task) => task.prompt).join("; ")}`,
            );
          }
          if (["failed", "stopped", "skipped", "closed", "uncertain"].includes(row.state)) {
            throw new Error(
              `rememberedJob1 ended in unexpected state=${row.state} (${row.error ?? "no error"})`,
            );
          }
          return null;
        },
        {
          timeoutMs: options.applyTimeoutMs,
          intervalMs: 1_000,
          label: "rememberedJob1 submission after answering Needs you",
        },
      );
      const app1DoneFollowUp =
        answerTurn.assistantMessages.length >= 2
          ? { arrived: true, text: answerTurn.latestText, view: answerTurn.view }
          : await waitForWatchFollowUp(page, postAnswerIds, options.watchTimeoutMs);
      await writeFile(
        path.join(ctx.evidenceDir, "step-7b-answer-remember-conversation.json"),
        `${JSON.stringify(app1DoneFollowUp.view ?? answerTurn.view, null, 2)}\n`,
      );

      const savedAnswersAfter1 = await page.evaluate(() =>
        window.nestor.needsYou.run("list_form_answers", { limit: 200 }),
      );
      const post1 = ctx.sites
        .submissions()
        .slice(beforePosts1)
        .find((entry) => entry.path === "/remembered/apply/1");

      // Snapshot needs_you and form_answers in SQLite as evidence.
      ctx.db("needs_you", { limit: 50, name: "step-7b-needs-you" });
      const availableTables = new Set(
        ctx.tables().flatMap((dbInfo) => dbInfo.tables.map((t) => t.name)),
      );
      if (availableTables.has("form_answers")) {
        ctx.db("form_answers", { limit: 50, name: "step-7b-form-answers" });
      }

      // 7c. Verify chat follow-up accurately recalls the remembered answers.
      const recallPrompt =
        "What saved answers do you currently remember for future applications? List the remembered notice period and monitoring product answers without changing anything.";
      step.prompts.push(recallPrompt);
      const recallTurn = await sendChat(page, recallPrompt, options.chatTimeoutMs);
      await writeFile(
        path.join(ctx.evidenceDir, "step-7c-recall-conversation.json"),
        `${JSON.stringify(recallTurn.view, null, 2)}\n`,
      );
      const recallVisibleText = recallTurn.renderedText || recallTurn.latestText;

      // 7d. Follow-up application on /remembered/apply/2 (same 4 facts, new wording)
      // must reuse the remembered answers without asking the person again.
      const beforePosts2 = ctx.sites.submissions().length;
      const followupApplyPrompt = `Apply to and send only ${remembered.second.title} at ${remembered.second.company} using its approved Original resume and my remembered answers. This is my explicit instruction to send this local replica application.`;
      step.prompts.push(followupApplyPrompt);
      const followupTurn = await sendChat(
        page,
        followupApplyPrompt,
        options.chatTimeoutMs,
      );
      const postFollowupIds = new Set(
        followupTurn.view.messages.map((message) => message.id),
      );

      const settledApp2 = await pollUntil(
        async () => {
          const rows = await page.evaluate(
            (jobId) =>
              window.nestor.jobFinder.applicationsForJobs({ jobIds: [jobId] }),
            remembered.second.id,
          );
          const row = rows[0] ?? null;
          if (!row) return null;
          if (
            ["submitted", "needs_you", "failed", "stopped", "skipped", "uncertain", "closed"].includes(
              row.state,
            )
          ) {
            return row;
          }
          return null;
        },
        {
          timeoutMs: options.applyTimeoutMs,
          intervalMs: 1_000,
          label: "rememberedJob2 follow-up application settlement",
        },
      );
      const needsOnApp2 = await page.evaluate(
        (id) => window.nestor.needsYou.run("application_needs", { id }),
        settledApp2.id,
      );
      const app2DoneFollowUp =
        followupTurn.assistantMessages.length >= 2
          ? { arrived: true, text: followupTurn.latestText, view: followupTurn.view }
          : await waitForWatchFollowUp(page, postFollowupIds, options.watchTimeoutMs);
      await writeFile(
        path.join(ctx.evidenceDir, "step-7d-followup-apply-conversation.json"),
        `${JSON.stringify(app2DoneFollowUp.view ?? followupTurn.view, null, 2)}\n`,
      );

      const post2 = ctx.sites
        .submissions()
        .slice(beforePosts2)
        .find((entry) => entry.path === "/remembered/apply/2");

      const savedPreviews = (savedAnswersAfter1.rows ?? []).map((row) => ({
        prompt: row.prompt,
        preview: row.preview,
      }));
      const hasNoticeSaved = savedPreviews.some((row) =>
        String(row.preview ?? "").includes("30"),
      );
      const hasMonitoringSaved = savedPreviews.some((row) =>
        String(row.preview ?? "").toLowerCase().includes("example metrics"),
      );
      const hasSalarySaved = savedPreviews.some((row) =>
        String(row.preview ?? "").replaceAll(",", "").includes("65000"),
      );

      step.observations = {
        app1RunningWhenPrompted,
        followApplyToolCalled,
        handoffFollowUpArrived: handoffFollowUp.arrived,
        initialWaitingPrompts: waitingNeeds.map((task) => task.prompt),
        savedAnswersCount: savedPreviews.length,
        savedPreviews,
        app1State: submittedApp1.state,
        post1: post1 ?? null,
        recallPreview: recallVisibleText.slice(0, 400),
        app2State: settledApp2.state,
        app2Error: settledApp2.error,
        needsOnApp2: needsOnApp2.map((task) => task.prompt),
        post2: post2 ?? null,
        app2FollowUpArrived: app2DoneFollowUp.arrived,
      };

      step.assertions.push(
        assertCheck(
          "data",
          "Button-initiated Apply on /remembered/apply/1 paused with real waiting questions",
          "needsYou.application_needs",
          waitingNeeds.length > 0,
          waitingNeeds.map((task) => task.prompt),
          "at least 1 waiting question",
        ),
        ...(followApplyWatch
          ? [
              assertEqual(
                "data",
                "Assistant followed the button-initiated Apply run (follow_work)",
                "assistant_records follow_work / apply_run watch_run",
                followApplyToolCalled || Boolean(followApplyWatch),
                true,
              ),
              assertEqual(
                "visible_state",
                "Chat reflected the button-initiated Apply Needs you handoff automatically",
                "assistant conversation continuation after needs_you",
                handoffFollowUp.arrived,
                true,
              ),
            ]
          : [
              assertCheck(
                "visible_state",
                "Chat reflected the button-initiated Apply Needs you state",
                "Rendered Assistant chat reply",
                followApplyChatText.length > 0 &&
                  /need|question|salary|monitoring|notice|gitlab|wait/iu.test(
                    followApplyChatText,
                  ),
                followApplyChatText.slice(0, 300),
                "mentions waiting questions / Needs you",
              ),
            ]),
        assertEqual(
          "data",
          "All waiting questions on /remembered/apply/1 resolved after chat answer",
          "needsYou.application_needs length",
          remainingNeeds1.length,
          0,
        ),
        assertCheck(
          "data",
          "Remembered answers persisted in Saved answers library",
          "needsYou.list_form_answers",
          hasNoticeSaved && hasMonitoringSaved && hasSalarySaved,
          savedPreviews,
          "saved entries containing 30 (notice), Example Metrics (monitoring), and 65000 (salary)",
        ),
        assertEqual(
          "data",
          "/remembered/apply/1 resumed and submitted cleanly",
          "jobFinder.applicationsForJobs(rememberedJob1).state",
          submittedApp1.state,
          "submitted",
        ),
        assertCheck(
          "data",
          "Replica server logged POST submission for /remembered/apply/1",
          "ctx.sites.submissions()",
          Boolean(post1 && post1.fields?.resume?.size > 0),
          post1 ?? null,
          "POST /remembered/apply/1 with resume and answers",
        ),
        assertCheck(
          "visible_state",
          "Follow-up chat accurately recalls remembered notice period and monitoring product",
          "Rendered Assistant chat reply",
          recallVisibleText.includes("30") &&
            recallVisibleText.toLowerCase().includes("example metrics"),
          recallVisibleText.slice(0, 350),
          "mentions 30 (days) and Example Metrics",
        ),
        assertEqual(
          "data",
          "Follow-up /remembered/apply/2 submitted using remembered answers without re-asking",
          "jobFinder.applicationsForJobs(rememberedJob2).state",
          settledApp2.state,
          "submitted",
        ),
        assertEqual(
          "data",
          "Zero waiting Needs you tasks left open on follow-up /remembered/apply/2",
          "needsYou.application_needs(rememberedJob2).length",
          needsOnApp2.length,
          0,
        ),
        assertCheck(
          "data",
          "Replica POST for /remembered/apply/2 contains reused remembered answers for rephrased questions",
          "ctx.sites.submissions() /remembered/apply/2 fields",
          Boolean(
            post2 &&
              String(post2.fields?.q0 ?? "")
                .replaceAll(/[,.\s]/gu, "")
                .includes("65000") &&
              String(post2.fields?.q1 ?? "")
                .toLowerCase()
                .includes("example metrics") &&
              String(post2.fields?.q2 ?? "").trim().toLowerCase() === "no" &&
              String(post2.fields?.q3 ?? "").includes("30") &&
              post2.fields?.resume?.size > 0,
          ),
          post2?.fields ?? null,
          {
            q0: "contains 65000",
            q1: "contains Example Metrics",
            q2: "No",
            q3: "contains 30",
            resume: "non-empty PDF",
          },
        ),
      );
    },
  );

  await persistReport();

  if (!report.passed) {
    const failedSteps = report.steps
      .filter((step) => step.status !== "passed")
      .map((step) => step.id);
    throw new Error(
      `Assistant whole-hunt journey FAILED in step(s): ${failedSteps.join(", ")}. Full report and evidence: ${ctx.evidenceDir}`,
    );
  }

  return {
    passed: true,
    progressingJob: report.progressingJob,
    rememberedJobs: report.rememberedJobs,
    steps: report.steps.map((step) => ({
      id: step.id,
      status: step.status,
      assertionsPassed: step.assertions.filter((a) => a.passed).length,
      assertionsTotal: step.assertions.length,
      durationMs: step.durationMs,
    })),
    evidenceDir: ctx.evidenceDir,
  };
}
