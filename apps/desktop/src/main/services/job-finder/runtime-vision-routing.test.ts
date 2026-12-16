import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openJobStore, type JobStore } from "@nestor/db/job-store";
import {
  createFreshStartCandidateProfile,
  JobSearchPreferencesSchema,
  type BrowserVisualAnalysisInput,
  type ResumeDocumentBundle,
} from "@nestor/contracts";
import { resetAiAccessState } from "@nestor/ai-providers/access-state";
import {
  AiCredentialsVault,
  type AiKeyEncryption,
} from "../ai-credentials-vault";
import { createAiProviderControlService } from "../ai-provider-control";
import type * as AiProviderControlModule from "../ai-provider-control";

let activeControlService: ReturnType<typeof createAiProviderControlService> | null =
  null;

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => "",
  },
}));

vi.mock("../ai-provider-control", async (importOriginal) => {
  const actual = await importOriginal<typeof AiProviderControlModule>();
  return {
    ...actual,
    resolveDesktopAiRouting: (env?: NodeJS.ProcessEnv) =>
      activeControlService
        ? activeControlService.resolveRouting(env)
        : actual.resolveDesktopAiRouting(env),
  };
});

function fakeEncryption(): AiKeyEncryption {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "keychain",
    encryptString: (value) =>
      Buffer.from(
        `ENC:${Buffer.from(value, "utf8").toString("base64")}`,
        "utf8",
      ),
    decryptString: (buf) => {
      const text = buf.toString("utf8");
      if (!text.startsWith("ENC:")) throw new Error("bad cipher");
      return Buffer.from(text.slice(4), "base64").toString("utf8");
    },
  };
}

const tempDirs: string[] = [];
const openStores: JobStore[] = [];

function createControlHarness(env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-vision-routing-"));
  tempDirs.push(dir);
  const store = openJobStore(":memory:");
  openStores.push(store);
  const vault = new AiCredentialsVault(
    path.join(dir, "ai-provider-keys.json"),
    fakeEncryption(),
  );
  const service = createAiProviderControlService({ store, vault, env });
  activeControlService = service;
  return { service, store, vault };
}

function createScannedResumeInput() {
  const profile = createFreshStartCandidateProfile();
  const preferences = JobSearchPreferencesSchema.parse({
    minimumSalaryUsd: 0,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  });
  const documentBundle: ResumeDocumentBundle = {
    id: "bundle_scanned_1",
    runId: "run_scanned_1",
    sourceResumeId: profile.baseResume.id,
    sourceFileKind: "pdf",
    primaryParserKind: "pdfjs_text",
    parserKinds: ["pdfjs_text"],
    createdAt: "2026-04-10T10:00:00.000Z",
    warnings: [],
    languageHints: [],
    pages: [
      {
        pageNumber: 1,
        text: "",
        charCount: 0,
        parserKinds: ["pdfjs_text"],
        usedOcr: false,
        routeKind: "ocr_first",
        quality: {
          score: 0.1,
          textDensity: 0,
          tokenCount: 0,
          lineCount: 0,
          blockCount: 0,
          columnLikelihood: 0,
          readingOrderConfidence: 0.1,
          nativeTextCoverage: 0,
          ocrConfidence: null,
          imageCoverageRatio: 0.98,
          invalidUnicodeRatio: 0,
        },
        qualityWarnings: ["No embedded text layer detected."],
      },
    ],
    blocks: [],
    fullText: "",
  };

  return {
    existingProfile: profile,
    existingSearchPreferences: preferences,
    documentBundle,
    visionArtifact: {
      id: "vision_artifact_desktop_1",
      runId: "run_scanned_1",
      sourceResumeId: profile.baseResume.id,
      sourceFileKind: "pdf" as const,
      createdAt: "2026-04-10T10:00:00.000Z",
      retained: "temporary" as const,
      pages: [
        {
          id: "vision_page_desktop_1",
          sourceResumeId: profile.baseResume.id,
          sourceFileKind: "pdf" as const,
          pageNumber: 1,
          renderKind: "pdf_page_image" as const,
          mimeType: "image/png",
          width: 1200,
          height: 1600,
          byteLength: 4,
          sha256: "d".repeat(64),
          dataUrl: "data:image/png;base64,AAAA",
          storagePath: null,
          retained: "temporary" as const,
          generatedAt: "2026-04-10T10:00:00.000Z",
          warnings: [],
        },
      ],
      warnings: [],
    },
  };
}

function createBrowserVisualInput(): BrowserVisualAnalysisInput {
  return {
    snapshot: {
      id: "visual_snapshot_desktop_1",
      capturedAt: "2026-04-10T10:00:00.000Z",
      url: "https://jobs.example.test/search",
      pageTitle: "Search",
      mode: "viewport",
      purpose: "source_debug",
      label: "Search results",
      region: null,
      viewport: { x: 0, y: 0, width: 1280, height: 800 },
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AAAA",
      storagePath: null,
      retention: {
        retention: "temporary",
        redactionLevel: "standard",
        reason: "Synthetic browser visual routing test.",
        expiresAt: null,
      },
      warnings: [],
    },
    context: {
      purpose: "source_debug",
      taskGoal: "Inspect visible search controls.",
      pageUrl: "https://jobs.example.test/search",
      pageTitle: "Search",
      visibleTextSample: "Search jobs. Filter by location.",
      domSignals: [],
      sourceDebug: {
        phase: "site_structure_mapping",
        targetLabel: "Example jobs",
        knownFacts: [],
      },
      apply: null,
    },
  };
}

