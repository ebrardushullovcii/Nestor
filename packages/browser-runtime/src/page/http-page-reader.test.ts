import { expect, test, vi } from "vitest";
import { DiscoveryPageReadError } from "@nestor/contracts";
import { createHttpPageReader } from "./http-page-reader";

test("waits for Retry-After and reads only with GET", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": "0" },
      }),
    )
    .mockResolvedValueOnce(new Response("<main>Listing</main>"));
  const reader = createHttpPageReader({ fetch: request });
  expect(await reader("https://example.test/jobs", {})).toEqual({
    html: "<main>Listing</main>",
    finalUrl: "https://example.test/jobs",
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(
    request.mock.calls.every(([, options]) => options?.method === "GET"),
  ).toBe(true);
  await expect(
    reader("https://example.test/jobs", { rendered: true }),
  ).rejects.toThrow("needs a browser read");
  expect(request).toHaveBeenCalledTimes(2);
});

test("an aborted read makes no request", async () => {
  const request = vi.fn<typeof fetch>();
  const reader = createHttpPageReader({ fetch: request });
  await expect(
    reader("https://example.test/jobs", { signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

test.each([429, 503])(
  "HTTP %s Retry-After waits without occupying an active host slot",
  async (status) => {
    vi.useFakeTimers();
    try {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response("wait", { status, headers: { "retry-after": "120" } }),
        )
        .mockImplementation(() =>
          Promise.resolve(new Response("complete listing")),
        );
      const read = createHttpPageReader({ fetch: request });
      const waiting = read("https://busy.example/job", {});
      await vi.advanceTimersByTimeAsync(1);
      expect(request).toHaveBeenCalledOnce();
      expect(await read("https://healthy.example/job", {})).toMatchObject({
        html: "complete listing",
      });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await waiting).toMatchObject({ html: "complete listing" });
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  },
);

test("provider search queries use JSON without navigation, credentials or redirects", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('{"total":0,"jobPostings":[]}'));
  const reader = createHttpPageReader({ fetch: request }),
    jsonQuery = { appliedFacets: {}, limit: 20, offset: 0, searchText: "" };
  await reader("https://example.test/listings", { jsonQuery });
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    body: JSON.stringify(jsonQuery),
    redirect: "manual",
    headers: { "Content-Type": "application/json" },
  });
  await expect(
    reader("https://example.test/listings", { jsonQuery, rendered: true }),
  ).rejects.toThrow("cannot navigate");
  expect(request).toHaveBeenCalledTimes(1);
});

test("a streaming HTTP page keeps working beyond the old 15-second deadline", async () => {
  vi.useFakeTimers();
  try {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              let ticks = 0;
              const interval = setInterval(() => {
                controller.enqueue(new TextEncoder().encode("chunk"));
                if (++ticks === 6) {
                  clearInterval(interval);
                  controller.close();
                }
              }, 10_000);
            },
          }),
        ),
      ),
    );
    const pending = createHttpPageReader({ fetch: request })(
      "https://example.test/jobs",
      {},
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await pending).html).toBe("chunk".repeat(6));
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  new TypeError("fetch failed", { cause: new Error("ENOTFOUND") }),
  new DOMException("Connection idle", "AbortError"),
])("returns connection failure to the deciding lane: %s", async (error) => {
  const request = vi.fn<typeof fetch>(() => Promise.reject(error));
  await expect(
    createHttpPageReader({ fetch: request })("https://example.test/jobs", {}),
  ).rejects.toBe(error);
  expect(request).toHaveBeenCalledOnce();
});

test("Stop interrupts a server-requested queue pause", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response("busy", {
          status: 429,
          headers: { "retry-after": "120" },
        }),
      ),
    );
    const read = createHttpPageReader({ fetch: request });
    const stopped = expect(
      read("https://example.test/jobs", { signal: controller.signal }),
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await stopped;
    expect(request).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("a 429 without Retry-After waits on the host, doubles while refused, and is never handed to a browser", async () => {
  vi.useFakeTimers();
  try {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockImplementation(() => Promise.resolve(new Response("listing")));
    const readRendered = vi.fn();
    const read = createHttpPageReader({ fetch: request, readRendered });
    const waiting = read("https://busy.example/job", {});
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(request).toHaveBeenCalledTimes(2);
    // The second refusal doubles the wait.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(await waiting).toMatchObject({ html: "listing" });
    expect(request).toHaveBeenCalledTimes(3);
    expect(readRendered).not.toHaveBeenCalled();
    // An answer resets the wait: the next refusal waits one second again.
    request.mockResolvedValueOnce(new Response("slow down", { status: 429 }));
    const again = read("https://busy.example/other", {});
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await again).toMatchObject({ html: "listing" });
  } finally {
    vi.useRealTimers();
  }
});

