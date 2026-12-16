import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  ModelRequestHttpError,
  ModelRequestYieldedError,
  computeRetryDelayMs,
  isRejectedModelRequest,
  parseRetryAfterMs,
  performModelRequest,
  resetModelCredentialRejections,
} from "./model-request-transport";
import {
  withModelProviderProgress,
  withModelRequestYield,
} from "./model-request-events";
import { getAiProviderAccessFailure } from "./ai-provider-access-failure";

beforeEach(() => {
  resetModelCredentialRejections();
});

function sseResponse(
  events: readonly string[],
  options: {
    status?: number;
    chunkDelayMs?: number;
    hang?: boolean;
    onCancel?: () => void;
  } = {},
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) {
        if (options.chunkDelayMs) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.chunkDelayMs),
          );
        }
        controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      }
      if (!options.hang) {
        controller.close();
      }
    },
    cancel() {
      options.onCancel?.();
    },
  });
  return new Response(stream, {
    status: options.status ?? 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

const baseInput = {
  url: "https://gateway.example/v1/chat/completions",
  headers: { Authorization: "Bearer test" },
  body: { model: "test-model", messages: [] },
  apiMode: "chat_completions" as const,
  totalTimeoutMs: 5_000,
  retryBaseDelayMs: 1,
  retryMaxDelayMs: 5,
};

describe("performModelRequest after the key is rejected", () => {
  test("stops asking with the same key, still asks with another", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        jsonResponse(
          { error: { message: "This API key has expired." } },
          { status: 401 },
        ),
      ),
    );
    await expect(
      performModelRequest({ ...baseInput, fetchImpl }),
    ).rejects.toMatchObject({ status: 401 });
    // The listing reads, fit batches and full reads queued behind it fail
    // at once instead of each asking the gateway again.
    for (let index = 0; index < 5; index += 1) {
      await expect(
        performModelRequest({ ...baseInput, fetchImpl }),
      ).rejects.toMatchObject({ status: 401 });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(
      performModelRequest({
        ...baseInput,
        headers: { Authorization: "Bearer replaced" },
        fetchImpl,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test("an empty balance reported inside a Responses stream is the account's refusal (R14)", async () => {
    // OpenAI answers 200 and streams the refusal (shape seen live, Nov 28).
    const refusal = {
      type: "insufficient_quota",
      code: "credit_balance_exhausted",
      param: null,
      message:
        "You have no credits remaining. Add credits to continue using the API at https://platform.example.test/billing/.",
    };
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        sseResponse([
          JSON.stringify({ type: "response.created", response: {} }),
          JSON.stringify({ type: "error", error: refusal }),
          JSON.stringify({
            type: "response.failed",
            response: { status: "failed", error: refusal },
          }),
        ]),
      ),
    );
    const request = {
      ...baseInput,
      url: "https://gateway.example/v1/responses",
      apiMode: "responses" as const,
      fetchImpl,
    };
    const refused = await performModelRequest(request).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ModelRequestHttpError);
    expect(refused).toMatchObject({ status: 402 });
    expect(getAiProviderAccessFailure(refused)).toMatchObject({
      reason: "funding",
    });
    // Like a 402, the calls queued behind it do not ask again.
    await expect(performModelRequest(request)).rejects.toMatchObject({
      status: 402,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("does not pause on a server error", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        jsonResponse({ error: { message: "bad request" } }, { status: 400 }),
      ),
    );
    await expect(
      performModelRequest({ ...baseInput, fetchImpl }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      performModelRequest({ ...baseInput, fetchImpl }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("performModelRequest", () => {
  test("an infinite total budget never arms an overflowing one-millisecond timer", async () => {
    vi.useFakeTimers();
    try {
      let requestSignal: AbortSignal | undefined;
      const pending = performModelRequest({
        ...baseInput,
        totalTimeoutMs: Infinity,
        fetchImpl: (_url, init) => {
          requestSignal = init?.signal ?? undefined;
          return new Promise((resolve) =>
            setTimeout(
              () =>
                resolve(
                  jsonResponse({
                    choices: [
                      {
                        message: { content: "Complete" },
                        finish_reason: "stop",
                      },
                    ],
                  }),
                ),
              100,
            ),
          );
        },
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(requestSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(90);
      expect((await pending).choices?.[0]?.message?.content).toBe("Complete");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("returns complete chat output, reasoning, tool calls and final usage without waiting for EOF", async () => {
    const cancelled = vi.fn();
    const response = sseResponse(
      [
        JSON.stringify({
          choices: [{ delta: { reasoning_content: "Private continuation" } }],
        }),
        JSON.stringify({
          choices: [
            {
              delta: {
                content: '{"ok":true}',
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "render_resume_preview",
                      arguments: '{"part":',
                    },
                  },
                ],
              },
            },
          ],
        }),
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: "1}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
        JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 21,
            completion_tokens: 9,
            total_tokens: 30,
            completion_tokens_details: { reasoning_tokens: 4 },
          },
        }),
        "[DONE]",
      ],
      { hang: true, onCancel: cancelled },
    );
    const fetchImpl = vi.fn(() => response);
    const payload = await performModelRequest({
      ...baseInput,
      totalTimeoutMs: 100,
      idleTimeoutMs: 1_000,

      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(payload.choices?.[0]?.message).toMatchObject({
      content: '{"ok":true}',
      reasoning_content: "Private continuation",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "render_resume_preview", arguments: '{"part":1}' },
        },
      ],
    });
    expect(payload.choices?.[0]?.finish_reason).toBe("tool_calls");
    expect(payload.usage).toEqual({
      prompt_tokens: 21,
      completion_tokens: 9,
      total_tokens: 30,
      completion_tokens_details: { reasoning_tokens: 4 },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(response.body?.locked).toBe(false);
  });

  test("returns the completed Responses payload and usage without waiting for EOF", async () => {
    const cancelled = vi.fn();
    const response = sseResponse(
      [
        JSON.stringify({
          type: "response.output_text.delta",
          delta: "unfinished delta",
        }),
        JSON.stringify({
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "Complete final text" }],
              },
              {
                type: "function_call",
                call_id: "call_2",
                name: "finish_task",
                arguments: "{}",
              },
            ],
            usage: {
              input_tokens: 21,
              output_tokens: 9,
              total_tokens: 30,
              output_tokens_details: { reasoning_tokens: 4 },
            },
          },
        }),
      ],
      { hang: true, onCancel: cancelled },
    );
    const fetchImpl = vi.fn(() => response);
    const payload = await performModelRequest({
      ...baseInput,
      apiMode: "responses",
      totalTimeoutMs: 100,
      idleTimeoutMs: 1_000,

      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(payload.choices?.[0]?.message?.content).toBe("Complete final text");
    expect(payload.choices?.[0]?.message?.tool_calls).toEqual([
      {
        id: "call_2",
        type: "function",
        function: { name: "finish_task", arguments: "{}" },
      },
    ]);
    expect(payload.usage).toMatchObject({
      prompt_tokens: 21,
      completion_tokens: 9,
      completion_tokens_details: { reasoning_tokens: 4 },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(response.body?.locked).toBe(false);
  });

  test("waits past finish_reason for final usage and the terminal marker", async () => {
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
      cancel: cancelled,
    });
    const response = new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    });
    const send = (event: unknown) => {
      if (!streamController) throw new Error("Stream was not started");
      streamController.enqueue(
        encoder.encode(
          `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`,
        ),
      );
    };
    let settled = false;
    const result = performModelRequest({
      ...baseInput,
      totalTimeoutMs: 200,

      fetchImpl: (() => Promise.resolve(response)) as typeof fetch,
    }).then((payload) => {
      settled = true;
      return payload;
    });
    send({
      choices: [{ delta: { content: "Final content" }, finish_reason: "stop" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    send({
      choices: [],
      usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    send("[DONE]");
    const payload = await result;
    expect(payload.usage).toEqual({
      prompt_tokens: 7,
      completion_tokens: 2,
      total_tokens: 9,
    });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  test.each(["chat_completions", "responses"] as const)(
    "reconnects on malformed %s data before DONE and releases only the fresh tool call",
    async (apiMode) => {
      const events = (value: string) => {
        const fn = { name: "inspect", arguments: JSON.stringify({ value }) };
        return apiMode === "chat_completions"
          ? [
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      content: value,
                      tool_calls: [{ index: 0, id: "call_1", function: fn }],
                    },
                  },
                ],
              }),
            ]
          : [
              JSON.stringify({
                type: "response.output_text.delta",
                delta: value,
              }),
              JSON.stringify({
                type: "response.output_item.done",
                item: { type: "function_call", call_id: "call_1", ...fn },
              }),
            ];
      };
      const cancelled = vi.fn();
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          sseResponse([...events("partial"), '{"broken":', "[DONE]"], {
            hang: true,
            onCancel: cancelled,
          }),
        )
        .mockResolvedValueOnce(sseResponse([...events("fresh"), "[DONE]"]));
      const onEvent = vi.fn();
      const result = await performModelRequest({
        ...baseInput,
        apiMode,
        fetchImpl,
        onEvent,
      });
      expect(result.choices?.[0]?.message?.content).toBe("fresh");
      expect(result.choices?.[0]?.message?.tool_calls).toEqual([
        {
          id: "call_1",
          type: "function",
          function: { name: "inspect", arguments: '{"value":"fresh"}' },
        },
      ]);
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "retry_scheduled",
          reason: "incomplete_stream",
        }),
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(cancelled).toHaveBeenCalledTimes(1);
    },
  );

  test("reassembles multiline data across byte splits, comments and heartbeats", async () => {
    const bytes = new TextEncoder().encode(
      ': heartbeat\r\n\r\nevent: ping\r\ndata: {"type":"ping"}\r\n\r\n' +
        'data: \r\n\r\nid: 2\r\ndata: {"choices":[\r\n: comment\r\n' +
        'data: {"delta":{"content":"résumé"}}]}\r\n\r\ndata: [DONE]\r\n\r\n',
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      }),
    );
    const result = await performModelRequest({ ...baseInput, fetchImpl });
    expect(result.choices?.[0]?.message?.content).toBe("résumé");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("retries a malformed terminal Responses event without returning partial content", async () => {
    const cancelled = vi.fn();
    const invalid = sseResponse(
      [
        JSON.stringify({
          type: "response.output_text.delta",
          delta: '{"partial":true',
        }),
        JSON.stringify({ type: "response.completed", response: "malformed" }),
      ],
      { hang: true, onCancel: cancelled },
    );
    const fetchImpl = vi
      .fn()
      .mockReturnValueOnce(invalid)
      .mockReturnValueOnce(
        sseResponse([
          JSON.stringify({
            type: "response.completed",
            response: { output_text: "Fresh completed output" },
          }),
        ]),
      );
    const payload = await performModelRequest({
      ...baseInput,
      apiMode: "responses",
      totalTimeoutMs: 2_000,

      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(payload.choices?.[0]?.message?.content).toBe(
      "Fresh completed output",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(invalid.body?.locked).toBe(false);
  });

  test("cancels an explicitly incomplete open stream and rejects its output", async () => {
    const cancelled = vi.fn();
    const response = sseResponse(
      [
        JSON.stringify({
          type: "response.incomplete",
          response: {
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" },
          },
        }),
      ],
      { hang: true, onCancel: cancelled },
    );
    const fetchImpl = vi.fn(() => response);
    await expect(
      performModelRequest({
        ...baseInput,
        apiMode: "responses",

        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow("incomplete response: max_output_tokens");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(response.body?.locked).toBe(false);
  });

  test("sends stream: true and reassembles streamed chat content and tool calls", async () => {
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as Record<
          string,
          unknown
        >;
        expect(body.stream).toBe(true);
        return sseResponse([
          JSON.stringify({ choices: [{ delta: { role: "assistant" } }] }),
          JSON.stringify({ choices: [{ delta: { content: '{"ok":' } }] }),
          JSON.stringify({ choices: [{ delta: { content: "true}" } }] }),
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      type: "function",
                      function: { name: "inspect", arguments: '{"a":' },
                    },
                  ],
                },
              },
            ],
          }),
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: "1}" } }],
                },
                finish_reason: "tool_calls",
              },
            ],
          }),
          "[DONE]",
        ]);
      },
    );

    const payload = await performModelRequest({
      ...baseInput,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(payload.choices?.[0]?.message?.content).toBe('{"ok":true}');
    expect(payload.choices?.[0]?.message?.tool_calls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "inspect", arguments: '{"a":1}' },
      },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("uses the completed Responses event and ignores reasoning summaries", async () => {
    const fetchImpl = vi.fn(() =>
      sseResponse([
        JSON.stringify({ type: "response.created" }),
        JSON.stringify({
          type: "response.reasoning_summary_text.delta",
          delta: "thinking…",
        }),
        JSON.stringify({ type: "response.output_text.delta", delta: "{" }),
        JSON.stringify({
          type: "response.completed",
          response: {
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: '{"score":92}' }],
              },
              {
                type: "function_call",
                call_id: "call_9",
                name: "prepare",
                arguments: "{}",
              },
            ],
          },
        }),
        JSON.stringify({ type: "ping" }),
      ]),
    );

    const payload = await performModelRequest({
      ...baseInput,
      apiMode: "responses",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(payload.choices?.[0]?.message?.content).toBe('{"score":92}');
    expect(payload.choices?.[0]?.message?.tool_calls?.[0]?.id).toBe("call_9");
  });

  test("accepts a plain JSON body from a gateway that ignores streaming", async () => {
    const fetchImpl = vi.fn(() =>
      jsonResponse({ choices: [{ message: { content: "plain" } }] }),
    );

    const payload = await performModelRequest({
      ...baseInput,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(payload.choices?.[0]?.message?.content).toBe("plain");
  });

  test.each([408, 409, 425])(
    "retries HTTP%i with the existing backoff",
    async (status) => {
      vi.useFakeTimers();
      try {
        const fetchImpl = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(
            jsonResponse(
              { error: { message: "Retry this request" } },
              { status, headers: { "Retry-After": "1" } },
            ),
          )
          .mockResolvedValueOnce(
            jsonResponse({ choices: [{ message: { content: "done" } }] }),
          );
        const onEvent = vi.fn();
        const onRejected = vi.fn<(error: ModelRequestHttpError) => void>();
        const pending = withModelProviderProgress(
          () => {},
          () => performModelRequest({ ...baseInput, fetchImpl, onEvent }),
          onRejected,
        );

        await vi.advanceTimersByTimeAsync(999);
        expect(fetchImpl).toHaveBeenCalledOnce();
        expect(onEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "retry_scheduled",
            reason: "http_status",
            delayMs: 1000,
          }),
        );
        await vi.advanceTimersByTimeAsync(1);
        expect((await pending).choices?.[0]?.message?.content).toBe("done");
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(onRejected).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each([
    () =>
      jsonResponse(
        {
          error: {
            code: "invalid_request_error",
            message: "One of the fields was rejected",
          },
        },
        { status: 424 },
      ),
    () =>
      jsonResponse({ detail: "Request body is malformed" }, { status: 424 }),
    () => new Response("Invalid JSON payload", { status: 424 }),
  ])(
    "attributes an otherwise ambiguous 4xx using its response body",
    async (response) => {
      const onRejected = vi.fn<(error: ModelRequestHttpError) => void>();
      await expect(
        withModelProviderProgress(
          () => {},
          () =>
            performModelRequest({
              ...baseInput,
              fetchImpl: vi.fn().mockResolvedValueOnce(response()),
            }),
          onRejected,
        ),
      ).rejects.toMatchObject({ status: 424 });
      expect(onRejected).toHaveBeenCalledOnce();
      expect(isRejectedModelRequest(onRejected.mock.calls[0]![0])).toBe(true);
    },
  );

  test("retries a 503 and a network error, then succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: "overloaded" } }, { status: 503 }),
      )
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(
        jsonResponse({ choices: [{ message: { content: "done" } }] }),
      );
    const events: string[] = [];

    const payload = await performModelRequest({
      ...baseInput,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onEvent: (event) => events.push(event.type),
    });

    expect(payload.choices?.[0]?.message?.content).toBe("done");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(events.filter((event) => event === "retry_scheduled")).toHaveLength(
      2,
    );
  });

  test("provider Retry-After runs between the socket and progress clocks", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse(
            { error: { message: "rate limit" } },
            { status: 429, headers: { "retry-after": "240" } },
          ),
        )
        .mockResolvedValueOnce(
          sseResponse([
            '{"choices":[{"delta":{"content":"Ready"},"finish_reason":"stop"}]}',
            "[DONE]",
          ]),
        );
      const onStreamEvent = vi.fn();
      const pending = performModelRequest({
        ...baseInput,
        idleTimeoutMs: 120_000,
        modelProgressIdleTimeoutMs: 180_000,
        fetchImpl,
        onStreamEvent,
        connection: { onTransportManaged: vi.fn(), recoverOnIdle: true },
      });
      await vi.advanceTimersByTimeAsync(239_999);
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(onStreamEvent).toHaveBeenCalledWith({
        type: "provider_wait",
        delayMs: 240_000,
      });
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({
        choices: [{ message: { content: "Ready" } }],
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("retries a stream that goes silent and reports the silence when it keeps failing", async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(() =>
        sseResponse(
          [JSON.stringify({ choices: [{ delta: { content: "par" } }] })],
          { hang: true },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ choices: [{ message: { content: "recovered" } }] }),
      );

    const payload = await performModelRequest({
      ...baseInput,
      idleTimeoutMs: 40,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(payload.choices?.[0]?.message?.content).toBe("recovered");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test.each(["chat_completions", "responses"] as const)(
    "retries %s streams sending only keepalives and whitespace",
    async (apiMode) => {
      let timer: ReturnType<typeof setInterval>;
      const cancelled = vi.fn();
      const stalled = new Response(
        new ReadableStream({
          start(controller) {
            timer = setInterval(() => {
              const payload =
                apiMode === "responses"
                  ? {
                      type: "response.function_call_arguments.delta",
                      delta: "   \n",
                    }
                  : {
                      choices: [
                        {
                          delta: {
                            content: "   \n",
                            tool_calls: [
                              { index: 0, function: { arguments: "   \n" } },
                            ],
                          },
                        },
                      ],
                    };
              controller.enqueue(
                new TextEncoder().encode(
                  `: keepalive\n\ndata: ${JSON.stringify(payload)}\n\n`,
                ),
              );
            }, 10);
          },
          cancel() {
            clearInterval(timer);
            cancelled();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(stalled)
        .mockResolvedValueOnce(
          jsonResponse(
            apiMode === "responses"
              ? { output_text: "recovered" }
              : { choices: [{ message: { content: "recovered" } }] },
          ),
        );
      const result = await performModelRequest({
        ...baseInput,
        apiMode,
        idleTimeoutMs: 1000,
        modelProgressIdleTimeoutMs: 60,
        fetchImpl,
      });
      expect(result.choices?.[0]?.message?.content).toBe("recovered");
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(cancelled).toHaveBeenCalledOnce();
    },
  );

  test("by default, keepalives still count as liveness", async () => {
    let ticks = 0;
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            const timer = setInterval(() => {
              ticks += 1;
              if (ticks < 12) {
                controller.enqueue(new TextEncoder().encode(": keepalive\n\n"));
                return;
              }
              clearInterval(timer);
              const done = {
                choices: [
                  { delta: { content: "done" }, finish_reason: "stop" },
                ],
              };
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify(done)}\n\ndata: [DONE]\n\n`,
                ),
              );
              controller.close();
            }, 10);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
    const result = await performModelRequest({
      ...baseInput,
      apiMode: "chat_completions",
      idleTimeoutMs: 60,
      totalTimeoutMs: 2000,
      fetchImpl,
    });
    expect(result.choices?.[0]?.message?.content).toBe("done");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test.each([
    { streaming: true, status: 200, contentType: "application/json" },
    { streaming: false, status: 200, contentType: "text/event-stream" },
    { streaming: true, status: 400, contentType: "text/event-stream" },
  ])(
    "does not arm progress idle for buffered or rejected responses (%o)",
    async ({ streaming, status, contentType }) => {
      vi.useFakeTimers();
      try {
        let stream!: ReadableStreamDefaultController<Uint8Array>;
        const fetchImpl = vi.fn().mockResolvedValue(
          new Response(
            new ReadableStream<Uint8Array>({
              start: (value) => {
                stream = value;
              },
            }),
            { status, headers: { "content-type": contentType } },
          ),
        );
        const pending = performModelRequest({
          ...baseInput,
          streaming,
          idleTimeoutMs: 1000,
          modelProgressIdleTimeoutMs: 100,
          fetchImpl,
        });
        const assertion =
          status === 200
            ? expect(pending).resolves.toMatchObject({
                choices: [{ message: { content: "buffered" } }],
              })
            : expect(pending).rejects.toMatchObject({
                status: 400,
                message: "Invalid request",
              });
        await vi.advanceTimersByTimeAsync(500);
        const body =
          status === 200
            ? { choices: [{ message: { content: "buffered" } }] }
            : { error: { message: "Invalid request" } };
        stream.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        stream.close();
        await assertion;
        expect(fetchImpl).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test("reasoning summaries keep a healthy Responses request alive", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      sseResponse(
        [
          ...Array.from({ length: 5 }, () =>
            JSON.stringify({
              type: "response.reasoning_summary_text.delta",
              delta: "Still reasoning",
            }),
          ),
          JSON.stringify({
            type: "response.completed",
            response: { output_text: "done" },
          }),
        ],
        { chunkDelayMs: 25 },
      ),
    );
    const result = await performModelRequest({
      ...baseInput,
      apiMode: "responses",
      idleTimeoutMs: 100,
      fetchImpl,
    });
    expect(result.choices?.[0]?.message?.content).toBe("done");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  test("retries a stream the service closed before completing", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        sseResponse([JSON.stringify({ type: "response.created" })]),
      )
      .mockResolvedValueOnce(
        sseResponse([
          JSON.stringify({
            type: "response.completed",
            response: { output_text: '{"ok":1}' },
          }),
        ]),
      );

    const payload = await performModelRequest({
      ...baseInput,
      apiMode: "responses",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(payload.choices?.[0]?.message?.content).toBe('{"ok":1}');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test("retries a chat stream that stopped in the middle of a tool call", async () => {
    const cutOff = sseResponse([
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_cut",
                  type: "function",
                  function: {
                    name: "compose_resume_proposal",
                    arguments: '{"summary":"A long proposal that was cu',
                  },
                },
              ],
            },
          },
        ],
      }),
    ]);
    const complete = sseResponse([
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_full",
                  type: "function",
                  function: {
                    name: "compose_resume_proposal",
                    arguments: '{"summary":"Done"}',
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
      "[DONE]",
    ]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(cutOff)
      .mockResolvedValueOnce(complete);

    const payload = await performModelRequest({
      ...baseInput,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(payload.choices?.[0]?.message?.tool_calls?.[0]?.function).toEqual({
      name: "compose_resume_proposal",
      arguments: '{"summary":"Done"}',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test.each(["chat_completions", "responses"] as const)(
    "retries %s text that arrives without a completion marker",
    async (apiMode) => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          sseResponse([
            JSON.stringify(
              apiMode === "responses"
                ? {
                    type: "response.output_text.delta",
                    delta: '{"partial":true}',
                  }
                : { choices: [{ delta: { content: '{"partial":true}' } }] },
            ),
          ]),
        )
        .mockResolvedValueOnce(
          jsonResponse(
            apiMode === "responses"
              ? { output_text: '{"complete":true}' }
              : { choices: [{ message: { content: '{"complete":true}' } }] },
          ),
        );

      const payload = await performModelRequest({
        ...baseInput,
        apiMode,
        fetchImpl,
      });
      expect(payload.choices?.[0]?.message?.content).toBe('{"complete":true}');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    },
  );

  test("does not release Responses tool calls before the response finishes", async () => {
    const fetchImpl = vi.fn().mockImplementationOnce(() =>
      Promise.resolve(
        sseResponse([
          JSON.stringify({
            type: "response.output_item.done",
            item: {
              type: "function_call",
              call_id: "cut_off",
              name: "inspect",
              arguments: "{}",
            },
          }),
        ]),
      ),
    );
    fetchImpl.mockImplementation(() =>
      jsonResponse({ output_text: "Recovered", output: [] }),
    );
    const result = await performModelRequest({
      ...baseInput,
      apiMode: "responses",
      fetchImpl,
    });
    expect(result.choices?.[0]?.message?.tool_calls).toBeUndefined();
    expect(result.choices?.[0]?.message?.content).toBe("Recovered");
  });

  test("discards incomplete tool calls and reconnects", async () => {
    const fetchImpl = vi.fn().mockImplementationOnce(() =>
      sseResponse([
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_cut",
                    type: "function",
                    function: { name: "inspect", arguments: '{"a":' },
                  },
                ],
              },
            },
          ],
        }),
      ]),
    );

    fetchImpl.mockImplementation(() =>
      jsonResponse({ choices: [{ message: { content: "Recovered" } }] }),
    );
    const result = await performModelRequest({ ...baseInput, fetchImpl });
    expect(result.choices?.[0]?.message?.tool_calls).toBeUndefined();
    expect(result.choices?.[0]?.message?.content).toBe("Recovered");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test("does not retry a validation error", async () => {
    const fetchImpl = vi.fn(() =>
      jsonResponse({ error: { message: "bad request" } }, { status: 400 }),
    );

    await expect(
      performModelRequest({
        ...baseInput,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(ModelRequestHttpError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test.each([true, false])(
    "rejects explicitly incomplete output (streaming %s) without retrying the same token budget",
    async (streaming) => {
      for (const apiMode of ["responses", "chat_completions"] as const) {
        const response =
          apiMode === "responses"
            ? {
                status: "incomplete",
                incomplete_details: { reason: "max_output_tokens" },
                output_text: '{"partial":true}',
              }
            : {
                choices: [
                  {
                    message: { content: '{"partial":true}' },
                    finish_reason: "length",
                  },
                ],
              };
        const fetchImpl = vi.fn(() =>
          Promise.resolve(
            streaming
              ? sseResponse([
                  JSON.stringify(
                    apiMode === "responses"
                      ? { type: "response.incomplete", response }
                      : response,
                  ),
                  "[DONE]",
                ])
              : jsonResponse(response),
          ),
        );
        await expect(
          performModelRequest({ ...baseInput, apiMode, streaming, fetchImpl }),
        ).rejects.toThrow(/incomplete response/);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
      }
    },
  );

  test("ignores deprecated totalTimeoutMs so working streams have no total time budget (ADR 0079)", async () => {
    vi.useFakeTimers();
    try {
      const encoder = new TextEncoder();
      let streamController: ReadableStreamDefaultController<Uint8Array> | null =
        null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
      });
      const fetchImpl = vi.fn(() =>
        Promise.resolve(
          new Response(stream, {
            headers: { "content-type": "text/event-stream" },
          }),
        ),
      );

      const pending = performModelRequest({
        ...baseInput,
        totalTimeoutMs: 60,
        idleTimeoutMs: 1_000,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      await vi.advanceTimersByTimeAsync(200);
      streamController!.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "still alive" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        ),
      );
      streamController!.close();
      const payload = await pending;
      expect(payload.choices?.[0]?.message?.content).toBe("still alive");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    ["chat_completions", "reasoning_content"],
    ["chat_completions", "reasoning"],
    ["responses", "response.reasoning_summary_text.delta"],
  ] as const)(
    "live %s stream emitting %s reasoning_delta events past idleTimeoutMs is never aborted",
    async (apiMode, field) => {
      vi.useFakeTimers();
      try {
        const encoder = new TextEncoder();
        const idleTimeoutMs = 1_000;
        let interval: ReturnType<typeof setInterval> | undefined;
        let signal: AbortSignal | null | undefined;
        const reasoningEvents: string[] = [];

        const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
          signal = init?.signal;
          let tick = 0;
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  interval = setInterval(() => {
                    tick += 1;
                    const event =
                      apiMode === "responses"
                        ? { type: field, delta: `step-${tick}` }
                        : { choices: [{ delta: { [field]: `step-${tick}` } }] };
                    controller.enqueue(
                      encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
                    );
                    if (tick === 6) {
                      clearInterval(interval);
                      const terminal =
                        apiMode === "responses"
                          ? {
                              type: "response.completed",
                              response: { output_text: '{"ok":true}' },
                            }
                          : {
                              choices: [
                                {
                                  delta: { content: '{"ok":true}' },
                                  finish_reason: "stop",
                                },
                              ],
                            };
                      controller.enqueue(
                        encoder.encode(
                          `data: ${JSON.stringify(terminal)}\n\ndata: [DONE]\n\n`,
                        ),
                      );
                      controller.close();
                    }
                  }, 600);
                },
                cancel() {
                  if (interval) clearInterval(interval);
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        });

        const pending = performModelRequest({
          ...baseInput,
          apiMode,
          idleTimeoutMs,
          modelProgressIdleTimeoutMs: idleTimeoutMs,
          fetchImpl,
          onStreamEvent: (event) => {
            if (event.type === "reasoning_delta")
              reasoningEvents.push(event.text);
          },
        });

        // Total duration 3_600ms > 3x idleTimeoutMs (1_000ms), with 600ms gaps.
        await vi.advanceTimersByTimeAsync(4_000);
        const payload = await pending;
        expect(payload.choices?.[0]?.message?.content).toBe('{"ok":true}');
        expect(reasoningEvents).toHaveLength(6);
        expect(signal?.aborted).toBe(false);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test("a caller abort wins over retries", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(() => {
      controller.abort();
      return jsonResponse(
        { error: { message: "overloaded" } },
        { status: 503 },
      );
    });

    await expect(
      performModelRequest({
        ...baseInput,
        signal: controller.signal,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: "AbortError", message: "Aborted" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("yieldable background request exits immediately during 429 retry wait without stealing a shared route slot from higher-priority work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let applyActive = false;
      const yieldListeners = new Set<() => void>();
      const setApplyActive = (busy: boolean) => {
        applyActive = busy;
        if (busy) for (const wake of [...yieldListeners]) wake();
      };

      let callCount = 0;
      const startedPurposes: string[] = [];
      const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
        callCount += 1;
        const body = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}",
        ) as {
          messages?: { content?: string }[];
        };
        const tag = body.messages?.[0]?.content ?? "unknown";
        startedPurposes.push(tag);
        if (callCount === 1) {
          return Promise.resolve(
            jsonResponse(
              {
                error: {
                  message:
                    "You have reached the concurrency limit for this model (current limit: 1).",
                },
              },
              { status: 429, headers: { "retry-after": "10" } },
            ),
          );
        }
        return Promise.resolve(
          jsonResponse({
            choices: [{ message: { content: `ok:${tag}` } }],
          }),
        );
      });

      const sharedRoute = {
        ...baseInput,
        url: "https://provider.example.test/v1/chat/completions",
        headers: { Authorization: "Bearer yield-test-key" },
        streaming: false,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      };

      const backgroundFit = withModelRequestYield(
        {
          shouldYield: () => applyActive,
          onYield: (wake) => {
            yieldListeners.add(wake);
            return () => {
              yieldListeners.delete(wake);
            };
          },
        },
        () =>
          performModelRequest({
            ...sharedRoute,
            purpose: "fit_batch",
            body: {
              model: "shared-model",
              messages: [{ role: "user", content: "fit" }],
            },
          }),
      );

      // Attempt 0 of Fit hits HTTP 429 (Retry-After: 10s) and sleeps in transport retry wait.
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      // Apply starts 100ms into Fit's 10s retry wait -> Fit must yield immediately
      // with ModelRequestYieldedError carrying the Retry-After deadline and rateLimited=true.
      const yielded = backgroundFit.catch((error: unknown) => error);
      setApplyActive(true);
      const err = await yielded;
      expect(err).toBeInstanceOf(ModelRequestYieldedError);
      expect((err as ModelRequestYieldedError).rateLimited).toBe(true);
      expect((err as ModelRequestYieldedError).retryAt).toBeGreaterThanOrEqual(
        Date.now() + 9_000,
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      // Apply runs on the exact same route after the cooldown expires with zero Fit retries.
      const applyPromise = performModelRequest({
        ...sharedRoute,
        purpose: "apply",
        body: {
          model: "shared-model",
          messages: [{ role: "user", content: "apply" }],
        },
      });
      await vi.advanceTimersByTimeAsync(10_500);
      const applyPayload = await applyPromise;
      expect(applyPayload.choices?.[0]?.message?.content).toBe("ok:apply");
      expect(startedPurposes).toEqual(["fit", "apply"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("preserves exponential backoff attempt offset across yields via nextAttempt and initialAttempt", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let shouldYield = false;
      const yieldListeners = new Set<() => void>();
      const triggerYield = () => {
        shouldYield = true;
        for (const wake of [...yieldListeners]) wake();
      };

      let calls = 0;
      const fetchImpl = vi.fn(() => {
        calls += 1;
        if (calls <= 3) {
          return Promise.resolve(
            jsonResponse(
              { error: { message: "rate limited without Retry-After" } },
              { status: 429 },
            ),
          );
        }
        return Promise.resolve(
          jsonResponse({ choices: [{ message: { content: "recovered" } }] }),
        );
      });

      const sharedRoute = {
        ...baseInput,
        url: "https://backoff-offset.example.test/v1/chat/completions",
        headers: { Authorization: "Bearer backoff-offset-key" },
        streaming: false,
        retryBaseDelayMs: 1_000,
        retryMaxDelayMs: 20_000,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      };

      // Pass 1: attempt 0 fails -> attempt 1 fails -> yield before attempt 2 -> nextAttempt === 2.
      const pass1Delays: number[] = [];
      const pass1 = withModelRequestYield(
        {
          shouldYield: () => shouldYield,
          onYield: (wake) => {
            yieldListeners.add(wake);
            return () => {
              yieldListeners.delete(wake);
            };
          },
          initialAttempt: 0,
        },
        () =>
          performModelRequest({
            ...sharedRoute,
            onEvent: (event) => {
              if (event.type === "retry_scheduled")
                pass1Delays.push(event.delayMs);
            },
          }),
      ).catch((error: unknown) => error);

      // Advance past attempt 0's backoff (<=2s) so attempt 1 runs and schedules attempt 2.
      await vi.advanceTimersByTimeAsync(2_100);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(pass1Delays).toHaveLength(2);
      triggerYield();
      const yielded = await pass1;
      expect(yielded).toBeInstanceOf(ModelRequestYieldedError);
      const nextAttempt = (yielded as ModelRequestYieldedError).nextAttempt;
      expect(nextAttempt).toBe(2);

      // Pass 2 resumes with initialAttempt = 2: its first 429 schedules delay for attempt 2 (>= 4_000ms), not attempt 0 (<= 2_000ms).
      shouldYield = false;
      await vi.advanceTimersByTimeAsync(5_000);
      const pass2Delays: number[] = [];
      const pass2 = withModelRequestYield(
        {
          shouldYield: () => shouldYield,
          initialAttempt: nextAttempt,
        },
        () =>
          performModelRequest({
            ...sharedRoute,
            onEvent: (event) => {
              if (event.type === "retry_scheduled")
                pass2Delays.push(event.delayMs);
            },
          }),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      const payload = await pass2;
      expect(payload.choices?.[0]?.message?.content).toBe("recovered");
      expect(pass2Delays).toHaveLength(1);
      expect(pass2Delays[0]!).toBeGreaterThanOrEqual(4_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("retry timing", () => {
  test("honours Retry-After and caps exponential backoff", () => {
    expect(parseRetryAfterMs("2")).toBe(2_000);
    expect(parseRetryAfterMs("not a date")).toBeNull();
    expect(
      computeRetryDelayMs({
        attempt: 0,
        baseDelayMs: 1_000,
        maxDelayMs: 20_000,
        retryAfterMs: 5_000,
        random: () => 0,
      }),
    ).toBe(5_000);
    expect(
      computeRetryDelayMs({
        attempt: 10,
        baseDelayMs: 1_000,
        maxDelayMs: 20_000,
        random: () => 0,
      }),
    ).toBe(20_000);
  });
});
