import { afterEach, expect, test, vi } from "vitest";
import { createOpenAiCompatibleJobFinderAiClient } from "./openai-compatible";
import { createPreferences, createProfile } from "./test-fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each([120_000, 720_000])(
  "extractResumeImportStage completes a working stream after %i ms",
  async (duration) => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    const request = vi.fn<typeof fetch>((_url, init) => {
      signal = init?.signal;
      expect(typeof init?.body).toBe("string");
      if (typeof init?.body !== "string")
        throw new Error("Expected JSON request");
      expect(JSON.parse(init.body)).toMatchObject({ stream: true });
      const encoder = new TextEncoder();
      let interval: ReturnType<typeof setInterval>;
      let elapsed = 0;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const send = (event: unknown) =>
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
                );
              interval = setInterval(() => {
                elapsed += 10_000;
                send({
                  choices: [{ delta: { reasoning_content: "Working" } }],
                });
                if (elapsed === duration) {
                  clearInterval(interval);
                  send({
                    choices: [
                      {
                        delta: { content: '{"candidates":[],"notes":[]}' },
                        finish_reason: "stop",
                      },
                    ],
                  });
                  controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                  controller.close();
                }
              }, 10_000);
            },
            cancel() {
              clearInterval(interval);
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      );
    });
    vi.stubGlobal("fetch", request);
    const client = createOpenAiCompatibleJobFinderAiClient({
      apiKey: "synthetic-key",
      baseUrl: "https://model.example.test/v1",
      model: "deepseek-v4.1-flash",
      label: "Synthetic live-shape replay",
    });
    let completed = false;
    const result = client
      .extractResumeImportStage({
        stage: "experience",
        existingProfile: createProfile(),
        existingSearchPreferences: createPreferences(),
        documentBundle: {
          id: "synthetic-bundle",
          runId: "synthetic-run",
          sourceResumeId: "synthetic-resume",
          sourceFileKind: "plain_text",
          primaryParserKind: "plain_text",
          parserKinds: ["plain_text"],
          createdAt: "2026-11-06T00:00:00.000Z",
          warnings: [],
          languageHints: [],
          pages: [],
          fullText: "Synthetic resume",
          blocks: [
            {
              id: "block-1",
              pageNumber: 1,
              readingOrder: 0,
              text: "Synthetic resume",
              kind: "paragraph",
              sectionHint: "experience",
              bbox: null,
              sourceParserKinds: ["plain_text"],
              sourceConfidence: 1,
            },
          ],
        },
      })
      .then((value) => {
        completed = true;
        return value;
      });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(completed).toBe(false);
    expect(signal?.aborted).toBe(false);
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(duration - 61_000);
    expect((await result).analysisProviderKind).toBe("openai_compatible");
    expect(request).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("Stop reaches an active resume extraction and starts no retry", async () => {
  const controller = new AbortController();
  let requestSignal: AbortSignal | null | undefined;
  const request = vi.fn<typeof fetch>((_url, init) => {
    requestSignal = init?.signal;
    return new Promise((_resolve, reject) => {
      requestSignal?.addEventListener(
        "abort",
        () => reject(new DOMException("Stopped", "AbortError")),
        { once: true },
      );
    });
  });
  vi.stubGlobal("fetch", request);
  const client = createOpenAiCompatibleJobFinderAiClient({
    apiKey: "synthetic-key",
    baseUrl: "https://model.example.test/v1",
    model: "deepseek-v4.1-flash",
    label: "Synthetic Stop replay",
  });
  const pending = client.extractResumeImportStage({
    signal: controller.signal,
    stage: "experience",
    existingProfile: createProfile(),
    existingSearchPreferences: createPreferences(),
    documentBundle: {
      id: "synthetic-bundle",
      runId: "synthetic-run",
      sourceResumeId: "synthetic-resume",
      sourceFileKind: "plain_text",
      primaryParserKind: "plain_text",
      parserKinds: ["plain_text"],
      createdAt: "2026-11-06T00:00:00.000Z",
      warnings: [],
      languageHints: [],
      pages: [],
      fullText: "Synthetic resume",
      blocks: [],
    },
  });
  const stopped = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await stopped;
  expect(requestSignal?.aborted).toBe(true);
  expect(request).toHaveBeenCalledOnce();
});

