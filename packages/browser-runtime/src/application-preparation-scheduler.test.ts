import { describe, expect, test, vi } from "vitest";
import {
  applicationSiteKey,
  applicationPreparationConcurrency,
  createApplicationPreparationScheduler,
} from "./application-preparation-scheduler";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a prepared continuation goes before new work on its site, without preempting its owner", async () => {
  const scheduler = createApplicationPreparationScheduler(2);
  const active = await scheduler.acquire("https://jobs.example/first");
  const order: string[] = [];
  const normal = scheduler.acquire("https://jobs.example/new").then((lease) => {
    order.push("new");
    return lease;
  });
  const next = scheduler
    .acquire("https://jobs.example/ready", undefined, "continuation")
    .then((lease) => {
      order.push("ready");
      return lease;
    });
  const other = await scheduler.acquire("https://other.test/form");
  expect(order).toEqual([]);
  active.release();
  const ready = await next;
  expect(order).toEqual(["ready"]);
  ready.release();
  (await normal).release();
  other.release();
  expect(order).toEqual(["ready", "new"]);
});

test.each([
  [undefined, 4],
  ["8", 8],
  ["16", 16],
  ["99", 16],
  ["1", 1],
  ["0", 1],
  ["bad", 4],
  ["2.5", 4],
] as const)("application concurrency %s resolves to %i", (value, expected) => {
  expect(applicationPreparationConcurrency(value)).toBe(expected);
});

