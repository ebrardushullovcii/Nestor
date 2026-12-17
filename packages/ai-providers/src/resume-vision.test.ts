import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";

import { createResumeImportFixtureBundle } from "./resume-import-fixtures";
import { withModelProviderProgress } from "./model-request-events";
import {
  createProfile,
  createPreferences,
  mockCapturingJsonFetch,
} from "./test-fixtures";
import {
  createDynamicResumeVisionProvider,
  createOpenAiCompatibleResumeVisionProvider,
  createResumeVisionProviderFromEnvironment,
} from "./resume-vision";
import type { StageRoutedClientResolution } from "./route-env";

function createVisionArtifactFixture() {
  return {
    id: "vision_artifact_1",
    runId: "run_1",
    sourceResumeId: "resume_1",
    sourceFileKind: "pdf" as const,
    createdAt: "2026-04-10T10:00:00.000Z",
    retained: "temporary" as const,
    pages: [
      {
        id: "vision_page_1",
        sourceResumeId: "resume_1",
        sourceFileKind: "pdf" as const,
        pageNumber: 1,
        renderKind: "pdf_page_image" as const,
        mimeType: "image/png",
        width: 1200,
        height: 1600,
        byteLength: 4,
        sha256: "abc123",
        dataUrl: "data:image/png;base64,AAAA",
        storagePath: null,
        retained: "temporary" as const,
        generatedAt: "2026-04-10T10:00:00.000Z",
        warnings: [],
      },
    ],
    warnings: [],
  };
}