test("a browser read that the site refuses with 429 paces the host for browser and HTTP reads", async () => {
  vi.useFakeTimers();
  try {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("listing")),
    );
    const readRendered = vi
      .fn<
        NonNullable<
          Parameters<typeof createHttpPageReader>[0]
        >["readRendered"] & {}
      >()
      .mockRejectedValueOnce(new DiscoveryPageReadError(429))
      .mockResolvedValue({
        html: "rendered",
        finalUrl: "https://busy.example/job",
      });
    const read = createHttpPageReader({ fetch: request, readRendered });
    const rendered = read("https://busy.example/job", { rendered: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(readRendered).toHaveBeenCalledTimes(1);
    const plain = read("https://busy.example/other", {});
    await vi.advanceTimersByTimeAsync(500);
    expect(request).not.toHaveBeenCalled();
    expect(readRendered).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(await rendered).toMatchObject({ html: "rendered" });
    expect(await plain).toMatchObject({ html: "listing" });
    expect(readRendered).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test.each([404, 410])(
  "HTTP %s is returned to the caller as the site's answer without a retry",
  async (status) => {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("gone", { status })),
    );
    await expect(
      createHttpPageReader({ fetch: request })("https://example.test/job", {}),
    ).rejects.toMatchObject({ status });
    expect(request).toHaveBeenCalledOnce();
  },
);

test("a landing read returns where a link's redirects end without reading the page", async () => {
  const landed = (status: number) => {
    const response = new Response("employer page", { status });
    Object.defineProperty(response, "url", {
      value: "https://jobs.employer.test/acme/123",
    });
    return response;
  };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": "0" },
      }),
    )
    .mockResolvedValueOnce(landed(200))
    .mockResolvedValueOnce(landed(403))
    .mockResolvedValueOnce(landed(404))
    .mockResolvedValueOnce(new Response("board refused", { status: 403 }));
  const reader = createHttpPageReader({ fetch: request });
  expect(
    await reader("https://board.test/job/go/123/", { landingOnly: true }),
  ).toEqual({ html: "", finalUrl: "https://jobs.employer.test/acme/123" });
  // The board's request to slow down is honoured before it is asked again.
  expect(request).toHaveBeenCalledTimes(2);
  // The employer refusing the page does not hide where the link led.
  expect(
    await reader("https://board.test/job/go/124/", { landingOnly: true }),
  ).toEqual({ html: "", finalUrl: "https://jobs.employer.test/acme/123" });
  // An error page shared by removed postings cannot establish their identity.
  await expect(
    reader("https://board.test/job/go/125/", { landingOnly: true }),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    reader("https://board.test/job/go/126/", { landingOnly: true }),
  ).rejects.toMatchObject({ status: 403 });
});

