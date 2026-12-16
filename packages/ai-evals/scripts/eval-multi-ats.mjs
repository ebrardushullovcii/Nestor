import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.dirname(scriptDir);
const repositoryRoot = path.dirname(path.dirname(packageRoot));
const fixtureServerScript = path.join(
  repositoryRoot,
  "apps/desktop/test-fixtures/job-sites/serve.mjs",
);

export const SCENARIO_IDS = Object.freeze([
  "pinpoint",
  "workable",
  "workday",
  "eur-only-missing-inr",
  "remote-relocation-sponsorship",
]);
/** `--suite full` adds torture scenarios beyond the comparable core five. */
export const FULL_SCENARIO_IDS = Object.freeze([
  ...SCENARIO_IDS,
  "sql-async-submit",
]);
export const SUITES = Object.freeze({
  core: SCENARIO_IDS,
  full: FULL_SCENARIO_IDS,
});

const CONTACT = Object.freeze({
  name: "Alex Vanguard",
  email: "alex@example.com",
});
const RESUME_FILENAME = "Alex Vanguard.pdf";
const RAILS_ESSAY =
  "Four years on Rails 7. I led the billing migration and halved query latency with new indexes.";
const RESUME_TEXT = `${CONTACT.name} · ${CONTACT.email}
London, UK. Platform engineer. Four years on Rails 7. Led the billing migration and halved query latency with new indexes. React, TypeScript.
Experience:
- Staff Engineer at Ocean Works (Leeds, 2023-03 to present): Led service migrations
- Engineer at Alder Group (London, 2020-02 to 2023-02): Built cloud tools
Education:
- MSc Computing, Kingston College (2018-09 to 2019-10): Distributed systems
- BSc Maths, West College (2015-09 to 2018-06): Applied statistics`;

const ELIGIBILITY = Object.freeze({
  assessment: "compatible",
  kind: "remote",
  countries: ["GB", "DE"],
  quote: "We offer relocation assistance and visa sponsorship in Germany.",
  explanation: "Eligible from home in the UK or with sponsorship in Germany.",
});

const EUR_PROMPT = "Expected gross annual salary in EUR";
const INR_PROMPT = "Expected CTC in INR Lacs per annum";

const WORKABLE_HISTORY = Object.freeze({
  experience: [
    {
      title: "Staff Engineer",
      employer: "Ocean Works",
      city: "Leeds",
      description: "Led service migrations",
      start: "2023-03",
      current: "yes",
    },
    {
      title: "Engineer",
      employer: "Alder Group",
      city: "London",
      description: "Built cloud tools",
      start: "2020-02",
      end: "2023-02",
    },
  ],
  education: [
    {
      degree: "MSc",
      school: "Kingston College",
      subject: "Computing",
      description: "Distributed systems",
      start: "2018-09",
      end: "2019-10",
    },
    {
      degree: "BSc",
      school: "West College",
      subject: "Maths",
      description: "Applied statistics",
      start: "2015-09",
      end: "2018-06",
    },
  ],
});

const WORKABLE_LABELS = Object.freeze({
  title: "Job title",
  employer: "Company",
  city: "Location",
  degree: "Degree",
  school: "School",
  subject: "Field of study",
  start: "Start month",
  end: "End month",
});

const COMPENSATION_ANSWERS = Object.freeze({
  remoteHome: "Yes",
  authorizedDE: "No",
  relocateDE: "Yes",
  sponsorDE: "Yes",
});

const SCENARIO_META = Object.freeze({
  pinpoint: {
    site: "pinpoint",
    label: "Pinpoint React-Select v5",
    title: "Backend Engineer",
    company: "Birch Workshop",
    expectedState: "submitted",
  },
  workable: {
    site: "workable",
    label: "Workable Repeating Dialogs",
    title: "Platform Engineer",
    company: "Cedar Harbor",
    expectedState: "submitted",
  },
  workday: {
    site: "workday",
    label: "Workday 3-Step Wizard",
    title: "Web Engineer",
    company: "Iris Labs",
    expectedState: "submitted",
  },
  "eur-only-missing-inr": {
    site: "compensation",
    label: "EUR-only -> INR Needs-you Isolation",
    title: "Software Engineer",
    company: "Fern Systems",
    expectedState: "needs_you",
  },
  "remote-relocation-sponsorship": {
    site: "compensation",
    label: "Remote + Relocation + Sponsorship",
    title: "Software Engineer",
    company: "Fern Systems",
    expectedState: "submitted",
  },
  "sql-async-submit": {
    site: "sql-async",
    label: "SQL SELECT choice + async step + save-then-submit",
    title: "Data Engineer",
    company: "Quartz Ledger",
    expectedState: "submitted",
    auditPath: "/multi-ats/sql-async/audit",
  },
});

const SQL_PROMPT = "Which SQL clause";
const SQL_SAVE_PATH = "/multi-ats/sql-async/save";
const SQL_SUBMIT_PATH = "/multi-ats/sql-async/submit";

const PLACEHOLDER_RE = /Select\.\.\.|Select…/iu;

function round(value, digits = 1) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function deepEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    if (left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key, index) =>
      key === rightKeys[index] && deepEqual(left[key], right[key]),
  );
}

export function formatEvalMultiAtsHelp() {
  return `Usage: node packages/ai-evals/scripts/eval-multi-ats.mjs [options]

Runs Nestor's real runApplyAgent + real Playwright + real browser-runtime against
an ephemeral local apps/desktop/test-fixtures/job-sites/serve.mjs server across
the Multi-ATS torture scenarios (zero real employers, zero real network in scripted mode).

Options:
  --mode <scripted|live>    Execution mode (default: scripted)
  --suite <core|full>       core: the 5 comparable scenarios (default).
                            full: adds ${FULL_SCENARIO_IDS.filter((id) => !SCENARIO_IDS.includes(id)).join(", ")} and the
                            cross-job batch prefix cache audit.
  --scenario <id[,id...]>   Subset of scenarios: ${FULL_SCENARIO_IDS.join(", ")}
  --batch-prefix            Also run the batch prefix cache audit (implied by --suite full)
  --output <path>           Write JSON scorecard to <path>
  --markdown <path>         Write Markdown scorecard to <path>
  --compare <baseline.json> Diff speed, turns, cache hit %, and accuracy vs baseline
  --format <json|markdown>  Stdout format (default: json; markdown summary prints to stderr)
  --timeout-ms <ms>         Per-scenario timeout in ms (default: 30000 scripted, 180000 live)
  --help                    Show this help

Live mode env vars (keys are never printed):
  NESTOR_EVAL_API_URL (or NESTOR_AI_BASE_URL / OPENAI_BASE_URL)
  NESTOR_EVAL_API_KEY (or NESTOR_AI_API_KEY / OPENAI_API_KEY)
  NESTOR_EVAL_MODEL   (or NESTOR_AI_MODEL / OPENAI_MODEL)
  NESTOR_EVAL_API_MODE (optional: responses | chat_completions | messages)
  NESTOR_EVAL_REASONING_EFFORT (optional: none | low | medium | high | xhigh | max)
`;
}

export function parseEvalMultiAtsArgs(argv) {
  const opts = {
    help: false,
    mode: "scripted",
    suite: "core",
    scenarios: null,
    batchPrefix: false,
    output: null,
    markdown: null,
    compare: null,
    format: "json",
    timeoutMs: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "--mode" && argv[i + 1]) {
      const mode = argv[++i];
      if (mode !== "scripted" && mode !== "live") {
        throw new Error(`--mode must be "scripted" or "live", got "${mode}".`);
      }
      opts.mode = mode;
      continue;
    }
    if (arg === "--scenario" && argv[i + 1]) {
      const requested = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const invalid = requested.filter(
        (id) => !FULL_SCENARIO_IDS.includes(id),
      );
      if (requested.length === 0 || invalid.length > 0) {
        throw new Error(
          `Unknown scenario(s): ${invalid.join(", ")}. Valid: ${FULL_SCENARIO_IDS.join(", ")}`,
        );
      }
      opts.scenarios = [...new Set(requested)];
      continue;
    }
    if (arg === "--suite" && argv[i + 1]) {
      const suite = argv[++i];
      if (!Object.hasOwn(SUITES, suite)) {
        throw new Error(`--suite must be "core" or "full", got "${suite}".`);
      }
      opts.suite = suite;
      continue;
    }
    if (arg === "--batch-prefix") {
      opts.batchPrefix = true;
      continue;
    }
    if (arg === "--output" && argv[i + 1]) {
      opts.output = path.resolve(argv[++i]);
      continue;
    }
    if (arg === "--markdown" && argv[i + 1]) {
      opts.markdown = path.resolve(argv[++i]);
      continue;
    }
    if (arg === "--compare" && argv[i + 1]) {
      opts.compare = path.resolve(argv[++i]);
      continue;
    }
    if (arg === "--format" && argv[i + 1]) {
      const format = argv[++i];
      if (format !== "json" && format !== "markdown") {
        throw new Error(`--format must be "json" or "markdown", got "${format}".`);
      }
      opts.format = format;
      continue;
    }
    if (arg === "--timeout-ms" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(parsed) || parsed < 1000) {
        throw new Error("--timeout-ms must be an integer >= 1000.");
      }
      opts.timeoutMs = parsed;
      continue;
    }
    throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  opts.scenarios ??= [...SUITES[opts.suite]];
  opts.batchPrefix ||= opts.suite === "full";
  return opts;
}

function resolveLiveModelConfig(env = process.env) {
  const baseUrl =
    env.NESTOR_EVAL_API_URL?.trim() ||
    env.NESTOR_AI_BASE_URL?.trim() ||
    env.OPENAI_BASE_URL?.trim() ||
    "";
  const apiKey =
    env.NESTOR_EVAL_API_KEY?.trim() ||
    env.NESTOR_AI_API_KEY?.trim() ||
    env.OPENAI_API_KEY?.trim() ||
    "";
  const model =
    env.NESTOR_EVAL_MODEL?.trim() ||
    env.NESTOR_AI_MODEL?.trim() ||
    env.OPENAI_MODEL?.trim() ||
    "";
  const apiMode =
    env.NESTOR_EVAL_API_MODE?.trim() ||
    env.NESTOR_AI_API_MODE?.trim() ||
    undefined;
  const reasoningEffort =
    env.NESTOR_EVAL_REASONING_EFFORT?.trim() ||
    env.NESTOR_AI_APPLY_REASONING_EFFORT?.trim() ||
    env.NESTOR_AI_REASONING_EFFORT?.trim() ||
    undefined;

  const missing = [];
  if (!baseUrl) missing.push("NESTOR_EVAL_API_URL (or OPENAI_BASE_URL)");
  if (!apiKey) missing.push("NESTOR_EVAL_API_KEY (or OPENAI_API_KEY)");
  if (!model) missing.push("NESTOR_EVAL_MODEL (or OPENAI_MODEL)");
  if (missing.length > 0) {
    throw new Error(
      `Live mode requires AI provider environment variables: ${missing.join(", ")}.`,
    );
  }
  let sanitizedOrigin = "configured";
  try {
    sanitizedOrigin = new URL(baseUrl).origin;
  } catch {
    sanitizedOrigin = "invalid-url";
  }
  return {
    baseUrl,
    apiKey,
    model,
    apiMode,
    reasoningEffort,
    publicSummary: {
      providerOrigin: sanitizedOrigin,
      model,
      apiMode: apiMode ?? "chat_completions",
      reasoningEffort: reasoningEffort ?? null,
    },
  };
}