describe("application preparation ownership", () => {
  test("a site's requested wait releases capacity for other sites and resumes at its deadline", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = createApplicationPreparationScheduler(1);
      const limited = await scheduler.acquire("https://one.example/apply");
      scheduler.recordResponse("https://one.example/apply", 429, "2");
      let resumed = false;
      const waiting = limited.moveTo("https://one.example/apply").then(() => {
        resumed = true;
      });
      const other = await scheduler.acquire("https://two.test/apply");
      other.release();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(resumed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await waiting;
      limited.release();
      expect(resumed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("success returns a site to normal speed; missing Retry-After backs off repeated limits", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = createApplicationPreparationScheduler();
      const now = Date.now();
      expect(scheduler.recordResponse("https://one.example/a", 429, null)).toBe(
        now + 1_000,
      );
      expect(scheduler.recordResponse("https://one.example/a", 429, null)).toBe(
        now + 2_000,
      );
      await vi.advanceTimersByTimeAsync(2_000);
      scheduler.recordResponse("https://one.example/a", 200, null);
      const lease = await scheduler.acquire("https://one.example/a");
      lease.release();
      expect(scheduler.recordResponse("https://one.example/a", 429, null)).toBe(
        Date.now() + 1_000,
      );
      expect(
        scheduler.recordResponse("https://two.test/a", 403, null),
      ).toBeNull();
      expect(
        scheduler.recordResponse("https://two.test/a", 503, null),
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("an HTTP date or a long Retry-After is honored and stopping clears the waiter", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = createApplicationPreparationScheduler();
      const date = new Date(Math.ceil(Date.now() / 1_000) * 1_000 + 5_000);
      expect(
        scheduler.recordResponse(
          "https://one.example/a",
          503,
          date.toUTCString(),
        ),
      ).toBe(date.getTime());
      expect(scheduler.recordResponse("https://two.test/a", 429, "86400")).toBe(
        Date.now() + 86_400_000,
      );
      const controller = new AbortController();
      const waiting = scheduler.acquire(
        "https://two.test/a",
        controller.signal,
      );
      controller.abort();
      await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  test("concurrent hands both wait for a busy redirect destination", async () => {
    const scheduler = createApplicationPreparationScheduler(2);
    const moving = await scheduler.acquire("https://first.example/apply");
    const busy = await scheduler.acquire("https://second.example/apply");
    let moved = 0;
    const moves = [
      moving.moveTo("https://second.example/form"),
      moving.moveTo("https://second.example/form"),
    ].map((pending) =>
      pending.then(() => {
        moved += 1;
      }),
    );
    await tick();
    expect(moved).toBe(0);
    busy.release();
    await Promise.all(moves);
    expect(moved).toBe(2);
    moving.release();
  });

  test("releasing a redirect waiter settles its pending hands and frees its slot", async () => {
    const scheduler = createApplicationPreparationScheduler(2);
    const moving = await scheduler.acquire("https://first.example/apply");
    const busy = await scheduler.acquire("https://second.example/apply");
    const pending = moving.moveTo("https://second.example/form");
    await tick();
    moving.release();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const other = await scheduler.acquire("https://third.example/apply");
    other.release();
    busy.release();
  });

  test("an unbounded requested capacity still admits at most four workers", async () => {
    const scheduler = createApplicationPreparationScheduler(Infinity);
    const leases = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        scheduler.acquire(`https://site${index}.example/apply`),
      ),
    );
    let started = false;
    const next = scheduler
      .acquire("https://extra.example/apply")
      .then((lease) => {
        started = true;
        return lease;
      });
    await tick();
    expect(started).toBe(false);
    leases[0]!.release();
    (await next).release();
    for (const lease of leases) lease.release();
  });

  test("different sites overlap within the configured limit", async () => {
    const scheduler = createApplicationPreparationScheduler(2);
    const first = await scheduler.acquire("https://jobs.alpha.example/apply");
    const second = await scheduler.acquire("https://jobs.beta.test/apply");
    const third = scheduler.acquire("https://gamma.example/apply");
    let started = false;
    void third.then(() => {
      started = true;
    });
    await tick();
    expect(started).toBe(false);
    first.release();
    const thirdLease = await third;
    expect(started).toBe(true);
    second.release();
    thirdLease.release();
  });

  test("a redirect waiting on a busy site frees capacity for another site", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = createApplicationPreparationScheduler(2);
      const first = await scheduler.acquire("https://one.example/apply");
      const busy = await scheduler.acquire("https://two.test/apply");
      let entered = false;
      const redirected = first.moveTo("https://two.test/next").then(() => {
        entered = true;
      });
      const other = await scheduler.acquire("https://three.example/apply");
      expect(entered).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      // The redirected application takes the released destination and counts
      // toward the worker limit again.
      busy.release();
      await redirected;
      expect(entered).toBe(true);
      let fourthStarted = false;
      const fourth = scheduler
        .acquire("https://four.test/apply")
        .then((lease) => {
          fourthStarted = true;
          return lease;
        });
      await vi.advanceTimersByTimeAsync(0);
      expect(fourthStarted).toBe(false);
      other.release();
      (await fourth).release();
      first.release();
    } finally {
      vi.useRealTimers();
    }
  });

  test("stopping a redirect waiter does not reserve the destination or a worker", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = createApplicationPreparationScheduler(2);
      const controller = new AbortController();
      const first = await scheduler.acquire(
        "https://one.example/apply",
        controller.signal,
      );
      const busy = await scheduler.acquire("https://two.test/apply");
      const redirected = first.moveTo("https://two.test/next");
      controller.abort();
      await expect(redirected).rejects.toMatchObject({ name: "AbortError" });
      first.release();
      const other = await scheduler.acquire("https://three.example/apply");
      busy.release();
      const next = await scheduler.acquire("https://two.test/apply");
      expect(vi.getTimerCount()).toBe(0);
      next.release();
      other.release();
    } finally {
      vi.useRealTimers();
    }
  });

  test("full hostnames run independently", async () => {
    const scheduler = createApplicationPreparationScheduler(2);
    expect(applicationSiteKey("https://apply.example.com/a")).toBe(
      "apply.example.com",
    );
    expect(applicationSiteKey("http://127.0.0.1:8080/apply")).toBe(
      "http://127.0.0.1:8080/apply",
    );
    expect(applicationSiteKey("http://127.0.0.2:8080/apply")).toBe(
      "http://127.0.0.2:8080/apply",
    );
    expect(applicationSiteKey("http://[::1]:8080/apply")).toBe(
      "http://[::1]:8080/apply",
    );
    const first = await scheduler.acquire("https://jobs.example.com/apply");
    const second = scheduler.acquire("https://account.example.com/form");
    let started = false;
    void second.then(() => {
      started = true;
    });
    await tick();
    expect(started).toBe(true);
    first.release();
    (await second).release();
  });

  test("replica origins and first path segments run independently, while one replica stays serialized", async () => {
    const scheduler = createApplicationPreparationScheduler(4);
    const board = await scheduler.acquire(
      "http://127.0.0.1:8080/board/apply/1",
    );
    const greenhouse = await scheduler.acquire(
      "http://127.0.0.1:8080/greenhouse/apply/1",
    );
    const otherOrigin = await scheduler.acquire(
      "http://127.0.0.1:8081/board/apply/1",
    );
    let granted = false;
    const next = scheduler
      .acquire("http://127.0.0.1:8080/board/apply/2")
      .then((lease) => {
        granted = true;
        return lease;
      });
    await tick();
    expect(granted).toBe(false);
    greenhouse.release();
    otherOrigin.release();
    expect(granted).toBe(false);
    board.release();
    (await next).release();
    expect(applicationSiteKey("http://localhost:8080/board/jobs/1")).toBe(
      "http://localhost:8080/board",
    );
    expect(applicationSiteKey("http://[::1]:8080/board/jobs/1")).toBe(
      "http://[::1]:8080/board",
    );
    expect(applicationSiteKey("http://192.0.2.1:8080/board/jobs/1")).toBe(
      "192.0.2.1",
    );
    expect(
      applicationSiteKey("https://127.0.0.1.example.test/board/jobs/1"),
    ).toBe("127.0.0.1.example.test/board");
  });

  test("a redirect waits before work on the shared destination site", async () => {
    const scheduler = createApplicationPreparationScheduler(2);
    const first = await scheduler.acquire("https://one.example/apply");
    const second = await scheduler.acquire("https://two.test/apply");
    const redirected = second.moveTo("https://one.example/form");
    let moved = false;
    void redirected.then(() => {
      moved = true;
    });
    await tick();
    expect(moved).toBe(false);
    first.release();
    await redirected;
    expect(moved).toBe(true);
    second.release();
  });

  test("crossed redirects release old sites and do not deadlock", async () => {
    const scheduler = createApplicationPreparationScheduler(2);
    const first = await scheduler.acquire("https://one.example/apply");
    const second = await scheduler.acquire("https://two.test/apply");
    await Promise.all([
      first.moveTo("https://two.test/form"),
      second.moveTo("https://one.example/form"),
    ]);
    first.release();
    second.release();
  });

  test("an aborted waiter leaves capacity available", async () => {
    const scheduler = createApplicationPreparationScheduler(1);
    const first = await scheduler.acquire("https://one.example/apply");
    const controller = new AbortController();
    const waiting = scheduler.acquire(
      "https://two.test/apply",
      controller.signal,
    );
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    first.release();
    const next = await scheduler.acquire("https://three.example/apply");
    next.release();
  });

  test("a form waiting for a browser tab lets others on its site carry on", async () => {
    const scheduler = createApplicationPreparationScheduler(1);
    const retry = await scheduler.acquire(
      "http://127.0.0.1:47950/greenhouse/apply/9",
    );
    let tabFree: () => void = () => undefined;
    const waitingForTab = retry.suspend(
      () => new Promise<void>((resolve) => (tabFree = resolve)),
    );
    // Another application on the same site (and the only worker slot) is
    // not blocked by the retry that is waiting for a tab.
    const other = await scheduler.acquire(
      "http://127.0.0.1:47950/greenhouse/apply/8",
    );
    other.release();
    tabFree();
    await waitingForTab;
    // The retry has the site again after its wait.
    let thirdGranted = false;
    const third = scheduler
      .acquire("http://127.0.0.1:47950/greenhouse/apply/3")
      .then((lease) => {
        thirdGranted = true;
        return lease;
      });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(thirdGranted).toBe(false);
    retry.release();
    (await third).release();
  });
});