test("an off-site redirect returning 429 paces only the responding host and never throttles the aggregator board", async () => {
  vi.useFakeTimers();
  try {
    const redirected429 = () => {
      const response = new Response("rate limited", { status: 429 });
      Object.defineProperty(response, "url", {
        value: "https://employer.test/careers?gh_jid=4964035101",
      });
      return response;
    };
    const urlText = (input: Parameters<typeof fetch>[0]): string =>
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const request = vi.fn<typeof fetch>((url) => {
      if (urlText(url).includes("/job/go/1994416"))
        return Promise.resolve(redirected429());
      return Promise.resolve(new Response("<main>Other listing</main>"));
    });
    const read = createHttpPageReader({ fetch: request });

    // landingOnly already learned the employer URL from the redirect and returns it immediately.
    expect(
      await read("https://board.test/job/go/1994416/", { landingOnly: true }),
    ).toEqual({
      html: "",
      finalUrl: "https://employer.test/careers?gh_jid=4964035101",
    });

    // Innocent listings on the aggregator board proceed immediately without waiting.
    expect(await read("https://board.test/jobs/other", {})).toEqual({
      html: "<main>Other listing</main>",
      finalUrl: "https://board.test/jobs/other",
    });

    // A full page read that redirects to the stubborn 429 employer host retries
    // in bounded fashion and settles cleanly while leaving board.test unthrottled.
    const stubborn = read("https://board.test/job/go/1994416/", {});
    const settled = expect(stubborn).rejects.toMatchObject({
      status: 429,
      finalUrl: "https://employer.test/careers?gh_jid=4964035101",
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(await read("https://board.test/jobs/unblocked", {})).toEqual({
      html: "<main>Other listing</main>",
      finalUrl: "https://board.test/jobs/unblocked",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    // Initial attempt + 4 bounded retries = 5 fetches for the stubborn URL (plus 1 landingOnly + 2 unblocked = 8 total).
    expect(
      request.mock.calls.filter(([u]) =>
        urlText(u).includes("/job/go/1994416"),
      ),
    ).toHaveLength(6);
  } finally {
    vi.useRealTimers();
  }
});

test("persistent 429 without Retry-After settles cleanly after bounded retries on both HTTP and browser lanes", async () => {
  vi.useFakeTimers();
  try {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response("slow down", { status: 429 })),
    );
    const readRendered = vi.fn(() =>
      Promise.reject(
        new DiscoveryPageReadError(429, "https://stubborn.test/listing"),
      ),
    );
    const read = createHttpPageReader({ fetch: request, readRendered });

    const httpRead = read("https://stubborn.test/listing", {});
    const httpRejected = expect(httpRead).rejects.toMatchObject({
      status: 429,
      finalUrl: "https://stubborn.test/listing",
      rateLimited: true,
      pacingHost: "stubborn.test",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await httpRejected;
    expect(request).toHaveBeenCalledTimes(5);

    const renderedRead = read("https://stubborn.test/listing", {
      rendered: true,
    });
    const renderedRejected = expect(renderedRead).rejects.toMatchObject({
      status: 429,
      finalUrl: "https://stubborn.test/listing",
      rateLimited: true,
      pacingHost: "stubborn.test",
    });
    await vi.advanceTimersByTimeAsync(120_000);
    await renderedRejected;
    expect(readRendered).toHaveBeenCalledTimes(5);
  } finally {
    vi.useRealTimers();
  }
});

test("an excessively long Retry-After settles immediately with structured rateLimited metadata instead of wedging a search", async () => {
  vi.useFakeTimers();
  try {
    const request = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response("come back later", {
          status: 429,
          headers: { "retry-after": "3600" },
        }),
      ),
    );
    const read = createHttpPageReader({ fetch: request });
    await expect(read("https://long-wait.test/job", {})).rejects.toMatchObject({
      status: 429,
      finalUrl: "https://long-wait.test/job",
      rateLimited: true,
      pacingHost: "long-wait.test",
      retryAfterMs: 3_600_000,
    });
    expect(request).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("runs up to 4 concurrent HTTP reads per host while queuing the 5th", async () => {
  let active = 0;
  let peak = 0;
  const releases: Array<() => void> = [];
  const request = vi.fn<typeof fetch>(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise<void>((resolve) => {
      releases.push(resolve);
    });
    active -= 1;
    return new Response("<main>Listing</main>");
  });
  const read = createHttpPageReader({ fetch: request });
  const pending = Array.from({ length: 5 }, (_, i) =>
    read(`https://board.example.test/jobs/${i + 1}`, {}),
  );
  await vi.waitFor(() => expect(releases).toHaveLength(4));
  expect(active).toBe(4);
  expect(peak).toBe(4);
  expect(request).toHaveBeenCalledTimes(4);

  releases.shift()!();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  while (releases.length > 0) releases.shift()!();
  expect(await Promise.all(pending)).toHaveLength(5);
  expect(peak).toBe(4);
});

test("honors per-request idleTimeoutMs override for slow public ATS JSON feeds", async () => {
  vi.useFakeTimers();
  try {
    const request = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(
            () => resolve(new Response("[]", { status: 200 })),
            200,
          );
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(
                init.signal?.reason instanceof Error
                  ? init.signal.reason
                  : new Error("Aborted"),
              );
            },
            { once: true },
          );
        }),
    );
    const read = createHttpPageReader({ fetch: request, idleTimeoutMs: 50 });
    const pending = read("https://api.lever.co/v0/postings/acme", {
      idleTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toMatchObject({ html: "[]" });
  } finally {
    vi.useRealTimers();
  }
});