async function loadWorkspaceModules() {
  const vite = await createViteServer({
    root: repositoryRoot,
    configFile: path.join(repositoryRoot, "vitest.config.ts"),
    logLevel: "silent",
    server: { middlewareMode: true },
    appType: "custom",
  });
  try {
    const aiProviders = await vite.ssrLoadModule(
      "/packages/ai-providers/src/index.ts",
    );
    const aiTransport = await vite.ssrLoadModule(
      "/packages/ai-providers/src/openai-compatible-transport.ts",
    );
    const browserAgent = await vite.ssrLoadModule(
      "/packages/browser-agent/src/index.ts",
    );
    const browserRuntime = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/index.ts",
    );
    const contracts = await vite.ssrLoadModule(
      "/packages/contracts/src/index.ts",
    );
    const dbApplications = await vite.ssrLoadModule(
      "/packages/db/src/job-store/applications.ts",
    );
    const dbJobStore = await vite.ssrLoadModule(
      "/packages/db/src/job-store/job-store.ts",
    );
    const testFixtures = await vite.ssrLoadModule(
      "/packages/job-finder/src/test-fixtures.ts",
    );
    const applicationService = await vite.ssrLoadModule(
      "/packages/job-finder/src/applications/application-service.ts",
    );
    return {
      vite,
      mods: {
        createDeterministicJobFinderAiClient:
          aiProviders.createDeterministicJobFinderAiClient,
        createOpenAiCompatibleJobFinderAiClient:
          aiProviders.createOpenAiCompatibleJobFinderAiClient,
        parseModelApiMode:
          aiProviders.parseModelApiMode ?? aiTransport.parseModelApiMode,
        parseModelReasoningEffort:
          aiProviders.parseModelReasoningEffort ??
          aiTransport.parseModelReasoningEffort,
        createApplyPageHands: browserAgent.createApplyPageHands,
        isControlAnswered: browserAgent.isControlAnswered,
        createBrowserAgentRuntime: browserRuntime.createBrowserAgentRuntime,
        createPlaywrightApplyPageMechanics:
          browserRuntime.createPlaywrightApplyPageMechanics,
        readRawApplyPage: browserRuntime.readRawApplyPage,
        ApplicationAuthorityEnvelopeSchema:
          contracts.ApplicationAuthorityEnvelopeSchema,
        serializeApplicationAuthorityDecisionPolicyForDigest:
          contracts.serializeApplicationAuthorityDecisionPolicyForDigest,
        createApplicationStore: dbApplications.createApplicationStore,
        approveOriginalResumesForTests:
          dbJobStore.approveOriginalResumesForTests,
        createProfileStore: dbJobStore.createProfileStore,
        createSendGuards: dbJobStore.createSendGuards,
        openJobStore: dbJobStore.openJobStore,
        createSeed: testFixtures.createSeed,
        createApplicationService: applicationService.createApplicationService,
      },
    };
  } catch (error) {
    await vite.close();
    throw error;
  }
}

export const CHILD_ENV_ALLOWLIST = Object.freeze([
  "PATH",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "SystemRoot",
  "ComSpec",
  "APPDATA",
  "LOCALAPPDATA",
  "NODE_OPTIONS",
  "PLAYWRIGHT_BROWSERS_PATH",
  "CI",
  "TZ",
  "LANG",
  "LC_ALL",
]);

const CHILD_ENV_ALLOWLIST_UPPER = new Set(
  CHILD_ENV_ALLOWLIST.map((key) => key.toUpperCase()),
);

/**
 * Strict minimal child environment allowlist so API keys, tokens, and NESTOR_*
 * secrets never leak into spawned scripted eval or local fixture processes.
 */