test("shared hosts separate board tokens while one employer's jobs serialize", async () => {
  const scheduler = createApplicationPreparationScheduler(3);
  expect(applicationSiteKey("https://shared.example/acme/jobs/1")).toBe(
    "shared.example/acme",
  );
  expect(applicationSiteKey("https://shared.example/jobs/2")).toBe(
    "shared.example",
  );
  const acme = await scheduler.acquire("https://shared.example/acme/jobs/1");
  const beta = await scheduler.acquire("https://shared.example/beta/jobs/1");
  let started = false;
  const same = scheduler
    .acquire("https://shared.example/acme/jobs/2")
    .then((lease) => {
      started = true;
      return lease;
    });
  await tick();
  expect(started).toBe(false);
  beta.release();
  await tick();
  expect(started).toBe(false);
  acme.release();
  (await same).release();
  expect(started).toBe(true);
});

test("explicit board tokens separate employers on a shared embedding route", () => {
  expect(
    applicationSiteKey("https://shared.example/embed/job?for=acme&token=123"),
  ).toBe("shared.example/acme");
  expect(
    applicationSiteKey("https://shared.example/embed/job?for=beta&token=456"),
  ).toBe("shared.example/beta");
  expect(
    applicationSiteKey("https://shared.example/embed/job?for=acme&token=789"),
  ).toBe("shared.example/acme");
});