test("extractJobsFromPage streaming reasoning_delta events past idleTimeoutMs is never aborted", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | null | undefined;
  const reasoningEvents: string[] = [];
  const request = vi.fn<typeof fetch>((_url, init) => {
    signal = init?.signal;
    const encoder = new TextEncoder();
    let interval: ReturnType<typeof setInterval>;
    let tick = 0;
    return Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            interval = setInterval(() => {
              tick += 1;
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: `Reasoning ${tick}` } }] })}\n\n`,
                ),
              );
              if (tick === 5) {
                clearInterval(interval);
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      choices: [
                        {
                          delta: {
                            content: JSON.stringify({
                              jobs: [
                                {
                                  title: "Frontend Engineer",
                                  company: "Acme",
                                  location: "Remote",
                                  url: "https://jobs.example.test/1",
                                },
                              ],
                            }),
                          },
                          finish_reason: "stop",
                        },
                      ],
                    })}\n\ndata: [DONE]\n\n`,
                  ),
                );
                controller.close();
              }
            }, 600);
          },
          cancel() {
            clearInterval(interval);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
  });
  vi.stubGlobal("fetch", request);
  const client = createOpenAiCompatibleJobFinderAiClient({
    apiKey: "synthetic-key",
    baseUrl: "https://model.example.test/v1",
    model: "deepseek-v4.1-flash",
    idleTimeoutMs: 1_000,
    label: "Synthetic extraction liveness",
  });
  const pending = client.extractJobsFromPage({
    pageText: "Frontend Engineer at Acme — Remote",
    pageUrl: "https://jobs.example.test/search",
    pageType: "search_results",
    maxJobs: 5,
    onStreamEvent: (event) => {
      if (event.type === "reasoning_delta") reasoningEvents.push(event.text);
    },
  });
  // Stream lasts 3_000ms (3x idleTimeoutMs of 1_000ms) with reasoning deltas every 600ms.
  await vi.advanceTimersByTimeAsync(3_500);
  const jobs = await pending;
  expect(jobs).toHaveLength(1);
  expect(jobs[0]?.title).toBe("Frontend Engineer");
  expect(reasoningEvents).toHaveLength(5);
  expect(signal?.aborted).toBe(false);
  expect(request).toHaveBeenCalledOnce();
});

test("extractResumeImportStage has no hard-coded 30s idle ceiling when a high-effort stream pauses 45s", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | null | undefined;
  const request = vi.fn<typeof fetch>((_url, init) => {
    signal = init?.signal;
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setTimeout>;
    return Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            timer = setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    choices: [
                      {
                        delta: { content: '{"candidates":[],"notes":[]}' },
                        finish_reason: "stop",
                      },
                    ],
                  })}\n\ndata: [DONE]\n\n`,
                ),
              );
              controller.close();
            }, 45_000);
          },
          cancel() {
            clearTimeout(timer);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
  });
  vi.stubGlobal("fetch", request);
  const client = createOpenAiCompatibleJobFinderAiClient({
    apiKey: "synthetic-key",
    baseUrl: "https://model.example.test/v1",
    model: "deepseek-v4.1-flash",
    label: "Synthetic high-effort resume import",
  });
  const pending = client.extractResumeImportStage({
    stage: "experience",
    existingProfile: createProfile(),
    existingSearchPreferences: createPreferences(),
    documentBundle: {
      id: "synthetic-bundle",
      runId: "synthetic-run",
      sourceResumeId: "synthetic-resume",
      sourceFileKind: "plain_text",
      primaryParserKind: "plain_text",
      parserKinds: ["plain_text"],
      createdAt: "2026-11-06T00:00:00.000Z",
      warnings: [],
      languageHints: [],
      pages: [],
      fullText: "Synthetic resume",
      blocks: [],
    },
  });
  await vi.advanceTimersByTimeAsync(45_000);
  const result = await pending;
  expect(result.analysisProviderKind).toBe("openai_compatible");
  expect(signal?.aborted).toBe(false);
  expect(request).toHaveBeenCalledOnce();
});