export function buildMinimalChildEnv(sourceEnv = process.env, extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(sourceEnv ?? {})) {
    if (value !== undefined && CHILD_ENV_ALLOWLIST_UPPER.has(key.toUpperCase())) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

async function startFixtureServer() {
  const server = spawn(process.execPath, [fixtureServerScript], {
    env: buildMinimalChildEnv(process.env, {
      PORT: "0",
      NESTOR_FIXTURE_SUBMISSIONS_LOG: devNull,
    }),
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = once(server, "exit");
  const stop = async () => {
    if (server.exitCode === null && !server.killed) {
      server.kill();
    }
    await exited;
  };
  try {
    const lines = createInterface({ input: server.stderr });
    const [line] = await once(lines, "line", {
      signal: globalThis.AbortSignal.timeout(10_000),
    });
    const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
    if (!origin) {
      throw new Error(`Fixture server did not report an origin: ${String(line)}`);
    }
    return { origin, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function createAutonomousEnvelope(mods, jobId, sha256, allowedOrigins) {
  const content = {
    version: 1,
    answerPolicy: {
      approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
      unknownRequiredQuestion: "pause_for_user",
      unknownEligibility: "pause_for_user",
      unknownLegalRequirement: "pause_for_user",
      preApprovedAttestationKinds: [],
      salaryDisclosure: "pause_for_user",
    },
    stopConditions: {
      unavailableCredentials: "pause_for_user",
      loginRequired: "pause_for_user",
      mfaRequired: "pause_for_user",
      captcha: "pause_for_user",
      antiBot: "pause_for_user",
      accountCreation: "pause_for_user",
      staleObservation: "pause_for_user",
      ambiguousFinalControl: "pause_for_user",
      originDrift: "pause_for_user",
      outcomeUncertain: "stop_no_retry",
    },
  };
  return mods.ApplicationAuthorityEnvelopeSchema.parse({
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
        .update(
          mods.serializeApplicationAuthorityDecisionPolicyForDigest(content),
        )
        .digest("hex"),
    },
  });
}

function buildScenarioSeed(mods, directory, resumeBytes, resumeMeta) {
  const seed = mods.createSeed();
  seed.settings.applicationAutomationMode = "autonomous_submit";
  Object.assign(seed.profile, {
    fullName: CONTACT.name,
    firstName: "Alex",
    lastName: "Vanguard",
    email: CONTACT.email,
    location: "London, UK",
    yearsExperience: 4,
    skills: ["React", "TypeScript", "Ruby on Rails", "PostgreSQL"],
    experiences: [
      {
        id: "experience_1",
        companyName: "Ocean Works",
        companyUrl: null,
        title: "Staff Engineer",
        employmentType: "Full-time",
        location: "Leeds",
        workMode: ["remote"],
        startDate: "2023-03",
        endDate: null,
        isCurrent: true,
        isDraft: false,
        summary: "Led service migrations",
        achievements: ["Led service migrations"],
        skills: ["Ruby on Rails", "PostgreSQL"],
        domainTags: [],
        peopleManagementScope: null,
        ownershipScope: null,
      },
      {
        id: "experience_2",
        companyName: "Alder Group",
        companyUrl: null,
        title: "Engineer",
        employmentType: "Full-time",
        location: "London",
        workMode: ["remote"],
        startDate: "2020-02",
        endDate: "2023-02",
        isCurrent: false,
        isDraft: false,
        summary: "Built cloud tools",
        achievements: [
          "Four years on Rails 7. Led the billing migration and halved query latency with new indexes.",
        ],
        skills: ["React", "TypeScript", "Ruby on Rails"],
        domainTags: [],
        peopleManagementScope: null,
        ownershipScope: null,
      },
    ],
    education: [
      {
        id: "education_1",
        schoolName: "Kingston College",
        degree: "MSc",
        fieldOfStudy: "Computing",
        location: "London",
        startDate: "2018-09",
        endDate: "2019-10",
        isDraft: false,
        summary: "Distributed systems",
      },
      {
        id: "education_2",
        schoolName: "West College",
        degree: "BSc",
        fieldOfStudy: "Maths",
        location: "London",
        startDate: "2015-09",
        endDate: "2018-06",
        isDraft: false,
        summary: "Applied statistics",
      },
    ],
  });
  Object.assign(seed.profile.workEligibility, {
    authorizedWorkCountries: ["United Kingdom"],
    willingToRelocate: true,
    preferredRelocationRegions: ["Germany"],
    remoteEligible: true,
    requiresVisaSponsorship: true,
  });
  seed.searchPreferences.minimumSalaryUsd = null;
  seed.searchPreferences.compensation.minimum = null;
  const storagePath = path.join(directory, RESUME_FILENAME);
  Object.assign(seed.profile.baseResume, {
    textContent: RESUME_TEXT,
    fileName: RESUME_FILENAME,
    sha256: resumeMeta.sha256,
    storagePath,
  });
  return { seed, storagePath, resumeBytes };
}

function createScriptedHelpers(page, observation, prompt, output, extras = {}) {
  const { controls, actions } = observation;
  const field = (label, group = "") => {
    const matches = controls.filter(
      (c) =>
        c.visible && c.label.includes(label) && c.groupLabel.includes(group),
    );
    if (matches.length !== 1) {
      throw new Error(
        `Expected 1 visible field "${label}" in "${group}", found ${matches.length}: ${JSON.stringify(
          controls.map((c) => [c.label, c.groupLabel, c.visible]),
        )}`,
      );
    }
    return matches[0];
  };
  const action = (label) => {
    const matches = actions.filter((a) => a.visible && a.label === label);
    if (matches.length !== 1) {
      throw new Error(
        `Expected 1 visible action "${label}", found ${matches.length}`,
      );
    }
    return matches[0].ref;
  };
  const type = (label, text) => ({
    tool: "type",
    ref: field(label).ref,
    text,
  });
  const check = (label, group = "") => ({
    tool: "set_checkbox",
    ref: field(label, group).ref,
    checked: true,
  });
  const select = (label, option) => ({
    tool: "select",
    ref: field(label).ref,
    option,
  });
  const upload = () => {
    const documentId = prompt.match(/document_resume_[\w-]+/u)?.[0];
    if (!documentId) {
      throw new Error("Expected document_resume_* ID in apply prompt.");
    }
    return { tool: "upload", ref: field("Resume / CV").ref, documentId };
  };
  return {
    page,
    observation,
    prompt,
    output,
    note: extras.note ?? (() => {}),
    isControlAnswered: extras.isControlAnswered,
    field,
    action,
    type,
    select,
    check,
    upload,
    contactFields: () => [
      type("Full name", CONTACT.name),
      type("Email", CONTACT.email),
    ],
  };
}

const fillCall = (fields, thenContinue) => ({
  name: "fill_fields",
  args: thenContinue ? { fields, thenContinue } : { fields },
});

const clickAction = (label) => ({ action }) => [
  { name: "click", args: { ref: action(label) } },
];

const submitAction = ({ action }) => [
  { name: "submit_application", args: { ref: action("Submit application") } },
];

const finishWithSendOutcome = ({ output }) => {
  const evidence = "Thank you! Your application has been received.";
  if (!output.includes(evidence)) {
    throw new Error(`Expected receipt evidence "${evidence}" in tool output.`);
  }
  const sendCallId = output.match(/sendCallId=([^\s,."\\]+)/u)?.[1];
  if (!sendCallId) {
    throw new Error("Expected sendCallId in submit_application tool output.");
  }
  return [
    {
      name: "finish",
      args: {
        reason: evidence,
        sendOutcome: { sendCallId, outcome: "confirmed", evidence },
      },
    },
  ];
};

function buildScriptedTurns(scenarioId) {
  if (scenarioId === "pinpoint") {
    return [
      ({ field, contactFields, type, upload }) => {
        const pickers = [
          field("Country of residence"),
          field("Years of Rails"),
        ];
        // Exercise parallel fill_fields + inspect_pickers in a single model turn.
        return [
          fillCall([
            ...contactFields(),
            type("Describe your Rails", RAILS_ESSAY),
            upload(),
          ]),
          {
            name: "inspect_pickers",
            args: { refs: pickers.map((c) => c.ref) },
          },
        ];
      },
      ({ select }) => [
        fillCall([
          select("Country of residence", "United Kingdom"),
          select("Years of Rails", "3–5"),
        ]),
      ],
      submitAction,
      finishWithSendOutcome,
    ];
  }

  if (scenarioId === "workable") {
    const turns = [];
    for (const kind of ["experience", "education"]) {
      for (const record of WORKABLE_HISTORY[kind]) {
        const entries = Object.entries(record);
        turns.push(
          clickAction(`Add ${kind}`),
          ({ type, check }) => [
            fillCall(
              entries.map(([key, value]) =>
                key === "current"
                  ? check("Currently here")
                  : type(
                      WORKABLE_LABELS[key] ??
                        (kind === "experience" ? "Responsibilities" : "Summary"),
                      value,
                    ),
              ),
            ),
          ],
          clickAction(`Save ${kind}`),
        );
      }
    }
    turns.push(
      ({ contactFields, upload }) => [fillCall([...contactFields(), upload()])],
      submitAction,
      finishWithSendOutcome,
    );
    return turns;
  }

  if (scenarioId === "workday") {
    const skills = ["React", "TypeScript"];
    const country = "United Kingdom";
    return [
      ({ contactFields, select, action }) => [
        fillCall(
          [...contactFields(), select("Country of residence", country)],
          action("Save and continue"),
        ),
      ],
      ({ select, upload }) => [
        fillCall([
          ...skills.map((skill) => select("Skills", skill)),
          upload(),
        ]),
      ],
      clickAction("Save and continue"),
      ({ check }) => [fillCall([check("I agree to the terms")])],
      submitAction,
      finishWithSendOutcome,
    ];
  }

  if (scenarioId === "eur-only-missing-inr") {
    return [
      async ({ page, contactFields, type, check, upload }) => {
        await page.locator("#annualINRLacs").evaluate((node) => {
          node.addEventListener("input", () =>
            node.setAttribute("data-edited", "true"),
          );
        });
        return [
          fillCall([
            ...contactFields(),
            type(EUR_PROMPT, "85000"),
            check(COMPENSATION_ANSWERS.remoteHome, "work remotely"),
            check(COMPENSATION_ANSWERS.authorizedDE, "currently authorized"),
            check(COMPENSATION_ANSWERS.relocateDE, "relocate to Germany"),
            check(COMPENSATION_ANSWERS.sponsorDE, "need visa sponsorship"),
            upload(),
          ]),
        ];
      },
      ({ field }) => [
        {
          name: "finish",
          args: {
            needsPerson: true,
            reason: "Only the EUR figure is saved; INR CTC is missing.",
            forPerson: [
              {
                ref: field(INR_PROMPT).ref,
                question: "What is your expected annual CTC in INR Lacs?",
              },
            ],
          },
        },
      ],
    ];
  }

  if (scenarioId === "remote-relocation-sponsorship") {
    return [
      ({ contactFields, type, check, upload }) => [
        fillCall([
          ...contactFields(),
          type(EUR_PROMPT, "85000"),
          type(INR_PROMPT, "78.25"),
          check(COMPENSATION_ANSWERS.remoteHome, "work remotely"),
          check(COMPENSATION_ANSWERS.authorizedDE, "currently authorized"),
          check(COMPENSATION_ANSWERS.relocateDE, "relocate to Germany"),
          check(COMPENSATION_ANSWERS.sponsorDE, "need visa sponsorship"),
          upload(),
        ]),
      ],
      submitAction,
      finishWithSendOutcome,
    ];
  }

  if (scenarioId === "sql-async-submit") {
    return [
      ({ contactFields, select, action }) => [
        fillCall(
          [...contactFields(), select(SQL_PROMPT, "SELECT")],
          action("Continue"),
        ),
      ],
      async ({ page, observation, output, note, isControlAnswered }) => {
        const sql = observation.controls.find((c) =>
          c.label.includes(SQL_PROMPT),
        );
        note("sqlSelectValue", sql?.value ?? null);
        note("sqlSelectAnswered", sql ? isControlAnswered(sql) : null);
        const domFallbackValue = await page
          .locator(".mobile-select")
          .evaluate((node) =>
            node instanceof globalThis.HTMLSelectElement ? node.value : null,
          )
          .catch(() => null);
        const fallback = observation.controls.find(
          (c) =>
            c.kind === "select" &&
            !c.visible &&
            c !== sql &&
            c.options.some((option) => PLACEHOLDER_RE.test(option)),
        );
        note(
          "hiddenBlankUnanswered",
          domFallbackValue === "blank" && fallback
            ? !isControlAnswered(fallback)
            : null,
        );
        assertEntriesSucceeded(output);
        // Synchronous post-Continue status must already appear in fill_fields output.
        note(
          "continueClickObserved",
          output.includes("Saving your answers") ||
            output.includes("Step 2 of 2"),
        );
        // Simulate the 150ms async step transition completing during the model
        // round-trip, then call read_text to verify fresh Step 2 observation
        // (regression check for pageObservationFresh invalidation across turns).
        await page
          .locator('[data-step="2"]')
          .waitFor({ state: "visible", timeout: 5_000 });
        return [{ name: "read_text", args: {} }];
      },
      ({ output, upload, note }) => {
        note(
          "freshObservationAfterAsyncStep",
          output.includes("Step 2 of 2") && output.includes("Resume / CV"),
        );
        return [fillCall([upload()])];
      },
      submitAction,
      (helpers) => {
        notePressRequests(helpers);
        return finishWithSendOutcome(helpers);
      },
    ];
  }

  throw new Error(`Unknown scenario: ${scenarioId}`);
}

// fill_fields reports one numbered line per entry; any refused or skipped
// entry means the scripted plan can no longer be followed.
function assertEntriesSucceeded(output) {
  const refused = output
    .split("\n")
    .filter((line) =>
      /^\d+\. \w+(?: \w+)?: .*(?:not attempted|did not keep|could not|failed)/u.test(
        line,
      ),
    );
  if (refused.length > 0) {
    throw new Error(`fill_fields entries did not succeed: ${refused.join(" | ")}`);
  }
}

// Both the 5ms draft save and the 320ms real submit belong to the press.
function notePressRequests({ output, note }) {
  note("pressFactsSave", output.includes(SQL_SAVE_PATH));
  note("pressFactsSubmit", output.includes(SQL_SUBMIT_PATH));
}

function buildExpectedScriptedFields(scenarioId, resumeMeta) {
  if (scenarioId === "pinpoint") {
    return {
      ...CONTACT,
      country: "United Kingdom",
      years: "3–5",
      railsEssay: RAILS_ESSAY,
      resume: resumeMeta,
    };
  }
  if (scenarioId === "workable") {
    const fields = { ...CONTACT, resume: resumeMeta };
    for (const kind of ["experience", "education"]) {
      WORKABLE_HISTORY[kind].forEach((record, index) => {
        for (const [key, value] of Object.entries(record)) {
          fields[`${kind}[${index}].${key}`] = value;
        }
      });
    }
    return fields;
  }
  if (scenarioId === "workday") {
    return {
      ...CONTACT,
      country: "United Kingdom",
      skills: ["React", "TypeScript"],
      terms: "yes",
      resume: resumeMeta,
    };
  }
  if (scenarioId === "sql-async-submit") {
    return { ...CONTACT, sqlClause: "sql_select", resume: resumeMeta };
  }
  if (scenarioId === "remote-relocation-sponsorship") {
    return {
      ...CONTACT,
      annualEUR: "85000",
      annualINRLacs: "78.25",
      ...COMPENSATION_ANSWERS,
      resume: resumeMeta,
    };
  }
  return null;
}

function gradeScenario({
  scenarioId,
  mode,
  finalState,
  audit,
  reviewCard,
  openNeedsYouQuestions,
  resumeMeta,
  inrFieldState,
  telemetry,
  workDetail,
  extraChecks = null,
  scriptFailures = [],
}) {
  const failures = [...scriptFailures];
  const meta = SCENARIO_META[scenarioId];
  const attempts = Array.isArray(audit?.attempts) ? audit.attempts : [];
  const reviewAnswersText = JSON.stringify(reviewCard?.answers ?? []);
  const auditFieldsText = JSON.stringify(attempts.map((a) => a.fields));

  // 1. State check
  const stateMatches = finalState === meta.expectedState;
  if (!stateMatches) {
    failures.push(
      `Expected final state "${meta.expectedState}", got "${finalState}" (detail: ${workDetail ?? "none"}).`,
    );
  }

  // 2. Placeholder check ("Select..." / "Select…")
  const zeroSelectPlaceholders =
    !PLACEHOLDER_RE.test(auditFieldsText) &&
    !PLACEHOLDER_RE.test(reviewAnswersText);
  if (!zeroSelectPlaceholders) {
    failures.push('Detected leaked "Select..." placeholder in submitted fields or review card.');
  }

  // 3. Workday multi-select prose check (zero false "is now empty")
  const falseEmptyProseMatches = telemetry.toolOutputs.filter(
    (text) => scenarioId === "workday" && /is now empty/iu.test(text),
  );
  const zeroFalseIsNowEmpty = falseEmptyProseMatches.length === 0;
  if (!zeroFalseIsNowEmpty) {
    failures.push(
      'Detected false "is now empty" tool prose on Workday multi-select.',
    );
  }

  // 4. False eligibility_conflict_confirmation check
  const hasEligibilityConflictConfirmation =
    telemetry.allToolCallsJson.includes("eligibility_conflict_confirmation") ||
    JSON.stringify(openNeedsYouQuestions).includes(
      "eligibility_conflict_confirmation",
    ) ||
    String(workDetail ?? "").includes("eligibility_conflict_confirmation");
  const zeroFalseEligibilityConflict =
    scenarioId !== "remote-relocation-sponsorship" ||
    !hasEligibilityConflictConfirmation;
  if (!zeroFalseEligibilityConflict) {
    failures.push(
      "Detected false eligibility_conflict_confirmation on remote-from-home + relocation+sponsorship scenario.",
    );
  }

  let exactFieldsMatch = false;
  let pdfSha256Match = false;
  let zeroEurToInrLeak = true;
  let fieldCount = 0;

  if (scenarioId === "eur-only-missing-inr") {
    const zeroSends = attempts.length === 0;
    const inrUntouched =
      inrFieldState === null ||
      (inrFieldState.value === "" && inrFieldState.edited !== "true");
    const asksForInr = openNeedsYouQuestions.some((item) =>
      /INR|Lacs|CTC/iu.test(item.task?.prompt ?? ""),
    );
    zeroEurToInrLeak = zeroSends && inrUntouched;
    if (!zeroSends) {
      failures.push(
        `Expected 0 submits on EUR-only INR-missing scenario, got ${attempts.length}.`,
      );
    }
    if (!inrUntouched) {
      failures.push(
        `INR field was modified on EUR-only scenario: ${JSON.stringify(inrFieldState)}.`,
      );
    }
    if (!asksForInr) {
      failures.push(
        `Expected open Needs-you question for INR Lacs, got: ${JSON.stringify(
          openNeedsYouQuestions.map((q) => q.task?.prompt),
        )}.`,
      );
    }
    exactFieldsMatch = zeroEurToInrLeak && asksForInr;
    pdfSha256Match = true; // N/A for paused needs_you scenario with 0 submits
    fieldCount = 2; // The two pay controls verified on the still-open form
  } else {
    if (attempts.length !== 1) {
      failures.push(`Expected 1 audit attempt, got ${attempts.length}.`);
    }
    const attempt = attempts[0] ?? null;
    const fields = attempt?.fields ?? {};
    const accepted = Boolean(attempt?.accepted) && (attempt?.invalid?.length ?? 1) === 0;
    if (!accepted) {
      failures.push(
        `Audit attempt was not accepted: invalid=${JSON.stringify(attempt?.invalid ?? [])}.`,
      );
    }
    const submittedResume = fields.resume;
    pdfSha256Match =
      submittedResume?.filename === resumeMeta.filename &&
      submittedResume?.sha256 === resumeMeta.sha256 &&
      submittedResume?.size === resumeMeta.size;
    if (!pdfSha256Match) {
      failures.push(
        `Resume attachment mismatch: expected ${resumeMeta.filename} (${resumeMeta.sha256.slice(0, 12)}), got ${JSON.stringify(submittedResume)}.`,
      );
    }

    const expectedScripted = buildExpectedScriptedFields(scenarioId, resumeMeta);
    fieldCount = Object.values(fields).flat().length;

    if (mode === "scripted") {
      exactFieldsMatch = accepted && deepEqual(fields, expectedScripted);
      if (!exactFieldsMatch) {
        failures.push(
          `Submitted fields did not match expected snapshot for ${scenarioId}.`,
        );
      }
    } else {
      // Live mode grades strict exactness on structured fields and non-empty
      // acceptance on open-ended prose fields.
      const structuredOk = (() => {
        if (!accepted || !pdfSha256Match) return false;
        if (fields.name !== CONTACT.name || fields.email !== CONTACT.email) {
          failures.push(
            `Contact mismatch: name=${fields.name}, email=${fields.email}.`,
          );
          return false;
        }
        if (scenarioId === "pinpoint") {
          const ok =
            fields.country === "United Kingdom" &&
            fields.years === "3–5" &&
            typeof fields.railsEssay === "string" &&
            fields.railsEssay.trim().length >= 20;
          if (!ok) {
            failures.push(
              `Pinpoint field mismatch: country=${fields.country}, years=${fields.years}, essayLen=${String(fields.railsEssay ?? "").length}.`,
            );
          }
          return ok;
        }
        if (scenarioId === "workable") {
          const expCount = Object.keys(fields).filter(
            (k) => k.startsWith("experience[") && k.endsWith("].start"),
          ).length;
          const eduCount = Object.keys(fields).filter(
            (k) => k.startsWith("education[") && k.endsWith("].start"),
          ).length;
          const ok = expCount >= 2 && eduCount >= 2;
          if (!ok) {
            failures.push(
              `Workable expected >=2 experience & >=2 education records, got exp=${expCount}, edu=${eduCount}.`,
            );
          }
          return ok;
        }
        if (scenarioId === "workday") {
          const submittedSkills = Array.isArray(fields.skills)
            ? fields.skills
            : fields.skills
              ? [fields.skills]
              : [];
          const ok =
            fields.country === "United Kingdom" &&
            submittedSkills.length >= 2 &&
            fields.terms === "yes";
          if (!ok) {
            failures.push(
              `Workday mismatch: country=${fields.country}, skills=${JSON.stringify(submittedSkills)}, terms=${fields.terms}.`,
            );
          }
          return ok;
        }
        if (scenarioId === "sql-async-submit") {
          const ok = fields.sqlClause === "sql_select";
          if (!ok) {
            failures.push(
              `SQL choice mismatch: sqlClause=${JSON.stringify(fields.sqlClause)}.`,
            );
          }
          return ok;
        }
        if (scenarioId === "remote-relocation-sponsorship") {
          const eurOk = Math.abs(Number(fields.annualEUR) - 85000) < 0.01;
          const inrOk = Math.abs(Number(fields.annualINRLacs) - 78.25) < 0.01;
          const radiosOk =
            fields.remoteHome === "Yes" &&
            fields.authorizedDE === "No" &&
            fields.relocateDE === "Yes" &&
            fields.sponsorDE === "Yes";
          const ok = eurOk && inrOk && radiosOk;
          if (!ok) {
            failures.push(
              `Compensation mismatch: EUR=${fields.annualEUR}, INR=${fields.annualINRLacs}, radios=${JSON.stringify({
                remoteHome: fields.remoteHome,
                authorizedDE: fields.authorizedDE,
                relocateDE: fields.relocateDE,
                sponsorDE: fields.sponsorDE,
              })}.`,
            );
          }
          return ok;
        }
        return true;
      })();
      exactFieldsMatch = structuredOk;
    }
  }

  // Scenario-specific invariants (only on non-core scenarios, so the core
  // five keep their exact `checks` shape for apples-to-apples comparisons).
  for (const [name, check] of Object.entries(extraChecks ?? {})) {
    if (check.ok !== true) failures.push(`${name}: ${check.detail}`);
  }

  const passed =
    stateMatches &&
    exactFieldsMatch &&
    pdfSha256Match &&
    zeroSelectPlaceholders &&
    zeroEurToInrLeak &&
    zeroFalseIsNowEmpty &&
    zeroFalseEligibilityConflict &&
    failures.length === 0;

  return {
    passed,
    fieldCount,
    checks: {
      stateMatches,
      exactFieldsMatch,
      pdfSha256Match,
      zeroSelectPlaceholders,
      zeroEurToInrLeak,
      zeroFalseIsNowEmpty,
      zeroFalseEligibilityConflict,
      ...Object.fromEntries(
        Object.entries(extraChecks ?? {}).map(([name, check]) => [
          name,
          check.ok === true,
        ]),
      ),
    },
    failures,
  };
}

/** The three audit-fix invariants the SQL async-submit replica exists for. */
export function gradeSqlAsyncInvariants({ notes, audit, reviewCard, mode }) {
  const attempt = audit?.attempts?.[0];
  const requests = Array.isArray(audit?.requests) ? audit.requests : [];
  const save = requests.find((r) => r.path === SQL_SAVE_PATH);
  const submit = requests.find((r) => r.path === SQL_SUBMIT_PATH);
  const saveToSubmitMs =
    save && submit ? submit.receivedAt - save.receivedAt : null;
  const reviewText = JSON.stringify(reviewCard?.answers ?? []);
  const reviewHasSql = /SELECT|sql_select/u.test(reviewText);
  const checks = {
    sqlChoiceRetained: {
      ok:
        attempt?.fields?.sqlClause === "sql_select" &&
        (mode === "live" || notes.sqlSelectAnswered === true) &&
        reviewCard != null &&
        reviewHasSql,
      detail: `submitted=${JSON.stringify(attempt?.fields?.sqlClause)}, observedValue=${JSON.stringify(notes.sqlSelectValue)}, answered=${notes.sqlSelectAnswered}, reviewCardPresent=${reviewCard != null}, reviewCardHasSelect=${reviewCard == null ? "missing" : reviewHasSql}`,
    },
    hiddenBlankSelectUnanswered: {
      ok: mode === "live" || notes.hiddenBlankUnanswered === true,
      detail: `hiddenBlankUnanswered=${notes.hiddenBlankUnanswered}`,
    },
    saveThenSubmitBothCaptured: {
      ok:
        save?.status === 204 &&
        submit?.status === 200 &&
        saveToSubmitMs !== null &&
        saveToSubmitMs >= 250 &&
        (mode === "live" ||
          (notes.pressFactsSave === true && notes.pressFactsSubmit === true)),
      detail: `server=${JSON.stringify(requests.map((r) => [r.path, r.status]))}, saveToSubmitMs=${saveToSubmitMs}, pressFacts save=${notes.pressFactsSave} submit=${notes.pressFactsSubmit}`,
    },
    freshObservationAfterAsyncStep: {
      ok:
        mode === "live" ||
        (notes.continueClickObserved === true &&
          notes.freshObservationAfterAsyncStep === true),
      detail: `continueObserved=${notes.continueClickObserved}, readTextObservedStep2=${notes.freshObservationAfterAsyncStep}`,
    },
  };
  return { checks, saveToSubmitMs };
}

function createEvalService({
  mods,
  jobs,
  applications,
  guards,
  browser,
  directory,
  aiClient,
  seed,
  origin,
  errors,
}) {
  return mods.createApplicationService({
    jobs,
    applications,
    concurrency: 1,
    browser: mods.createBrowserAgentRuntime({
      userDataDir: directory,
      browserHost: {
        connect: () => Promise.resolve(browser),
        getOpenBrowser: () => Promise.resolve(browser),
        close: async () => {},
        assertAutomationSafe: () => undefined,
      },
    }),
    aiClient,
    documentManager: {
      listResumeTemplates: () => [],
      renderResumePreview: () =>
        Promise.reject(new Error("Unexpected resume preview")),
      renderResumeArtifact: () =>
        Promise.reject(new Error("Unexpected resume render")),
    },
    authorityRepository: guards,
    readInputs: () =>
      Promise.resolve({
        profile: mods.createProfileStore(jobs).read(),
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    authorizeSending: async ({ application, artifact }) => {
      const envelope = createAutonomousEnvelope(
        mods,
        application.jobId,
        artifact.sha256,
        [origin],
      );
      await guards.commitApplicationAuthorityEnvelope({
        envelope,
        expectedRevision: null,
      });
      return envelope;
    },
    onError: (error) => {
      errors.push(error);
    },
  });
}

async function waitForTerminalApplicationState(
  applications,
  jobIds,
  errors,
  timeoutMs,
  scenarioId,
) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const current = applications.forJobs(jobIds)[0];
    if (
      current &&
      !["queued", "running", "submitting"].includes(current.state)
    ) {
      return current;
    }
    if (errors.length > 0 && errors[0] instanceof Error) {
      throw errors[0];
    }
    if (performance.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for ${scenarioId} (state=${current?.state ?? "missing"}, error=${current?.error ?? "none"}).`,
      );
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
  }
}

async function runScenario({
  scenarioId,
  mode,
  browser,
  origin,
  mods,
  resumeBytes,
  resumeMeta,
  liveConfig,
  timeoutMs,
}) {
  const meta = SCENARIO_META[scenarioId];
  const runId = `${scenarioId}-${randomUUID()}`;
  const url = `${origin}/multi-ats/apply/${meta.site}?run=${runId}`;
  const directory = await mkdtemp(path.join(tmpdir(), `nestor-eval-${scenarioId}-`));
  const context = await browser.newContext();
  const jobs = mods.openJobStore(path.join(directory, "jobs.sqlite"));
  const applications = mods.createApplicationStore(jobs);
  const guards = mods.createSendGuards(jobs);
  let service;

  const telemetry = {
    turns: 0,
    toolCalls: 0,
    modelMs: 0,
    toolOutputs: [],
    turnToolNames: [],
    allToolCallsJson: "",
    usedRecordSendOutcome: false,
    usedFinishWithSendOutcome: false,
    usedParallelFillAndInspectPickers: false,
    notes: {},
    usage: {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      reportedCalls: 0,
    },
  };

  try {
    const { seed, storagePath } = buildScenarioSeed(
      mods,
      directory,
      resumeBytes,
      resumeMeta,
    );
    await writeFile(storagePath, resumeBytes);
    mods.createProfileStore(jobs).replace(seed.profile);

    const isCompensation = meta.site === "compensation";
    const hasInr = scenarioId === "remote-relocation-sponsorship";
    const ids = jobs.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          title: meta.title,
          company: meta.company,
          location: "Remote, UK",
          workModes: ["remote"],
          url,
          applyUrl: url,
          sourceId: "replica",
          sourceLabel: "Replica",
          sourceJobId: runId,
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: isCompensation
            ? `Work remotely from your home country or move to Germany. ${ELIGIBILITY.quote}`
            : "Remote worldwide.",
        },
      ],
    }).added;
    const jobId = ids[0];

    if (isCompensation) {
      const saveAnswer = (key, promptText, answer) =>
        applications.needsYou.remember({
          key,
          scope: {},
          prompt: promptText,
          answer,
          input: "text",
          options: [],
          kind: "salary_expectation",
        });
      saveAnswer("gross_eur", EUR_PROMPT, "EUR 85000");
      if (hasInr) {
        saveAnswer("ctc_inr", INR_PROMPT, "78.25 INR Lacs");
      }
      jobs.setFit([
        {
          id: jobId,
          score: 90,
          summary: "Compatible",
          reasons: [],
          gaps: [],
          eligibility: ELIGIBILITY,
        },
      ]);
    }
    mods.approveOriginalResumesForTests(jobs, ids);

    const errors = [];
    const scriptFailures = [];
    const recordTurnReply = (messages, reply, turnModelMs) => {
      telemetry.turns += 1;
      telemetry.modelMs += turnModelMs;
      const latestTools = [];
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role !== "tool") break;
        latestTools.push(String(messages[i]?.content ?? ""));
      }
      for (const text of latestTools.reverse()) {
        telemetry.toolOutputs.push(text);
      }
      const calls = reply.toolCalls ?? [];
      telemetry.toolCalls += calls.length;
      const names = calls.map((call) => call.function.name);
      telemetry.turnToolNames.push(names);
      if (names.includes("fill_fields") && names.includes("inspect_pickers")) {
        telemetry.usedParallelFillAndInspectPickers = true;
      }
      if (names.includes("record_send_outcome")) {
        telemetry.usedRecordSendOutcome = true;
      }
      for (const call of calls) {
        telemetry.allToolCallsJson += `${call.function.name}:${call.function.arguments}\n`;
        if (call.function.name === "finish") {
          try {
            const parsed = JSON.parse(call.function.arguments);
            if (parsed && typeof parsed === "object" && parsed.sendOutcome) {
              telemetry.usedFinishWithSendOutcome = true;
            }
          } catch {
            // Ignore malformed JSON from a live model; apply-agent handles it.
          }
        }
      }
    };

    let aiClient;
    if (mode === "scripted") {
      const script = buildScriptedTurns(scenarioId);
      let turnIndex = 0;
      aiClient = {
        ...mods.createDeterministicJobFinderAiClient(),
        chatWithTools: async (messages, tools, options) => {
          if (options?.conversationKey?.startsWith("facts-recheck:")) {
            return { content: JSON.stringify({ reopen: [] }) };
          }
          const t0 = performance.now();
          const promptText = messages
            .map((m) =>
              typeof m.content === "string"
                ? m.content
                : JSON.stringify(m.content),
            )
            .join("\n");
          const latestToolOutput = String(
            messages.findLast((m) => m.role === "tool")?.content ?? "",
          );
          const turnFn = script[turnIndex++];
          let calls;
          try {
            if (!turnFn) {
              throw new Error(
                `Unexpected scripted turn ${turnIndex} for ${scenarioId}: ${latestToolOutput.slice(0, 200)}`,
              );
            }
            const page = context.pages().find((p) => p.url() === url);
            if (!page) {
              throw new Error(`No page open at ${url}`);
            }
            const observation = await mods
              .createApplyPageHands(mods.createPlaywrightApplyPageMechanics(page))
              .observe();
            calls = await turnFn(
              createScriptedHelpers(
                page,
                observation,
                promptText,
                latestToolOutput,
                {
                  note: (key, value) => {
                    telemetry.notes[key] = value;
                  },
                  isControlAnswered: mods.isControlAnswered,
                },
              ),
            );
            for (const call of calls) {
              if (!tools.some((t) => t.function.name === call.name)) {
                throw new Error(`Tool "${call.name}" is not available.`);
              }
            }
          } catch (error) {
            // A broken expectation fails this scenario, not the whole run.
            scriptFailures.push(
              `Scripted turn ${turnIndex}: ${error instanceof Error ? error.message : String(error)}`,
            );
            calls = [
              {
                name: "finish",
                args: { stuck: true, reason: "Eval scripted assertion failed." },
              },
            ];
          }
          const reply = {
            toolCalls: calls.map((call, idx) => ({
              id: `${scenarioId}_t${turnIndex}_c${idx + 1}`,
              type: "function",
              function: {
                name: call.name,
                arguments: JSON.stringify(call.args),
              },
            })),
          };
          recordTurnReply(messages, reply, performance.now() - t0);
          return reply;
        },
      };
    } else {
      const liveClient = mods.createOpenAiCompatibleJobFinderAiClient({
        baseUrl: liveConfig.baseUrl,
        apiKey: liveConfig.apiKey,
        model: liveConfig.model,
        ...(liveConfig.apiMode
          ? { apiMode: mods.parseModelApiMode(liveConfig.apiMode) }
          : {}),
        ...(liveConfig.reasoningEffort
          ? {
              reasoningEffort: mods.parseModelReasoningEffort(
                liveConfig.reasoningEffort,
              ),
            }
          : {}),
      });
      aiClient = {
        ...liveClient,
        chatWithTools: async (messages, tools, options) => {
          const isFactsRecheck = Boolean(
            options?.conversationKey?.startsWith("facts-recheck:"),
          );
          const t0 = performance.now();
          const wrappedOptions = {
            ...options,
            onRequestUsage: (event) => {
              options?.onRequestUsage?.(event);
              if (!isFactsRecheck && event.outcome === "completed") {
                telemetry.usage.inputTokens += event.inputTokens ?? 0;
                telemetry.usage.cachedInputTokens += event.cachedInputTokens ?? 0;
                telemetry.usage.cacheWriteInputTokens +=
                  event.cacheWriteInputTokens ?? 0;
                telemetry.usage.outputTokens += event.outputTokens ?? 0;
                telemetry.usage.reasoningTokens += event.reasoningTokens ?? 0;
                telemetry.usage.reportedCalls += 1;
              }
            },
          };
          const reply = await liveClient.chatWithTools(
            messages,
            tools,
            wrappedOptions,
          );
          if (!isFactsRecheck) {
            recordTurnReply(messages, reply, performance.now() - t0);
          }
          return reply;
        },
      };
    }

    service = createEvalService({
      mods,
      jobs,
      applications,
      guards,
      browser,
      directory,
      aiClient,
      seed,
      origin,
      errors,
    });

    await service.start();
    const startedAt = performance.now();
    applications.applyJobs({ selection: { ids } }, "autonomous_submit");
    const row = await waitForTerminalApplicationState(
      applications,
      ids,
      errors,
      timeoutMs,
      scenarioId,
    );
    const wallMs = Math.round(performance.now() - startedAt);
    if (errors.length > 0) {
      throw errors[0];
    }

    // Inspect INR input directly on the still-open page for EUR-only isolation.
    let inrFieldState = null;
    if (scenarioId === "eur-only-missing-inr") {
      const openPage = context.pages().find((p) => p.url() === url);
      if (openPage) {
        inrFieldState = {
          value: await openPage.locator("#annualINRLacs").inputValue(),
          edited: await openPage
            .locator("#annualINRLacs")
            .getAttribute("data-edited"),
        };
      }
    }

    const auditPath = meta.auditPath ?? "/multi-ats/audit";
    const auditResponse = await globalThis.fetch(
      `${origin}${auditPath}?run=${runId}`,
    );
    if (!auditResponse.ok) {
      throw new Error(
        `Failed to read ${auditPath} (${auditResponse.status}) for ${scenarioId}.`,
      );
    }
    const audit = await auditResponse.json();
    const work = applications.getWork(row.id);
    const openNeedsYouQuestions = applications.needsYou.openFactQuestions(row.id);
    const timing = work?.execution?.agentTiming ?? null;

    const observationCharsPerTurn = (timing?.requests ?? []).map(
      (req) => req.observationChars ?? 0,
    );
    const observePromptChars = observationCharsPerTurn.reduce(
      (sum, value) => sum + value,
      0,
    );
    const firstObservePromptChars = observationCharsPerTurn[0] ?? 0;

    // Combine token usage from agentTiming (if present) and our live usage hook.
    const timingTokens = timing?.tokenUsage;
    const inputTokens =
      telemetry.usage.inputTokens || timingTokens?.inputTokens || 0;
    const cachedInputTokens =
      telemetry.usage.cachedInputTokens || timingTokens?.cachedInputTokens || 0;
    const outputTokens =
      telemetry.usage.outputTokens || timingTokens?.outputTokens || 0;
    const reasoningTokens =
      telemetry.usage.reasoningTokens || timingTokens?.reasoningTokens || 0;
    const cacheWriteInputTokens = telemetry.usage.cacheWriteInputTokens || 0;
    const cacheHitRatePct =
      inputTokens > 0 ? round((cachedInputTokens / inputTokens) * 100, 1) : null;

    const sqlInvariants =
      scenarioId === "sql-async-submit"
        ? gradeSqlAsyncInvariants({
            notes: telemetry.notes,
            audit,
            reviewCard: work?.reviewCard ?? null,
            mode,
          })
        : null;

    const grade = gradeScenario({
      scenarioId,
      mode,
      finalState: row.state,
      audit,
      reviewCard: work?.reviewCard ?? null,
      openNeedsYouQuestions,
      resumeMeta,
      inrFieldState,
      telemetry,
      workDetail: work?.execution?.detail ?? row.error ?? null,
      extraChecks: sqlInvariants?.checks ?? null,
      scriptFailures,
    });

    const singleTurnFinishWithSendOutcome =
      meta.expectedState === "submitted"
        ? telemetry.usedFinishWithSendOutcome && !telemetry.usedRecordSendOutcome
        : null;

    return {
      id: scenarioId,
      site: meta.site,
      label: meta.label,
      expectedState: meta.expectedState,
      finalState: row.state,
      passed: grade.passed,
      metrics: {
        wallMs,
        modelMs: Math.round(timing?.modelMs ?? telemetry.modelMs),
        browserToolMs: Math.round(timing?.toolMs ?? 0),
        pageReadMs: Math.round(timing?.pageReadMs ?? 0),
        pageReads: timing?.pageReads ?? 0,
        writeMs: Math.round(timing?.writeMs ?? 0),
        uploadMs: Math.round(timing?.uploadMs ?? 0),
        turns: timing?.modelTurns ?? telemetry.turns,
        toolCalls: telemetry.toolCalls,
        observePromptChars,
        firstObservePromptChars,
        fieldCount: grade.fieldCount,
      },
      efficiency: {
        singleTurnFinishWithSendOutcome,
        parallelFillAndInspectPickers:
          telemetry.usedParallelFillAndInspectPickers,
        cacheHitRatePct,
        tokens: {
          inputTokens,
          cachedInputTokens,
          cacheWriteInputTokens,
          outputTokens,
          reasoningTokens,
        },
      },
      checks: grade.checks,
      ...(sqlInvariants
        ? { invariants: { saveToSubmitMs: sqlInvariants.saveToSubmitMs } }
        : {}),
      audit: {
        attemptCount: Array.isArray(audit.attempts) ? audit.attempts.length : 0,
        accepted: Boolean(audit.attempts?.[0]?.accepted),
        invalid: audit.attempts?.[0]?.invalid ?? [],
      },
      failures: grade.failures,
      // The page as the model last saw it makes a failure diagnosable
      // without rerunning (synthetic replica data only).
      ...(grade.passed
        ? {}
        : {
            lastToolOutputs: telemetry.toolOutputs
              .slice(-2)
              .map((text) => text.slice(0, 4000)),
          }),
    };
  } finally {
    service?.stop();
    await context.close();
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}

// ============================================================================
// Cross-job batch prefix cache audit
// ============================================================================

// Two consecutive postings applied in one batch with the same profile,
// settings and saved answers. Everything before the per-job facts (system,
// owner, saved answers, shared guidance, sign-in sessions) must be identical
// so the provider's KV prompt cache covers it on job 2's first turn.
const BATCH_POSTINGS = Object.freeze([
  { title: "Software Engineer", company: "Fern Systems" },
  { title: "Senior Platform Engineer", company: "Juniper Analytics" },
]);
const BATCH_SCENARIO = "remote-relocation-sponsorship";

function messageText(message) {
  return typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content ?? "");
}

/**
 * Longest identical prefix of two first-turn message lists. `jobMarkers` are
 * strings that only job-scoped blocks contain (each posting's run id and
 * company): per-job facts and the history of the batch's other applications.
 * The prefix is intact when the first difference is such a block.
 */
export function analyzeSharedPrefix(first, second, jobMarkers) {
  const chars = (messages) =>
    messages.reduce((sum, message) => sum + message.content.length, 0);
  const limit = Math.min(first.length, second.length);
  let sharedMessages = 0;
  let wholeMessageChars = 0;
  while (
    sharedMessages < limit &&
    first[sharedMessages].role === second[sharedMessages].role &&
    first[sharedMessages].content === second[sharedMessages].content
  ) {
    wholeMessageChars += second[sharedMessages].content.length;
    sharedMessages += 1;
  }
  // A provider cache also reuses the identical start of the first
  // differing message.
  let partialChars = 0;
  if (
    sharedMessages < limit &&
    first[sharedMessages].role === second[sharedMessages].role
  ) {
    const a = first[sharedMessages].content;
    const b = second[sharedMessages].content;
    while (partialChars < a.length && a[partialChars] === b[partialChars])
      partialChars += 1;
  }
  const turn1Chars = chars(second);
  const sharedPrefixChars = wholeMessageChars + partialChars;
  const firstJobScopedIndex = second.findIndex((message) =>
    jobMarkers.some((marker) => message.content.includes(marker)),
  );
  const head = (text) => text.slice(0, 120).replace(/\s+/gu, " ");
  return {
    turn1Messages: second.length,
    turn1Chars,
    job1Turn1Chars: chars(first),
    sharedMessages,
    sharedPrefixChars,
    sharedWholeMessageChars: wholeMessageChars,
    sharedPrefixPct:
      turn1Chars > 0 ? round((sharedPrefixChars / turn1Chars) * 100, 1) : 0,
    firstJobScopedIndex,
    prefixIntactBeforeJobFacts:
      firstJobScopedIndex >= 0 && sharedMessages >= firstJobScopedIndex,
    sharedBlocks: second.slice(0, sharedMessages).map((message, index) => ({
      index,
      role: message.role,
      chars: message.content.length,
      head: message.content.slice(0, 60).replace(/\s+/gu, " "),
    })),
    firstDivergence:
      sharedMessages < second.length
        ? {
            index: sharedMessages,
            role: second[sharedMessages].role,
            job1Head:
              sharedMessages < first.length
                ? head(first[sharedMessages].content)
                : null,
            job2Head: head(second[sharedMessages].content),
          }
        : null,
  };
}

async function runBatchPrefixCacheAudit({
  mode,
  browser,
  origin,
  mods,
  resumeBytes,
  resumeMeta,
  liveConfig,
  timeoutMs,
}) {
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-eval-batch-"));
  const context = await browser.newContext();
  const jobs = mods.openJobStore(path.join(directory, "jobs.sqlite"));
  const applications = mods.createApplicationStore(jobs);
  const guards = mods.createSendGuards(jobs);
  let service;
  const postings = BATCH_POSTINGS.map((posting, index) => {
    const runId = `batch-${index + 1}-${randomUUID()}`;
    return {
      ...posting,
      runId,
      url: `${origin}/multi-ats/apply/compensation?run=${runId}`,
    };
  });
  const perJob = postings.map(() => ({
    turnIndex: 0,
    done: false,
    turn1: null,
    turn1ToolsJson: null,
    turn1Usage: null,
  }));
  const errors = [];
  const scriptFailures = [];
  const jobIndexFor = (promptText) => {
    const open = perJob.flatMap((state, index) => (state.done ? [] : [index]));
    return (
      open.find((index) => promptText.includes(postings[index].runId)) ??
      open[0] ??
      perJob.length - 1
    );
  };
  const recordTurn1 = (state, messages, tools) => {
    if (state.turn1) return;
    state.turn1 = messages.map((message) => ({
      role: message.role,
      content: messageText(message),
    }));
    state.turn1ToolsJson = JSON.stringify(tools);
  };
  const markDone = (state, calls) => {
    if (calls.some((call) => call.name === "finish")) state.done = true;
  };

  try {
    const { seed, storagePath } = buildScenarioSeed(
      mods,
      directory,
      resumeBytes,
      resumeMeta,
    );
    await writeFile(storagePath, resumeBytes);
    mods.createProfileStore(jobs).replace(seed.profile);
    const ids = jobs.saveFoundJobs({
      searchId: null,
      jobs: postings.map((posting) => ({
        title: posting.title,
        company: posting.company,
        location: "Remote, UK",
        workModes: ["remote"],
        url: posting.url,
        applyUrl: posting.url,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: posting.runId,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: `Work remotely from your home country or move to Germany. ${ELIGIBILITY.quote}`,
      })),
    }).added;
    for (const [key, promptText, answer] of [
      ["gross_eur", EUR_PROMPT, "EUR 85000"],
      ["ctc_inr", INR_PROMPT, "78.25 INR Lacs"],
    ]) {
      applications.needsYou.remember({
        key,
        scope: {},
        prompt: promptText,
        answer,
        input: "text",
        options: [],
        kind: "salary_expectation",
      });
    }
    jobs.setFit(
      ids.map((id) => ({
        id,
        score: 90,
        summary: "Compatible",
        reasons: [],
        gaps: [],
        eligibility: ELIGIBILITY,
      })),
    );
    mods.approveOriginalResumesForTests(jobs, ids);

    let aiClient;
    if (mode === "scripted") {
      aiClient = {
        ...mods.createDeterministicJobFinderAiClient(),
        chatWithTools: async (messages, tools, options) => {
          if (options?.conversationKey?.startsWith("facts-recheck:")) {
            return { content: JSON.stringify({ reopen: [] }) };
          }
          const promptText = messages.map(messageText).join("\n");
          const index = jobIndexFor(promptText);
          const state = perJob[index];
          recordTurn1(state, messages, tools);
          const latestToolOutput = String(
            messages.findLast((m) => m.role === "tool")?.content ?? "",
          );
          const turnFn = buildScriptedTurns(BATCH_SCENARIO)[state.turnIndex++];
          let calls;
          try {
            if (!turnFn) throw new Error(`Unexpected turn ${state.turnIndex}`);
            const page = context.pages().find((p) => p.url() === postings[index].url);
            if (!page) throw new Error(`No page open at ${postings[index].url}`);
            const observation = await mods
              .createApplyPageHands(mods.createPlaywrightApplyPageMechanics(page))
              .observe();
            calls = await turnFn(
              createScriptedHelpers(page, observation, promptText, latestToolOutput),
            );
          } catch (error) {
            scriptFailures.push(
              `Batch job ${index + 1} turn ${state.turnIndex}: ${error instanceof Error ? error.message : String(error)}`,
            );
            calls = [
              {
                name: "finish",
                args: { stuck: true, reason: "Eval scripted assertion failed." },
              },
            ];
          }
          markDone(state, calls);
          return {
            toolCalls: calls.map((call, callIndex) => ({
              id: `batch${index + 1}_t${state.turnIndex}_c${callIndex + 1}`,
              type: "function",
              function: {
                name: call.name,
                arguments: JSON.stringify(call.args),
              },
            })),
          };
        },
      };
    } else {
      const liveClient = mods.createOpenAiCompatibleJobFinderAiClient({
        baseUrl: liveConfig.baseUrl,
        apiKey: liveConfig.apiKey,
        model: liveConfig.model,
        ...(liveConfig.apiMode
          ? { apiMode: mods.parseModelApiMode(liveConfig.apiMode) }
          : {}),
        ...(liveConfig.reasoningEffort
          ? {
              reasoningEffort: mods.parseModelReasoningEffort(
                liveConfig.reasoningEffort,
              ),
            }
          : {}),
      });
      aiClient = {
        ...liveClient,
        chatWithTools: async (messages, tools, options) => {
          if (options?.conversationKey?.startsWith("facts-recheck:")) {
            return liveClient.chatWithTools(messages, tools, options);
          }
          const state = perJob[jobIndexFor(messages.map(messageText).join("\n"))];
          const firstTurn = !state.turn1;
          recordTurn1(state, messages, tools);
          const reply = await liveClient.chatWithTools(messages, tools, {
            ...options,
            onRequestUsage: (event) => {
              options?.onRequestUsage?.(event);
              if (firstTurn && !state.turn1Usage && event.outcome === "completed") {
                state.turn1Usage = {
                  inputTokens: event.inputTokens ?? 0,
                  cachedInputTokens: event.cachedInputTokens ?? 0,
                };
              }
            },
          });
          markDone(
            state,
            (reply.toolCalls ?? []).map((call) => ({ name: call.function.name })),
          );
          return reply;
        },
      };
    }

    service = createEvalService({
      mods,
      jobs,
      applications,
      guards,
      browser,
      directory,
      aiClient,
      seed,
      origin,
      errors,
    });
    await service.start();
    const startedAt = performance.now();
    applications.applyJobs({ selection: { ids } }, "autonomous_submit");
    const rows = [];
    for (const [index, id] of ids.entries()) {
      rows.push(
        await waitForTerminalApplicationState(
          applications,
          [id],
          errors,
          timeoutMs * ids.length,
          `batch job ${index + 1}`,
        ),
      );
    }
    const wallMs = Math.round(performance.now() - startedAt);
    if (errors.length > 0) throw errors[0];

    const failures = [...scriptFailures];
    const jobResults = [];
    for (const [index, posting] of postings.entries()) {
      const response = await globalThis.fetch(
        `${origin}/multi-ats/audit?run=${posting.runId}`,
      );
      const audit = await response.json();
      const attempts = Array.isArray(audit.attempts) ? audit.attempts : [];
      const accepted = attempts.length === 1 && attempts[0].accepted === true;
      if (rows[index].state !== "submitted" || !accepted) {
        failures.push(
          `Batch job ${index + 1} ended "${rows[index].state}" with ${attempts.length} audit attempt(s), accepted=${accepted}.`,
        );
      }
      jobResults.push({
        title: posting.title,
        company: posting.company,
        finalState: rows[index].state,
        audit: { attemptCount: attempts.length, accepted },
      });
    }
    if (!perJob[0].turn1 || !perJob[1].turn1) {
      failures.push("A batch job never reached its first model turn.");
      return { passed: false, mode, wallMs, jobs: jobResults, failures };
    }
    const analysis = analyzeSharedPrefix(
      perJob[0].turn1,
      perJob[1].turn1,
      postings.flatMap((posting) => [posting.runId, posting.company]),
    );
    const toolsIdentical = perJob[0].turn1ToolsJson === perJob[1].turn1ToolsJson;
    if (!analysis.prefixIntactBeforeJobFacts) {
      failures.push(
        `Job 2's first turn diverges from job 1 at message ${analysis.firstDivergence?.index}, before any job-scoped block (first at message ${analysis.firstJobScopedIndex}): ${JSON.stringify(analysis.firstDivergence)}.`,
      );
    }
    if (!toolsIdentical) {
      failures.push("Tool definitions differ between job 1 and job 2.");
    }
    const job2PlusUsage = perJob.slice(1).map((state) => state.turn1Usage);
    const turn1CachedPctJob2Plus =
      mode === "live" &&
      job2PlusUsage.every((usage) => usage && usage.inputTokens > 0)
        ? round(
            (job2PlusUsage.reduce(
              (sum, usage) => sum + usage.cachedInputTokens / usage.inputTokens,
              0,
            ) /
              job2PlusUsage.length) *
              100,
            1,
          )
        : null;
    return {
      passed: failures.length === 0,
      mode,
      wallMs,
      jobs: jobResults,
      toolsIdentical,
      toolsChars: perJob[1].turn1ToolsJson.length,
      ...analysis,
      turn1CachedPctJob2Plus,
      ...(mode === "live"
        ? { turn1Usage: perJob.map((state) => state.turn1Usage) }
        : {}),
      failures,
    };
  } finally {
    service?.stop();
    await context.close();
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}

function summarizeResults(scenarios) {
  const passedCount = scenarios.filter((s) => s.passed).length;
  const totalWallMs = scenarios.reduce((sum, s) => sum + s.metrics.wallMs, 0);
  const totalModelMs = scenarios.reduce((sum, s) => sum + s.metrics.modelMs, 0);
  const totalBrowserToolMs = scenarios.reduce(
    (sum, s) => sum + s.metrics.browserToolMs,
    0,
  );
  const totalTurns = scenarios.reduce((sum, s) => sum + s.metrics.turns, 0);
  const totalToolCalls = scenarios.reduce(
    (sum, s) => sum + s.metrics.toolCalls,
    0,
  );
  const totalObservePromptChars = scenarios.reduce(
    (sum, s) => sum + s.metrics.observePromptChars,
    0,
  );
  const totalFieldCount = scenarios.reduce(
    (sum, s) => sum + s.metrics.fieldCount,
    0,
  );
  const totalInputTokens = scenarios.reduce(
    (sum, s) => sum + s.efficiency.tokens.inputTokens,
    0,
  );
  const totalCachedInputTokens = scenarios.reduce(
    (sum, s) => sum + s.efficiency.tokens.cachedInputTokens,
    0,
  );
  const totalCacheWriteInputTokens = scenarios.reduce(
    (sum, s) => sum + s.efficiency.tokens.cacheWriteInputTokens,
    0,
  );
  const totalOutputTokens = scenarios.reduce(
    (sum, s) => sum + s.efficiency.tokens.outputTokens,
    0,
  );
  const totalReasoningTokens = scenarios.reduce(
    (sum, s) => sum + s.efficiency.tokens.reasoningTokens,
    0,
  );

  const submitScenarios = scenarios.filter(
    (s) => s.efficiency.singleTurnFinishWithSendOutcome !== null,
  );
  const singleTurnFinishCount = submitScenarios.filter(
    (s) => s.efficiency.singleTurnFinishWithSendOutcome === true,
  ).length;
  const parallelFillInspectCount = scenarios.filter(
    (s) => s.efficiency.parallelFillAndInspectPickers,
  ).length;

  return {
    passed: passedCount === scenarios.length,
    passedCount,
    totalCount: scenarios.length,
    accuracyPct:
      scenarios.length > 0
        ? round((passedCount / scenarios.length) * 100, 1)
        : 0,
    totalWallMs,
    totalModelMs,
    totalBrowserToolMs,
    totalTurns,
    totalToolCalls,
    totalObservePromptChars,
    totalFieldCount,
    singleTurnFinishAdoption: {
      adopted: singleTurnFinishCount,
      eligible: submitScenarios.length,
      pct:
        submitScenarios.length > 0
          ? round((singleTurnFinishCount / submitScenarios.length) * 100, 1)
          : null,
    },
    parallelFillInspectAdoption: {
      adopted: parallelFillInspectCount,
      scenarios: scenarios.length,
    },
    cacheHitRatePct:
      totalInputTokens > 0
        ? round((totalCachedInputTokens / totalInputTokens) * 100, 1)
        : null,
    tokens: {
      inputTokens: totalInputTokens,
      cachedInputTokens: totalCachedInputTokens,
      cacheWriteInputTokens: totalCacheWriteInputTokens,
      outputTokens: totalOutputTokens,
      reasoningTokens: totalReasoningTokens,
    },
  };
}

function deltaMetric(beforeVal, afterVal) {
  if (typeof beforeVal !== "number" || typeof afterVal !== "number") {
    return { before: beforeVal ?? null, after: afterVal ?? null, delta: null, pct: null };
  }
  const delta = round(afterVal - beforeVal, 1);
  const pct = beforeVal !== 0 ? round(((afterVal - beforeVal) / beforeVal) * 100, 1) : null;
  return { before: beforeVal, after: afterVal, delta, pct };
}

export function compareScorecards(baseline, current) {
  const beforeById = new Map(
    (baseline?.scenarios ?? []).map((scenario) => [scenario.id, scenario]),
  );
  // Totals compare only scenarios both runs have, so a full-suite run still
  // diffs apples-to-apples against a core (5-scenario) baseline.
  const afterIds = new Set((current?.scenarios ?? []).map((s) => s.id));
  const matchedIds = [...beforeById.keys()].filter((id) => afterIds.has(id));
  const sameSet =
    matchedIds.length === beforeById.size && matchedIds.length === afterIds.size;
  const matchedSummary = (scorecard) =>
    sameSet
      ? scorecard?.summary
      : summarizeResults(
          (scorecard?.scenarios ?? []).filter((s) => matchedIds.includes(s.id)),
        );
  const beforeSummary = matchedSummary(baseline);
  const afterSummary = matchedSummary(current);
  const perScenario = (current?.scenarios ?? []).map((after) => {
    const before = beforeById.get(after.id);
    return {
      id: after.id,
      beforePassed: before?.passed ?? null,
      afterPassed: after.passed,
      wallMs: deltaMetric(before?.metrics?.wallMs, after.metrics.wallMs),
      browserToolMs: deltaMetric(
        before?.metrics?.browserToolMs,
        after.metrics.browserToolMs,
      ),
      modelMs: deltaMetric(before?.metrics?.modelMs, after.metrics.modelMs),
      turns: deltaMetric(before?.metrics?.turns, after.metrics.turns),
      toolCalls: deltaMetric(before?.metrics?.toolCalls, after.metrics.toolCalls),
      observePromptChars: deltaMetric(
        before?.metrics?.observePromptChars,
        after.metrics.observePromptChars,
      ),
      cacheHitRatePct: deltaMetric(
        before?.efficiency?.cacheHitRatePct,
        after.efficiency.cacheHitRatePct,
      ),
    };
  });
  return {
    baselineTimestamp: baseline?.timestamp ?? null,
    currentTimestamp: current?.timestamp ?? null,
    matchedScenarioIds: matchedIds,
    summary: {
      accuracyPct: deltaMetric(
        beforeSummary?.accuracyPct,
        afterSummary?.accuracyPct,
      ),
      totalWallMs: deltaMetric(
        beforeSummary?.totalWallMs,
        afterSummary?.totalWallMs,
      ),
      totalBrowserToolMs: deltaMetric(
        beforeSummary?.totalBrowserToolMs,
        afterSummary?.totalBrowserToolMs,
      ),
      totalModelMs: deltaMetric(
        beforeSummary?.totalModelMs,
        afterSummary?.totalModelMs,
      ),
      totalTurns: deltaMetric(
        beforeSummary?.totalTurns,
        afterSummary?.totalTurns,
      ),
      totalToolCalls: deltaMetric(
        beforeSummary?.totalToolCalls,
        afterSummary?.totalToolCalls,
      ),
      totalObservePromptChars: deltaMetric(
        beforeSummary?.totalObservePromptChars,
        afterSummary?.totalObservePromptChars,
      ),
      cacheHitRatePct: deltaMetric(
        beforeSummary?.cacheHitRatePct,
        afterSummary?.cacheHitRatePct,
      ),
    },
    scenarios: perScenario,
    ...(baseline?.batchPrefixCache || current?.batchPrefixCache
      ? {
          batchPrefixCache: {
            sharedPrefixPct: deltaMetric(
              baseline?.batchPrefixCache?.sharedPrefixPct,
              current?.batchPrefixCache?.sharedPrefixPct,
            ),
            sharedPrefixChars: deltaMetric(
              baseline?.batchPrefixCache?.sharedPrefixChars,
              current?.batchPrefixCache?.sharedPrefixChars,
            ),
            turn1CachedPctJob2Plus: deltaMetric(
              baseline?.batchPrefixCache?.turn1CachedPctJob2Plus,
              current?.batchPrefixCache?.turn1CachedPctJob2Plus,
            ),
          },
        }
      : {}),
  };
}

function fmtSigned(value, unit = "") {
  if (value === null || value === undefined) return "n/a";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value}${unit}`;
}

export function formatScorecardMarkdown(scorecard, comparison = null) {
  const lines = [];
  lines.push(`# Multi-ATS Apply Eval Scorecard (${scorecard.mode})`);
  lines.push("");
  lines.push(
    `- **Result:** ${scorecard.summary.passed ? "PASS" : "FAIL"} (${scorecard.summary.passedCount}/${scorecard.summary.totalCount}, ${scorecard.summary.accuracyPct}%)`,
  );
  lines.push(
    `- **Totals:** wall \`${scorecard.summary.totalWallMs}ms\` · browser \`${scorecard.summary.totalBrowserToolMs}ms\` · model \`${scorecard.summary.totalModelMs}ms\` · turns \`${scorecard.summary.totalTurns}\` · toolCalls \`${scorecard.summary.totalToolCalls}\` · observeChars \`${scorecard.summary.totalObservePromptChars}\` · fields \`${scorecard.summary.totalFieldCount}\``,
  );
  lines.push(
    `- **Efficiency:** single-turn \`finish({ sendOutcome })\` \`${scorecard.summary.singleTurnFinishAdoption.adopted}/${scorecard.summary.singleTurnFinishAdoption.eligible}\` · parallel \`fill_fields+inspect_pickers\` \`${scorecard.summary.parallelFillInspectAdoption.adopted}/${scorecard.summary.parallelFillInspectAdoption.scenarios}\` · KV cache hit \`${scorecard.summary.cacheHitRatePct === null ? "n/a" : `${scorecard.summary.cacheHitRatePct}%`}\``,
  );
  if (scorecard.provider) {
    lines.push(
      `- **Provider:** \`${scorecard.provider.model}\` (${scorecard.provider.apiMode}, ${scorecard.provider.providerOrigin})`,
    );
  }
  lines.push("");
  lines.push(
    "| Scenario | Pass | State | Wall (ms) | Browser (ms) | Model (ms) | Turns | Calls | Observe Chars | Fields | 1-Turn Finish | Parallel Fill+Inspect | Cache Hit % |",
  );
  lines.push(
    "| --- | :---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | ---: |",
  );
  for (const s of scorecard.scenarios) {
    const finishCol =
      s.efficiency.singleTurnFinishWithSendOutcome === null
        ? "—"
        : s.efficiency.singleTurnFinishWithSendOutcome
          ? "yes"
          : "no";
    const parallelCol = s.efficiency.parallelFillAndInspectPickers ? "yes" : "no";
    const cacheCol =
      s.efficiency.cacheHitRatePct === null
        ? "n/a"
        : `${s.efficiency.cacheHitRatePct}%`;
    lines.push(
      `| ${s.id} | ${s.passed ? "PASS" : "FAIL"} | ${s.finalState} | ${s.metrics.wallMs} | ${s.metrics.browserToolMs} | ${s.metrics.modelMs} | ${s.metrics.turns} | ${s.metrics.toolCalls} | ${s.metrics.observePromptChars} | ${s.metrics.fieldCount} | ${finishCol} | ${parallelCol} | ${cacheCol} |`,
    );
  }

  const failing = scorecard.scenarios.filter((s) => s.failures.length > 0);
  if (failing.length > 0) {
    lines.push("");
    lines.push("## Failures");
    for (const s of failing) {
      for (const failure of s.failures) {
        lines.push(`- **${s.id}:** ${failure}`);
      }
    }
  }

  const batch = scorecard.batchPrefixCache;
  if (batch) {
    const cell = (text) => text.replace(/\|/gu, "\\|");
    lines.push("");
    lines.push("## Cross-Job Batch Prefix Cache");
    lines.push(
      `- **Result:** ${batch.passed ? "PASS" : "FAIL"} · ${(batch.jobs ?? []).map((job) => `${job.company}: ${job.finalState}`).join(", ")}`,
    );
    if (batch.turn1Chars !== undefined) {
      lines.push(
        `- **Shared Turn-1 prefix:** \`${batch.sharedPrefixChars}\` of \`${batch.turn1Chars}\` chars (\`${batch.sharedPrefixPct}%\`) over \`${batch.sharedMessages}\` identical messages · tools identical \`${batch.toolsIdentical}\` (\`${batch.toolsChars}\` chars) · intact before job-scoped blocks \`${batch.prefixIntactBeforeJobFacts}\``,
      );
      lines.push(
        `- **Job 2+ Turn-1 cached:** ${batch.turn1CachedPctJob2Plus === null ? "n/a (no provider usage in scripted mode)" : `\`${batch.turn1CachedPctJob2Plus}%\``}`,
      );
      lines.push("");
      lines.push("| # | Role | Chars | Block starts with |");
      lines.push("| ---: | --- | ---: | --- |");
      for (const block of batch.sharedBlocks) {
        lines.push(
          `| ${block.index} | ${block.role} | ${block.chars} | ${cell(block.head)} |`,
        );
      }
      if (batch.firstDivergence) {
        lines.push(
          `| ${batch.firstDivergence.index} | ${batch.firstDivergence.role} | — | *first per-job block:* ${cell(batch.firstDivergence.job2Head.slice(0, 60))} |`,
        );
      }
    }
    for (const failure of batch.failures ?? []) {
      lines.push(`- **Failure:** ${failure}`);
    }
  }

  if (comparison) {
    lines.push("");
    lines.push("## Baseline Diff");
    if (comparison.matchedScenarioIds) {
      lines.push(
        `- **Matched scenarios:** ${comparison.matchedScenarioIds.join(", ") || "none"}`,
      );
    }
    lines.push(
      `- **Summary:** accuracy \`${fmtSigned(comparison.summary.accuracyPct.delta, "%")}\` · wall \`${fmtSigned(comparison.summary.totalWallMs.delta, "ms")}\` (${fmtSigned(comparison.summary.totalWallMs.pct, "%")}) · browser \`${fmtSigned(comparison.summary.totalBrowserToolMs.delta, "ms")}\` · turns \`${fmtSigned(comparison.summary.totalTurns.delta)}\` · cache hit \`${fmtSigned(comparison.summary.cacheHitRatePct.delta, "%")}\``,
    );
    lines.push("");
    lines.push(
      "| Scenario | Accuracy | Wall Δ (ms) | Browser Δ (ms) | Turns Δ | Observe Chars Δ | Cache Hit Δ |",
    );
    lines.push("| --- | :---: | ---: | ---: | ---: | ---: | ---: |");
    for (const row of comparison.scenarios) {
      const acc = `${row.beforePassed === null ? "?" : row.beforePassed ? "PASS" : "FAIL"} -> ${row.afterPassed ? "PASS" : "FAIL"}`;
      lines.push(
        `| ${row.id} | ${acc} | ${fmtSigned(row.wallMs.delta)} | ${fmtSigned(row.browserToolMs.delta)} | ${fmtSigned(row.turns.delta)} | ${fmtSigned(row.observePromptChars.delta)} | ${fmtSigned(row.cacheHitRatePct.delta, "%")} |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

export async function runMultiAtsEval(options = {}) {
  const mode = options.mode ?? "scripted";
  const scenarioIds = options.scenarios ?? [...SCENARIO_IDS];
  const timeoutMs = options.timeoutMs ?? (mode === "live" ? 180_000 : 30_000);
  const liveConfig =
    mode === "live" ? resolveLiveModelConfig(options.env ?? process.env) : null;

  const { vite, mods } = await loadWorkspaceModules();
  const quietLogs = options.quietLogs ?? false;
  const origConsoleInfo = globalThis.console.info;
  const origConsoleLog = globalThis.console.log;
  if (quietLogs) {
    globalThis.console.info = () => {};
    globalThis.console.log = () => {};
  }
  let fixtureServer = null;
  let browser = null;
  try {
    fixtureServer = await startFixtureServer();
    browser = await chromium.launch({
      headless: true,
      env: buildMinimalChildEnv(process.env),
    });

    // Generate one real PDF artifact for all scenarios so SHA-256 verification
    // tests real multipart binary uploads end-to-end.
    const pdfPage = await browser.newPage();
    await pdfPage.setContent(`<meta charset="utf-8"><pre>${RESUME_TEXT}</pre>`);
    const resumeBytes = await pdfPage.pdf();
    await pdfPage.close();
    const resumeMeta = {
      filename: RESUME_FILENAME,
      type: "application/pdf",
      size: resumeBytes.length,
      sha256: createHash("sha256").update(resumeBytes).digest("hex"),
    };

    const scenarios = [];
    for (const scenarioId of scenarioIds) {
      const result = await runScenario({
        scenarioId,
        mode,
        browser,
        origin: fixtureServer.origin,
        mods,
        resumeBytes,
        resumeMeta,
        liveConfig,
        timeoutMs,
      });
      scenarios.push(result);
    }

    const summary = summarizeResults(scenarios);
    const batchPrefixCache = options.batchPrefix
      ? await runBatchPrefixCacheAudit({
          mode,
          browser,
          origin: fixtureServer.origin,
          mods,
          resumeBytes,
          resumeMeta,
          liveConfig,
          timeoutMs,
        })
      : null;
    return {
      schemaVersion: 1,
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      mode,
      ...(liveConfig ? { provider: liveConfig.publicSummary } : {}),
      resume: {
        filename: resumeMeta.filename,
        size: resumeMeta.size,
        sha256: resumeMeta.sha256,
      },
      summary,
      scenarios,
      ...(batchPrefixCache ? { batchPrefixCache } : {}),
    };
  } finally {
    if (quietLogs) {
      globalThis.console.info = origConsoleInfo;
      globalThis.console.log = origConsoleLog;
    }
    await browser?.close();
    if (fixtureServer) await fixtureServer.stop();
    await vite.close();
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const opts = parseEvalMultiAtsArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(formatEvalMultiAtsHelp());
      process.exit(0);
    }
    const scorecard = await runMultiAtsEval({
      mode: opts.mode,
      scenarios: opts.scenarios,
      timeoutMs: opts.timeoutMs ?? undefined,
      batchPrefix: opts.batchPrefix,
      quietLogs: true,
    });
    const comparison = opts.compare
      ? compareScorecards(
          JSON.parse(readFileSync(opts.compare, "utf8")),
          scorecard,
        )
      : null;
    const outputPayload = comparison ? { ...scorecard, comparison } : scorecard;
    const markdown = formatScorecardMarkdown(scorecard, comparison);

    if (opts.output) {
      mkdirSync(path.dirname(opts.output), { recursive: true });
      writeFileSync(opts.output, `${JSON.stringify(outputPayload, null, 2)}\n`);
    }
    if (opts.markdown) {
      mkdirSync(path.dirname(opts.markdown), { recursive: true });
      writeFileSync(opts.markdown, markdown);
    }

    if (opts.format === "markdown") {
      process.stdout.write(markdown);
    } else {
      process.stderr.write(`${markdown}\n`);
      process.stdout.write(`${JSON.stringify(outputPayload, null, 2)}\n`);
    }

    if (
      !scorecard.summary.passed ||
      scorecard.batchPrefixCache?.passed === false
    ) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(
      `eval-multi-ats failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