test("reports held site key changes across redirects, busy moves, suspend, and rate-limit pauses", async () => {
  vi.useFakeTimers();
  try {
    const scheduler = createApplicationPreparationScheduler(2);
    const changes: Array<string | null> = [];
    const first = await scheduler.acquire(
      "https://one.example/apply",
      undefined,
      "normal",
      (key) => changes.push(key),
    );
    expect(changes).toEqual(["one.example"]);

    // Redirecting to a free site transitions directly without emitting null.
    await first.moveTo("https://two.example/form");
    expect(changes).toEqual(["one.example", "two.example"]);

    // Redirecting to a busy site releases the old site (null) until granted.
    const busy = await scheduler.acquire("https://three.example/apply");
    const waitingMove = first.moveTo("https://three.example/form");
    await vi.advanceTimersByTimeAsync(0);
    expect(changes).toEqual(["one.example", "two.example", null]);
    busy.release();
    await waitingMove;
    expect(changes).toEqual([
      "one.example",
      "two.example",
      null,
      "three.example",
    ]);

    // Suspend releases the site (null) and re-emits it when resumed.
    let resumeTab!: () => void;
    const suspended = first.suspend(
      () => new Promise<void>((resolve) => (resumeTab = resolve)),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(changes).toEqual([
      "one.example",
      "two.example",
      null,
      "three.example",
      null,
    ]);
    resumeTab();
    await suspended;
    expect(changes).toEqual([
      "one.example",
      "two.example",
      null,
      "three.example",
      null,
      "three.example",
    ]);

    // Release leaves the final site key for the caller's post-execution cleanup.
    first.release();
    expect(changes).toEqual([
      "one.example",
      "two.example",
      null,
      "three.example",
      null,
      "three.example",
    ]);

    // pausedUntil reports active server cooldown deadlines and clears after expiry.
    const until = scheduler.recordResponse("https://four.example/form", 429, "5");
    expect(until).not.toBeNull();
    expect(scheduler.pausedUntil("https://four.example/other")).toBe(until);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(scheduler.pausedUntil("https://four.example/other")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("wake grants waiting distinct-site applications immediately when dynamic capacity increases, while keeping same-site serialized", async () => {
  let limit = 2;
  const scheduler = createApplicationPreparationScheduler(() => limit);
  const first = await scheduler.acquire("https://site-a.example/apply/1");
  const second = await scheduler.acquire("https://site-b.example/apply/1");
  let thirdGranted = false;
  let sameSiteGranted = false;
  const third = scheduler
    .acquire("https://site-c.example/apply/1")
    .then((lease) => {
      thirdGranted = true;
      return lease;
    });
  const sameSite = scheduler
    .acquire("https://site-a.example/apply/2")
    .then((lease) => {
      sameSiteGranted = true;
      return lease;
    });
  await tick();
  expect(thirdGranted).toBe(false);
  expect(sameSiteGranted).toBe(false);

  limit = 12;
  scheduler.wake();
  const thirdLease = await third;
  expect(thirdGranted).toBe(true);
  await tick();
  expect(sameSiteGranted).toBe(false);

  first.release();
  const sameSiteLease = await sameSite;
  expect(sameSiteGranted).toBe(true);

  second.release();
  thirdLease.release();
  sameSiteLease.release();
});