function stubRecordingFetch() {
  const recorded: Array<{
    url: string;
    authorization: string | null;
    model: string | null;
  }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const headers = new Headers(init?.headers);
    const body = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as { model?: string; input?: unknown; messages?: unknown };
    recorded.push({
      url,
      authorization: headers.get("Authorization"),
      model: body.model ?? null,
    });
    const serialized = JSON.stringify(body);
    const isBrowserVisual = serialized.includes("visual_snapshot_desktop_1");
    const jsonPayload = isBrowserVisual
      ? {
          summary: "Search controls visible.",
          visibleControls: ["Search input"],
          observations: [],
        }
      : { candidates: [], notes: [] };
    return Promise.resolve(
      new Response(
        JSON.stringify(
          url.endsWith("/responses")
            ? {
                output: [
                  {
                    type: "message",
                    content: [
                      {
                        type: "output_text",
                        text: JSON.stringify(jsonPayload),
                      },
                    ],
                  },
                ],
              }
            : {
                choices: [
                  {
                    message: {
                      content: JSON.stringify(jsonPayload),
                    },
                  },
                ],
              },
        ),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  });
  return recorded;
}

afterEach(() => {
  activeControlService = null;
  resetAiAccessState();
  vi.restoreAllMocks();
  for (const store of openStores.splice(0)) {
    try {
      if (store.db.isOpen) store.close();
    } catch {
      // Ignore cleanup race.
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race.
    }
  }
});