describe("resume vision provider", () => {
  afterEach(() => {
    // Individual mocks restore fetch explicitly; this keeps tests isolated when assertions fail early.
    vi.restoreAllMocks();
    delete process.env.NESTOR_RESUME_VISION_API_KEY;
  });

  function createTwoBatchScan() {
    const provider = createOpenAiCompatibleResumeVisionProvider({
      apiKey: "test-key",
      baseUrl: "https://vision.example.test/v1",
      model: "muse-ember-1.1-free",
      apiMode: "responses",
      reasoningEffort: "high",
      maxPagesPerBatch: 1,
      retryBaseDelayMs: 100,
    });
    const artifact = createVisionArtifactFixture();
    const input = {
      existingProfile: createProfile(),
      existingSearchPreferences: createPreferences(),
      documentBundle: createResumeImportFixtureBundle({
        id: "two_pages",
        pageTexts: ["Page one", "Page two"],
        blocks: [],
      }),
      visionArtifact: {
        ...artifact,
        pages: [1, 2].map((pageNumber) => ({
          ...artifact.pages[0]!,
          id: "page_" + pageNumber,
          pageNumber,
        })),
      },
    };
    return { provider, input };
  }

  test("aborting a vision request stops later batches and leaves the next import usable", async () => {
    const { provider, input } = createTwoBatchScan();
    const stop = new AbortController();
    const response = () =>
      Response.json({ output_text: JSON.stringify({ candidates: [] }) });
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => {
        stop.abort();
        return Promise.resolve(response());
      })
      .mockImplementation(() => Promise.resolve(response()));

    await expect(
      provider.extractResumeVision({ ...input, signal: stop.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    await expect(provider.extractResumeVision(input)).resolves.toMatchObject({
      fallbackUsed: false,
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  test("stop interrupts a visual scan reconnect after malformed SSE data", async () => {
    const { provider, input } = createTwoBatchScan();
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response('data: {"broken":\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .mockImplementation(() =>
        Promise.resolve(Response.json({ output_text: '{"candidates":[]}' })),
      );
    const stop = new AbortController();
    const scan = withModelProviderProgress(
      (waiting) => {
        if (waiting) stop.abort();
      },
      () => provider.extractResumeVision({ ...input, signal: stop.signal }),
    );
    await expect(scan).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledOnce();
  });

  test("normalizes model candidates and preserves visual evidence", async () => {
    const fetchMock = mockCapturingJsonFetch({
      choices: [
        {
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  target: "identity.headline",
                  label: "Headline",
                  value: "Staff Platform Engineer",
                  confidence: "0.84",
                  notes: "visible near the top of the resume",
                  alternatives: "Senior Software Engineer",
                  evidenceText: "Staff Platform Engineer",
                  visualEvidence: [
                    {
                      pageNumber: 1,
                      regionHint: "top headline",
                      confidence: "0.86",
                    },
                  ],
                },
                {
                  target: { section: "unknown_section", key: "ignored" },
                  value: "ignore me",
                },
              ],
              notes: ["vision read completed"],
              warnings: ["low image contrast"],
            }),
          },
        },
      ],
    });
    const provider = createOpenAiCompatibleResumeVisionProvider({
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "gpt-5.6-luna",
      maxPagesPerBatch: 1,
    });
    const bundle = createResumeImportFixtureBundle({
      id: "vision_test_bundle",
      pageTexts: ["Alex Vanguard\nSenior Software Engineer"],
      blocks: [
        {
          id: "block_1",
          pageNumber: 1,
          readingOrder: 0,
          text: "Alex Vanguard",
          kind: "heading",
          sectionHint: "identity",
          bbox: null,
          sourceParserKinds: ["local_pdf_layout"],
          sourceConfidence: 0.9,
        },
      ],
    });

    try {
      const result = await provider.extractResumeVision({
        existingProfile: createProfile(),
        existingSearchPreferences: createPreferences(),
        documentBundle: bundle,
        visionArtifact: {
          id: "vision_artifact_1",
          runId: "run_1",
          sourceResumeId: "resume_1",
          sourceFileKind: "pdf",
          createdAt: "2026-04-10T10:00:00.000Z",
          retained: "temporary",
          pages: [
            {
              id: "vision_page_1",
              sourceResumeId: "resume_1",
              sourceFileKind: "pdf",
              pageNumber: 1,
              renderKind: "pdf_page_image",
              mimeType: "image/png",
              width: 1200,
              height: 1600,
              byteLength: 4,
              sha256: "abc123",
              dataUrl: "data:image/png;base64,AAAA",
              storagePath: null,
              retained: "temporary",
              generatedAt: "2026-04-10T10:00:00.000Z",
              warnings: [],
            },
          ],
          warnings: [],
        },
      });

      const headline = result.candidates.find(
        (candidate) => candidate.target.key === "headline",
      );
      expect(result.analysisProviderKind).toBe("openai_compatible_vision");
      expect(headline?.confidence).toBe(0.84);
      expect(headline?.notes).toEqual(["visible near the top of the resume"]);
      expect(headline?.alternatives).toEqual(["Senior Software Engineer"]);
      expect(headline?.visualEvidence?.[0]).toMatchObject({
        branch: "vision",
        sourceFileKind: "pdf",
        pageNumber: 1,
        regionHint: "top headline",
        confidence: 0.86,
      });
      expect(
        result.candidates.some(
          (candidate) => candidate.target.key === "ignored",
        ),
      ).toBe(false);
      expect(fetchMock.getCapturedBody()).toContain("image_url");
      const request = z
        .object({
          messages: z.array(
            z.object({
              content: z.union([
                z.string(),
                z.array(z.object({ text: z.string().optional() })),
              ]),
            }),
          ),
        })
        .parse(JSON.parse(fetchMock.getCapturedBody()) as unknown);
      const userContent = request.messages[1]?.content;
      const instruction = z
        .object({
          targetContract: z.object({
            candidateExample: z.unknown(),
            recordTargets: z.array(z.string()),
          }),
        })
        .parse(
          JSON.parse(
            Array.isArray(userContent) ? (userContent[0]?.text ?? "{}") : "{}",
          ) as unknown,
        );
      expect(instruction.targetContract.candidateExample).toMatchObject({
        target: { section: "identity", key: "fullName", recordId: null },
        visualEvidence: [{ pageNumber: 1 }],
      });
      expect(instruction.targetContract.recordTargets).toContain(
        "experience.record",
      );
      expect(result.warnings).toContain(
        "1 resume visual candidate(s) were ignored because their targets did not match the required section and key format.",
      );
    } finally {
      fetchMock.restore();
    }
  });

  test("reports a malformed scan instead of crediting a model whose bare targets were all discarded", async () => {
    // Reproduces the live scanned-resume response: visible text was read,
    // but the model emitted bare keys rather than the canonical target shape.
    const fetchMock = mockCapturingJsonFetch({
      choices: [
        {
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  target: "fullName",
                  value: "Alex Sample",
                  evidenceText: "Alex Sample",
                  confidence: 0.99,
                },
                {
                  target: "experience",
                  value: { companyName: "Sample Labs", title: "Engineer" },
                  confidence: 0.95,
                },
              ],
              notes: ["All values transcribed literally from the page image."],
            }),
          },
        },
      ],
    });
    const provider = createOpenAiCompatibleResumeVisionProvider({
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-vision-model",
    });
    try {
      const result = await provider.extractResumeVision({
        existingProfile: createProfile(),
        existingSearchPreferences: createPreferences(),
        documentBundle: createResumeImportFixtureBundle({
          id: "image_only_bundle",
          pageTexts: [""],
          blocks: [],
        }),
        visionArtifact: createVisionArtifactFixture(),
      });
      expect(result.candidates).toEqual([]);
      expect(result.analysisProviderKind).toBe("deterministic");
      expect(result.fallbackUsed).toBe(true);
      expect(result.primaryErrorMessage).toMatch(
        /none had a valid target with a section and key/,
      );
      expect(result.fallback?.kind).toBe("provider_error");
    } finally {
      fetchMock.restore();
    }
  });

  test("reports an invalid response envelope instead of treating missing candidates as an empty scan", async () => {
    const fetchMock = mockCapturingJsonFetch({
      choices: [
        {
          message: {
            content: JSON.stringify({ notes: ["The page was read."] }),
          },
        },
      ],
    });
    const provider = createOpenAiCompatibleResumeVisionProvider({
      apiKey: "test-key",
      baseUrl: "https://example.com/v1",
      model: "test-vision-model",
    });
    try {
      const result = await provider.extractResumeVision({
        existingProfile: createProfile(),
        existingSearchPreferences: createPreferences(),
        documentBundle: createResumeImportFixtureBundle({
          id: "missing_candidates",
          pageTexts: [""],
          blocks: [],
        }),
        visionArtifact: createVisionArtifactFixture(),
      });
      expect(result.fallbackUsed).toBe(true);
      expect(result.primaryErrorMessage).toMatch(
        /did not return a candidates array/,
      );
    } finally {
      fetchMock.restore();
    }
  });

  test("reports the deterministic source and a structured fallback when the vision model call fails", async () => {
    const cases = [
      {
        name: "provider error",
        rejection: new Error("Vision endpoint returned 500"),
        expectedKind: "provider_error" as const,
        expectedReason: /returned 500/i,
      },
    ];

    for (const testCase of cases) {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(() =>
        Promise.reject(testCase.rejection),
      ) as unknown as typeof globalThis.fetch;

      try {
        const provider = createOpenAiCompatibleResumeVisionProvider({
          apiKey: "test-key",
          baseUrl: "https://example.com/v1",
          model: "gpt-5.6-luna",
          maxPagesPerBatch: 1,
        });
        const result = await provider.extractResumeVision({
          existingProfile: createProfile(),
          existingSearchPreferences: createPreferences(),
          documentBundle: createResumeImportFixtureBundle({
            id: "vision_fallback_bundle",
            pageTexts: ["Alex Vanguard\nSenior Software Engineer"],
            blocks: [
              {
                id: "block_1",
                pageNumber: 1,
                readingOrder: 0,
                text: "Alex Vanguard",
                kind: "heading",
                sectionHint: "identity",
                bbox: null,
                sourceParserKinds: ["local_pdf_layout"],
                sourceConfidence: 0.9,
              },
            ],
          }),
          visionArtifact: createVisionArtifactFixture(),
        });

        // Every candidate here comes from the deterministic reader, so the
        // run must not record the configured vision model as the source.
        expect(result.analysisProviderKind, testCase.name).toBe(
          "deterministic",
        );
        expect(result.analysisProviderLabel, testCase.name).toBe(
          "Deterministic resume vision fallback",
        );
        expect(result.fallbackUsed, testCase.name).toBe(true);
        expect(result.fallback?.kind, testCase.name).toBe(
          testCase.expectedKind,
        );
        expect(result.fallback?.reason ?? "", testCase.name).toMatch(
          testCase.expectedReason,
        );
        expect(result.primaryErrorMessage ?? "", testCase.name).toMatch(
          testCase.expectedReason,
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  });

  test("uses the shared AI provider config for vision when vision-specific config is absent", () => {
    const provider = createResumeVisionProviderFromEnvironment({
      NESTOR_AI_API_KEY: "shared-test-key",
      NESTOR_AI_BASE_URL: "https://shared.example.com/v1",
    });

    expect(provider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      role: "vision",
      ready: true,
      label: "Resume visual scan",
      model: "muse-ember-1.1",
      baseUrl: "https://shared.example.com/v1",
      modelContextWindowTokens: 128_000,
      reservedHeadroomTokens: 30_000,
      requestTimeoutMs: null,
    });
  });

  test("preserves explicitly selected Muse Responses vision with shared credentials", async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = "";
    let capturedAuthorization = "";
    let capturedBody: unknown = null;

    globalThis.fetch = ((url, init) => {
      capturedUrl =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const headers = new Headers(init?.headers);
      capturedAuthorization = headers.get("Authorization") ?? "";
      capturedBody = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      );

      return Promise.resolve(
        new Response(
          JSON.stringify({
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({ candidates: [], notes: [] }),
                  },
                ],
              },
            ],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      );
    }) as typeof fetch;

    const provider = createResumeVisionProviderFromEnvironment({
      NESTOR_AI_API_KEY: "shared-test-key",
      NESTOR_AI_BASE_URL: "https://shared.example.com/v1",
      NESTOR_AI_VISION_MODEL: "muse-spark-1.3-contributor",
      NESTOR_AI_VISION_API_MODE: "responses",
      NESTOR_AI_VISION_REASONING_EFFORT: "xhigh",
    });
    const bundle = createResumeImportFixtureBundle({
      id: "shared_vision_config_bundle",
      pageTexts: ["Alex Vanguard\nSenior Software Engineer"],
      blocks: [
        {
          id: "block_1",
          pageNumber: 1,
          readingOrder: 0,
          text: "Alex Vanguard",
          kind: "heading",
          sectionHint: "identity",
          bbox: null,
          sourceParserKinds: ["local_pdf_layout"],
          sourceConfidence: 0.9,
        },
      ],
    });

    try {
      await provider.extractResumeVision({
        existingProfile: createProfile(),
        existingSearchPreferences: createPreferences(),
        documentBundle: bundle,
        visionArtifact: {
          id: "vision_artifact_shared_config",
          runId: "run_1",
          sourceResumeId: "resume_1",
          sourceFileKind: "pdf",
          createdAt: "2026-04-10T10:00:00.000Z",
          retained: "temporary",
          pages: [
            {
              id: "vision_page_1",
              sourceResumeId: "resume_1",
              sourceFileKind: "pdf",
              pageNumber: 1,
              renderKind: "pdf_page_image",
              mimeType: "image/png",
              width: 1200,
              height: 1600,
              byteLength: 4,
              sha256: "abc123",
              dataUrl: "data:image/png;base64,AAAA",
              storagePath: null,
              retained: "temporary",
              generatedAt: "2026-04-10T10:00:00.000Z",
              warnings: [],
            },
          ],
          warnings: [],
        },
      });

      expect(capturedUrl).toBe("https://shared.example.com/v1/responses");
      expect(capturedAuthorization).toBe("Bearer shared-test-key");
      expect(capturedBody).toMatchObject({
        model: "muse-spark-1.3-contributor",
        store: false,
        reasoning: { effort: "xhigh" },
        text: { format: { type: "json_object" } },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("deterministic visual fallback does not treat role headlines as names", async () => {
    const provider = createResumeVisionProviderFromEnvironment({});
    const bundle = createResumeImportFixtureBundle({
      id: "role_headline_vision_fallback_bundle",
      pageTexts: [
        "Senior Software Engineer\nTampa, FL\nowen.mercer@example.test",
      ],
      blocks: [
        {
          id: "block_1",
          pageNumber: 1,
          readingOrder: 0,
          text: "Senior Software Engineer",
          kind: "heading",
          sectionHint: "identity",
          bbox: null,
          sourceParserKinds: ["local_pdf_layout"],
          sourceConfidence: 0.9,
        },
        {
          id: "block_2",
          pageNumber: 1,
          readingOrder: 1,
          text: "owen.mercer@example.test",
          kind: "contact",
          sectionHint: "contact",
          bbox: null,
          sourceParserKinds: ["local_pdf_layout"],
          sourceConfidence: 0.9,
        },
      ],
    });

    const result = await provider.extractResumeVision({
      existingProfile: createProfile(),
      existingSearchPreferences: createPreferences(),
      documentBundle: bundle,
      visionArtifact: {
        id: "vision_artifact_role_headline",
        runId: "run_1",
        sourceResumeId: "resume_1",
        sourceFileKind: "pdf",
        createdAt: "2026-04-10T10:00:00.000Z",
        retained: "temporary",
        pages: [
          {
            id: "vision_page_1",
            sourceResumeId: "resume_1",
            sourceFileKind: "pdf",
            pageNumber: 1,
            renderKind: "pdf_page_image",
            mimeType: "image/png",
            width: 1200,
            height: 1600,
            byteLength: 4,
            sha256: "abc123",
            dataUrl: "data:image/png;base64,AAAA",
            storagePath: null,
            retained: "temporary",
            generatedAt: "2026-04-10T10:00:00.000Z",
            warnings: [],
          },
        ],
        warnings: [],
      },
    });

    expect(
      result.candidates.some(
        (candidate) =>
          candidate.target.section === "identity" &&
          candidate.target.key === "fullName" &&
          candidate.value === "Senior Software Engineer",
      ),
    ).toBe(false);
    expect(
      result.candidates.some(
        (candidate) =>
          candidate.target.section === "contact" &&
          candidate.target.key === "email" &&
          candidate.value === "owen.mercer@example.test",
      ),
    ).toBe(true);
  });

  test("prefers vision-specific config over the shared AI provider config", () => {
    const provider = createResumeVisionProviderFromEnvironment({
      NESTOR_AI_API_KEY: "shared-test-key",
      NESTOR_AI_BASE_URL: "https://shared.example.com/v1",
      NESTOR_AI_VISION_API_KEY: "vision-test-key",
      NESTOR_AI_VISION_BASE_URL: "https://vision.example.com/v1",
      NESTOR_AI_VISION_MODEL: "test-vision-model",
      NESTOR_RESUME_VISION_API_KEY: "resume-vision-test-key",
      NESTOR_RESUME_VISION_BASE_URL: "https://resume-vision.example.com/v1",
      NESTOR_RESUME_VISION_MODEL: "resume-vision-model",
    });

    expect(provider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      ready: true,
      model: "resume-vision-model",
      baseUrl: "https://resume-vision.example.com/v1",
    });
  });

  test("uses the shared AI vision model override with the shared API key", () => {
    const provider = createResumeVisionProviderFromEnvironment({
      NESTOR_AI_API_KEY: "shared-test-key",
      NESTOR_AI_BASE_URL: "https://shared.example.com/v1",
      NESTOR_AI_VISION_MODEL: "shared-vision-model",
    });

    expect(provider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      ready: true,
      model: "shared-vision-model",
      baseUrl: "https://shared.example.com/v1",
    });
  });

  test("keeps shared vision routing separate from a Chat Completions text provider", () => {
    const provider = createResumeVisionProviderFromEnvironment({
      NESTOR_AI_API_KEY: "go-test-key",
      NESTOR_AI_BASE_URL: "https://text.example.com/v1",
      NESTOR_AI_API_MODE: "chat_completions",
      NESTOR_AI_REASONING_EFFORT: "max",
      NESTOR_AI_VISION_BASE_URL: "https://vision.example.com/v1",
      NESTOR_AI_VISION_MODEL: "gpt-5.6-luna",
      NESTOR_AI_VISION_API_MODE: "responses",
      NESTOR_AI_VISION_REASONING_EFFORT: "high",
    });

    expect(provider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      ready: true,
      model: "gpt-5.6-luna",
      baseUrl: "https://vision.example.com/v1",
    });
  });

  test("falls back to deterministic vision without any configured API key", () => {
    const provider = createResumeVisionProviderFromEnvironment({});

    expect(provider.getStatus()).toMatchObject({
      kind: "deterministic",
      role: "vision",
      ready: true,
      model: null,
    });
  });

  test("dynamic resume vision provider activates on Settings > AI save, rotates keys, follows writing overrides, and clears cleanly", async () => {
    const calls: Array<{
      url: string;
      authorization: string | null;
      apiKeyHeader: string | null;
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
      ) as { model?: string };
      calls.push({
        url,
        authorization: headers.get("Authorization"),
        apiKeyHeader: headers.get("x-api-key"),
        model: body.model ?? null,
      });
      if (url.endsWith("/responses")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              output: [
                {
                  type: "message",
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify({ candidates: [], notes: [] }),
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/messages")) {
        const sse = [
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: body.model ?? "claude-opus-5-5", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: JSON.stringify({ candidates: [], notes: [] }) } })}\n\n`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 8 } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ].join("");
        return Promise.resolve(
          new Response(sse, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ candidates: [], notes: [] }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });

    const bundle = createResumeImportFixtureBundle({
      id: "dynamic_vision_scanned",
      pageTexts: [""],
      blocks: [],
    });
    const scanInput = () => ({
      existingProfile: createProfile(),
      existingSearchPreferences: createPreferences(),
      documentBundle: bundle,
      visionArtifact: createVisionArtifactFixture(),
    });

    // 1. Fresh setup (no env keys, no Settings > AI): deterministic, 0 calls.
    let resolution: StageRoutedClientResolution = {
      fingerprint: "fresh-v1",
      useLegacyEnvClient: true,
      baseEnv: { NESTOR_AI_STREAMING: "0" },
      primary: {
        apiKey: null,
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "responses",
        model: "muse-ember-1.1-free",
        reasoningEffort: "high",
      },
      stages: {},
    };
    const provider = createDynamicResumeVisionProvider(() => resolution);
    expect(provider.getStatus()).toMatchObject({
      kind: "deterministic",
      model: null,
      baseUrl: null,
    });
    const freshResult = await provider.extractResumeVision(scanInput());
    expect(freshResult.analysisProviderKind).toBe("deterministic");
    expect(calls).toHaveLength(0);

    // 2. User saves Meta Model API route + keychain key in Settings > AI.
    resolution = {
      ...resolution,
      fingerprint: "meta-v2",
      useLegacyEnvClient: false,
      primary: {
        apiKey: "meta-key-v1",
        baseUrl: "https://api.meta.ai/v1",
        apiMode: "responses",
        model: "muse-ember-1.1",
        reasoningEffort: "high",
      },
    };
    expect(provider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      ready: true,
      model: "muse-ember-1.1",
      baseUrl: "https://api.meta.ai/v1",
    });
    const metaResult = await provider.extractResumeVision(scanInput());
    expect(metaResult.analysisProviderKind).toBe("openai_compatible_vision");
    expect(calls.at(-1)).toEqual({
      url: "https://api.meta.ai/v1/responses",
      authorization: "Bearer meta-key-v1",
      apiKeyHeader: null,
      model: "muse-ember-1.1",
    });

    // 3. Key rotation on the same URL/model immediately sends the new key.
    resolution = {
      ...resolution,
      fingerprint: "meta-v3-rotated",
      primary: {
        ...resolution.primary,
        apiKey: "meta-key-v2",
      },
    };
    await provider.extractResumeVision(scanInput());
    expect(calls.at(-1)).toEqual({
      url: "https://api.meta.ai/v1/responses",
      authorization: "Bearer meta-key-v2",
      apiKeyHeader: null,
      model: "muse-ember-1.1",
    });

    // 4. Writing stage override routes resume vision to the writing provider (Anthropic Messages).
    resolution = {
      ...resolution,
      fingerprint: "writing-anthropic-v4",
      stages: {
        writing: {
          apiKey: "sk-ant-writing-key",
          baseUrl: "https://api.anthropic.com/v1",
          apiMode: "messages",
          model: "claude-opus-5-5",
          reasoningEffort: "high",
        },
      },
    };
    expect(provider.getStatus()).toMatchObject({
      kind: "openai_compatible_vision",
      model: "claude-opus-5-5",
      baseUrl: "https://api.anthropic.com/v1",
    });
    const anthropicResult = await provider.extractResumeVision(scanInput());
    expect(anthropicResult.analysisProviderKind).toBe("openai_compatible_vision");
    expect(calls.at(-1)).toEqual({
      url: "https://api.anthropic.com/v1/messages",
      authorization: "Bearer sk-ant-writing-key",
      apiKeyHeader: null,
      model: "claude-opus-5-5",
    });

    // 5. Cross-provider writing override without a key must not leak primary key.
    const callsBeforeMissingKey = calls.length;
    resolution = {
      ...resolution,
      fingerprint: "writing-missing-key-v5",
      stages: {
        writing: {
          apiKey: null,
          baseUrl: "https://api.openai.com/v1",
          apiMode: "responses",
          model: "gpt-6.2-sol",
          reasoningEffort: "high",
        },
      },
    };
    expect(provider.getStatus().kind).toBe("deterministic");
    await provider.extractResumeVision(scanInput());
    expect(calls).toHaveLength(callsBeforeMissingKey);

    // 6. Clearing primary key returns cleanly to deterministic with 0 calls.
    resolution = {
      ...resolution,
      fingerprint: "cleared-v6",
      primary: { ...resolution.primary, apiKey: null },
      stages: {},
    };
    expect(provider.getStatus().kind).toBe("deterministic");
    await provider.extractResumeVision(scanInput());
    expect(calls).toHaveLength(callsBeforeMissingKey);
  });

  test("dynamic resume vision preserves explicit visual env overrides without leaking keys across origins", async () => {
    const calls: Array<{ url: string; authorization: string | null; model: string | null }> = [];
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
      ) as { model?: string };
      calls.push({
        url,
        authorization: headers.get("Authorization"),
        model: body.model ?? null,
      });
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
                          text: JSON.stringify({ candidates: [], notes: [] }),
                        },
                      ],
                    },
                  ],
                }
              : {
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({ candidates: [], notes: [] }),
                      },
                    },
                  ],
                },
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });

    const scanInput = () => ({
      existingProfile: createProfile(),
      existingSearchPreferences: createPreferences(),
      documentBundle: createResumeImportFixtureBundle({
        id: "override_vision_bundle",
        pageTexts: [""],
        blocks: [],
      }),
      visionArtifact: createVisionArtifactFixture(),
    });

    // A. Explicit dedicated visual key + URL is preserved even when Settings > AI picks another provider.
    let resolution: StageRoutedClientResolution = {
      fingerprint: "override-dedicated-v1",
      useLegacyEnvClient: false,
      baseEnv: {
        NESTOR_AI_STREAMING: "0",
        NESTOR_RESUME_VISION_API_KEY: "dedicated-vision-key",
        NESTOR_RESUME_VISION_BASE_URL: "https://vision.example.test/v1",
        NESTOR_RESUME_VISION_MODEL: "gpt-5.6-luna",
        NESTOR_RESUME_VISION_API_MODE: "responses",
      },
      primary: {
        apiKey: "settings-deepseek-key",
        baseUrl: "https://api.deepseek.com/v1",
        apiMode: "chat_completions",
        model: "deepseek-chat",
        reasoningEffort: "high",
      },
      stages: {},
    };
    const provider = createDynamicResumeVisionProvider(() => resolution);
    await provider.extractResumeVision(scanInput());
    expect(calls.at(-1)).toEqual({
      url: "https://vision.example.test/v1/responses",
      authorization: "Bearer dedicated-vision-key",
      model: "gpt-5.6-luna",
    });

    // B. Explicit visual BASE_URL on a different origin WITHOUT a visual key must NEVER receive Settings > AI's key.
    const callsBeforeBlocked = calls.length;
    resolution = {
      fingerprint: "override-cross-origin-no-key-v2",
      useLegacyEnvClient: false,
      baseEnv: {
        NESTOR_AI_STREAMING: "0",
        NESTOR_AI_VISION_BASE_URL: "https://other-vision.example.test/v1",
        NESTOR_AI_VISION_MODEL: "gpt-5.6-luna",
        NESTOR_AI_VISION_API_MODE: "responses",
      },
      primary: {
        apiKey: "sk-openai-secret-never-leak",
        baseUrl: "https://api.openai.com/v1",
        apiMode: "responses",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
      },
      stages: {},
    };
    expect(provider.getStatus().kind).toBe("deterministic");
    await provider.extractResumeVision(scanInput());
    expect(calls).toHaveLength(callsBeforeBlocked);

    // Providers can share a host and still have separate credentials.
    resolution = {
      ...resolution,
      baseEnv: {
        ...resolution.baseEnv,
        NESTOR_AI_VISION_BASE_URL: "https://api.openai.com/other-tenant/v1",
      },
    };
    expect(provider.getStatus().kind).toBe("deterministic");
    await provider.extractResumeVision(scanInput());
    expect(calls).toHaveLength(callsBeforeBlocked);

    // C. Explicit env vision API key WITHOUT vision BASE_URL stays bound to env base URL, never Settings > AI URL.
    resolution = {
      fingerprint: "override-env-key-bound-v3",
      useLegacyEnvClient: false,
      baseEnv: {
        NESTOR_AI_STREAMING: "0",
        NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
        NESTOR_AI_VISION_API_KEY: "oc-vision-only-key",
        NESTOR_AI_VISION_MODEL: "muse-spark-1.3-contributor",
        NESTOR_AI_VISION_API_MODE: "responses",
      },
      primary: {
        apiKey: "sk-openai-secret",
        baseUrl: "https://api.openai.com/v1",
        apiMode: "responses",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
      },
      stages: {},
    };
    await provider.extractResumeVision(scanInput());
    expect(calls.at(-1)).toEqual({
      url: "https://opencode.ai/zen/go/v1/responses",
      authorization: "Bearer oc-vision-only-key",
      model: "muse-spark-1.3-contributor",
    });

    // D. ADR 0010 mixed text+vision on the same origin keeps distinct visual model while rotating keychain key.
    resolution = {
      fingerprint: "override-same-origin-mixed-v4",
      useLegacyEnvClient: false,
      baseEnv: {
        NESTOR_AI_STREAMING: "0",
        NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
        NESTOR_AI_MODEL: "deepseek-v4.1-flash",
        NESTOR_AI_API_MODE: "chat_completions",
        NESTOR_AI_VISION_MODEL: "muse-spark-1.3-contributor",
        NESTOR_AI_VISION_API_MODE: "responses",
      },
      primary: {
        apiKey: "oc-rotated-keychain-key",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "chat_completions",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "high",
      },
      stages: {},
    };
    await provider.extractResumeVision(scanInput());
    expect(calls.at(-1)).toEqual({
      url: "https://opencode.ai/zen/go/v1/responses",
      authorization: "Bearer oc-rotated-keychain-key",
      model: "muse-spark-1.3-contributor",
    });

    // E. Boilerplate .env.local NESTOR_AI_VISION_MODEL matching NESTOR_AI_MODEL follows Settings > AI model switch.
    resolution = {
      fingerprint: "boilerplate-switch-v5",
      useLegacyEnvClient: false,
      baseEnv: {
        NESTOR_AI_STREAMING: "0",
        NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
        NESTOR_AI_MODEL: "muse-ember-1.1-free",
        NESTOR_AI_API_MODE: "responses",
        NESTOR_AI_REASONING_EFFORT: "high",
        NESTOR_AI_VISION_MODEL: "muse-ember-1.1-free",
        NESTOR_AI_VISION_API_MODE: "responses",
        NESTOR_AI_VISION_REASONING_EFFORT: "high",
      },
      primary: {
        apiKey: "oc-keychain-key",
        baseUrl: "https://opencode.ai/zen/go/v1",
        apiMode: "chat_completions",
        model: "deepseek-v4.1-flash",
        reasoningEffort: "high",
      },
      stages: {},
    };
    await provider.extractResumeVision(scanInput());
    expect(calls.at(-1)).toEqual({
      url: "https://opencode.ai/zen/go/v1/chat/completions",
      authorization: "Bearer oc-keychain-key",
      model: "deepseek-v4.1-flash",
    });
  });

  test("vision extraction target contract exposes backupPhone, secondaryEmail, structured location parts, timeZone and search_preferences pay/currency", async () => {
    const provider = createOpenAiCompatibleResumeVisionProvider({
      apiKey: "test-key",
      baseUrl: "https://vision.example.test/v1",
      model: "gpt-vision-test",
      apiMode: "chat_completions",
    });
    let capturedBody = "";
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      capturedBody = typeof init?.body === "string" ? init.body : "";
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ candidates: [], notes: [] }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });

    await provider.extractResumeVision({
      existingProfile: createProfile(),
      existingSearchPreferences: createPreferences(),
      documentBundle: createResumeImportFixtureBundle({
        id: "vision_contact_fields",
        pageTexts: [""],
        blocks: [],
      }),
      visionArtifact: createVisionArtifactFixture(),
    });

    expect(capturedBody).toContain("backupPhone");
    expect(capturedBody).toContain("secondaryEmail");
    expect(capturedBody).toContain("currentCity");
    expect(capturedBody).toContain("currentRegion");
    expect(capturedBody).toContain("currentCountry");
    expect(capturedBody).toContain("timeZone");
    expect(capturedBody).toContain("search_preferences");
    expect(capturedBody).toContain("salaryCurrency");
    expect(capturedBody).toContain("compensation");
  });
});