describe("desktop runtime vision routing", () => {
  test("fresh setup resume vision and browser vision follow in-app Settings > AI saves, key rotations, writing overrides, and key clears without restart", async () => {
    const env: NodeJS.ProcessEnv = { NESTOR_AI_STREAMING: "0" };
    const { service } = createControlHarness(env);
    const recorded = stubRecordingFetch();

    const { createDesktopJobFinderAiClient, createDesktopResumeVisionProvider } =
      await import("./runtime");
    const visionProvider = createDesktopResumeVisionProvider(env);
    const aiClient = createDesktopJobFinderAiClient(env);

    // 1. Fresh setup with no env or keychain keys starts deterministic.
    expect(visionProvider.getStatus()).toMatchObject({
      kind: "deterministic",
      model: null,
      baseUrl: null,
    });
    const freshResume = await visionProvider.extractResumeVision(
      createScannedResumeInput(),
    );
    const freshBrowser = await aiClient.analyzeBrowserVisualSnapshot!(
      createBrowserVisualInput(),
    );
    expect(freshResume.analysisProviderKind).toBe("deterministic");
    expect(freshBrowser.providerKind).toBe("deterministic");
    expect(recorded).toHaveLength(0);

    // 2. Saving a keychain key + Settings > AI route activates both without restart.
    service.saveApiKey({ providerId: "meta_ai", apiKey: "meta-live-key-1" });
    service.updateSettings({
      configuredInApp: true,
      providerId: "meta_ai",
      model: "muse-ember-1.1",
      apiMode: "responses",
      reasoningEffort: "high",
      stageOverrides: {},
    });

    expect(visionProvider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      ready: true,
      model: "muse-ember-1.1",
      baseUrl: "https://api.meta.ai/v1",
    });
    const metaResume = await visionProvider.extractResumeVision(
      createScannedResumeInput(),
    );
    const metaBrowser = await aiClient.analyzeBrowserVisualSnapshot!(
      createBrowserVisualInput(),
    );
    expect(metaResume.analysisProviderKind).toBe("openai_compatible_vision");
    expect(metaBrowser.providerKind).toBe("openai_compatible_vision");
    expect(recorded).toEqual([
      {
        url: "https://api.meta.ai/v1/responses",
        authorization: "Bearer meta-live-key-1",
        model: "muse-ember-1.1",
      },
      {
        url: "https://api.meta.ai/v1/responses",
        authorization: "Bearer meta-live-key-1",
        model: "muse-ember-1.1",
      },
    ]);

    // 3. Key rotation updates both providers immediately.
    service.saveApiKey({ providerId: "meta_ai", apiKey: "meta-live-key-2" });
    await visionProvider.extractResumeVision(createScannedResumeInput());
    await aiClient.analyzeBrowserVisualSnapshot!(createBrowserVisualInput());
    expect(recorded.slice(-2)).toEqual([
      {
        url: "https://api.meta.ai/v1/responses",
        authorization: "Bearer meta-live-key-2",
        model: "muse-ember-1.1",
      },
      {
        url: "https://api.meta.ai/v1/responses",
        authorization: "Bearer meta-live-key-2",
        model: "muse-ember-1.1",
      },
    ]);

    // 4. Writing stage override routes resume vision to OpenAI while browser vision stays on Meta.
    service.saveApiKey({ providerId: "openai", apiKey: "openai-writing-key" });
    service.updateSettings({
      configuredInApp: true,
      providerId: "meta_ai",
      model: "muse-ember-1.1",
      apiMode: "responses",
      reasoningEffort: "high",
      stageOverrides: {
        writing: {
          providerId: "openai",
          baseUrl: "https://api.openai.com/v1",
          apiMode: "responses",
          model: "gpt-6.2-sol",
          reasoningEffort: "high",
        },
      },
    });
    expect(visionProvider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      model: "gpt-6.2-sol",
      baseUrl: "https://api.openai.com/v1",
    });
    await visionProvider.extractResumeVision(createScannedResumeInput());
    await aiClient.analyzeBrowserVisualSnapshot!(createBrowserVisualInput());
    expect(recorded.slice(-2)).toEqual([
      {
        url: "https://api.openai.com/v1/responses",
        authorization: "Bearer openai-writing-key",
        model: "gpt-6.2-sol",
      },
      {
        url: "https://api.meta.ai/v1/responses",
        authorization: "Bearer meta-live-key-2",
        model: "muse-ember-1.1",
      },
    ]);

    // 5. Clearing OpenAI key drops resume vision to deterministic without leaking Meta's key to OpenAI.
    const countBeforeClear = recorded.length;
    service.clearApiKey({ providerId: "openai" });
    expect(visionProvider.getStatus().kind).toBe("deterministic");
    const afterClearResume = await visionProvider.extractResumeVision(
      createScannedResumeInput(),
    );
    expect(afterClearResume.analysisProviderKind).toBe("deterministic");
    expect(recorded).toHaveLength(countBeforeClear);
  });

  test("preserves explicit visual env overrides, prevents cross-origin key leakage, and keeps deterministic QA intact", async () => {
    const envWithExplicitCrossOrigin: NodeJS.ProcessEnv = {
      NESTOR_AI_STREAMING: "0",
      NESTOR_RESUME_VISION_BASE_URL: "https://separate-vision.example.test/v1",
      NESTOR_RESUME_VISION_MODEL: "gpt-5.6-luna",
      NESTOR_BROWSER_VISION_API_KEY: "dedicated-browser-vision-key",
      NESTOR_BROWSER_VISION_BASE_URL: "https://browser-vision.example.test/v1",
      NESTOR_BROWSER_VISION_MODEL: "gpt-5.6-luna",
      NESTOR_BROWSER_VISION_API_MODE: "responses",
    };
    const { service } = createControlHarness(envWithExplicitCrossOrigin);
    const recorded = stubRecordingFetch();

    service.saveApiKey({ providerId: "openai", apiKey: "sk-openai-never-leak" });
    service.updateSettings({
      configuredInApp: true,
      providerId: "openai",
      model: "gpt-6.2-sol",
      apiMode: "responses",
      reasoningEffort: "high",
      stageOverrides: {},
    });

    const { createDesktopJobFinderAiClient, createDesktopResumeVisionProvider } =
      await import("./runtime");
    const visionProvider = createDesktopResumeVisionProvider(
      envWithExplicitCrossOrigin,
    );
    const aiClient = createDesktopJobFinderAiClient(envWithExplicitCrossOrigin);

    // Resume vision has a different-origin explicit URL with no key -> deterministic, zero leakage.
    expect(visionProvider.getStatus().kind).toBe("deterministic");
    await visionProvider.extractResumeVision(createScannedResumeInput());
    expect(recorded).toHaveLength(0);

    // Browser vision has an explicit URL + dedicated key -> preserved, never overwritten by OpenAI key.
    await aiClient.analyzeBrowserVisualSnapshot!(createBrowserVisualInput());
    expect(recorded).toEqual([
      {
        url: "https://browser-vision.example.test/v1/responses",
        authorization: "Bearer dedicated-browser-vision-key",
        model: "gpt-5.6-luna",
      },
    ]);

    // Deterministic QA ignores both Settings > AI and env credentials.
    const qaEnv: NodeJS.ProcessEnv = {
      ...envWithExplicitCrossOrigin,
      NESTOR_ENABLE_TEST_API: "1",
    };
    const qaVision = createDesktopResumeVisionProvider(qaEnv);
    const qaClient = createDesktopJobFinderAiClient(qaEnv);
    expect(qaVision.getStatus().kind).toBe("deterministic");
    const qaResume = await qaVision.extractResumeVision(
      createScannedResumeInput(),
    );
    const qaBrowser = await qaClient.analyzeBrowserVisualSnapshot!(
      createBrowserVisualInput(),
    );
    expect(qaResume.analysisProviderKind).toBe("deterministic");
    expect(qaBrowser.providerKind).toBe("deterministic");
    expect(recorded).toHaveLength(1);
  });
});
