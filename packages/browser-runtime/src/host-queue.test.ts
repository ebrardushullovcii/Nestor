import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createHostQueue } from "./host-queue";
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("per-host limits leave room for other hosts and queued work resumes after a slot is released", async () => {
  const queue = createHostQueue({ limit: 3, perHost: 1 }),
    a = gate(),
    b = gate(),
    c = gate();
  const signal = new AbortController().signal,
    started: string[] = [];
  const tasks = [
    queue.run("a", signal, async () => {
      started.push("a1");
      await a.promise;
    }),
    queue.run("a", signal, () => {
      started.push("a2");
      return Promise.resolve();
    }),
    queue.run("b", signal, async () => {
      started.push("b");
      await b.promise;
    }),
    queue.run("c", signal, async () => {
      started.push("c");
      await c.promise;
    }),
  ];
  await Promise.resolve();
  expect(started).toEqual(["a1", "b", "c"]);
  expect(queue.active).toBe(3);
  a.release();
  await tasks[0];
  await Promise.resolve();
  expect(started).toContain("a2");
  b.release();
  c.release();
  await Promise.all(tasks);
  await queue.idle();
  expect(queue.active).toBe(0);
});

test("cancelling queued or unresponsive active work releases its slot and consumes late completion", async () => {
  const queue = createHostQueue({ limit: 1, perHost: 1 }),
    hanging = gate(),
    cancel = new AbortController();
  const first = queue
    .run("a", cancel.signal, () => hanging.promise)
    .catch((error: unknown) => error);
  const next = queue.run("b", new AbortController().signal, () =>
    Promise.resolve("readable"),
  );
  cancel.abort();
  expect(await next).toBe("readable");
  await first;
  await queue.idle();
  expect(queue.active).toBe(0);
  hanging.release();
});

test("a limit read from a setting applies to the next start", async () => {
  let limit = 1;
  const queue = createHostQueue({ limit: () => limit, perHost: 1 }),
    a = gate(),
    b = gate();
  const signal = new AbortController().signal,
    started: string[] = [];
  const tasks = [
    queue.run("a", signal, async () => {
      started.push("a");
      await a.promise;
    }),
    queue.run("b", signal, async () => {
      started.push("b");
      await b.promise;
    }),
    queue.run("c", signal, () => {
      started.push("c");
      return Promise.resolve();
    }),
  ];
  await Promise.resolve();
  expect(started).toEqual(["a"]);
  limit = 3;
  a.release();
  await tasks[0];
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Both waiting hosts start once the limit allows; their order is fair, not fixed.
  expect([...started].sort()).toEqual(["a", "b", "c"]);
  b.release();
  await Promise.all(tasks);
});

test("queued work runs in the context of the caller that queued it, not the run that released its slot", async () => {
  const queue = createHostQueue({ limit: 4, perHost: 1 });
  const scope = new AsyncLocalStorage<string>();
  const signal = new AbortController().signal;
  const first = gate();
  const seen: (string | undefined)[] = [];
  const read = (listing: string, wait?: Promise<void>) =>
    scope.run(listing, () =>
      queue.run("jobs.example", signal, async () => {
        seen.push(scope.getStore());
        await wait;
        seen.push(scope.getStore());
      }),
    );
  const tasks = [
    read("listing-1", first.promise),
    read("listing-2"),
    read("listing-3"),
  ];
  await Promise.resolve();
  first.release();
  await Promise.all(tasks);
  // Each listing's fetch is recorded under that listing, also when another
  // listing's finished fetch is what let it start.
  expect(seen).toEqual([
    "listing-1",
    "listing-1",
    "listing-2",
    "listing-2",
    "listing-3",
    "listing-3",
  ]);
});

test("concurrency waits trace queued work without a cap intervention", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nestor-host-queue-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const queue = createHostQueue({ limit: 1, perHost: 1 });
    const signal = new AbortController().signal;
    const first = gate();
    const active = queue.run("jobs.example", signal, () => first.promise);
    const waiting = queue.run("jobs.example", signal, () =>
      Promise.resolve("done"),
    );
    first.release();
    await active;
    expect(await waiting).toBe("done");
    const lines = await readFile(
      join(dir, `events-${process.pid}.jsonl`),
      "utf8",
    );
    expect(
      lines
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line)),
    ).toEqual([
      expect.objectContaining({
        event: "host_queue_wait",
        kind: "queued",
        active: 1,
        hostActive: 1,
      }),
    ]);
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});

test("wake immediately dispatches queued distinct hosts when dynamic limit increases", async () => {
  let limit = 1;
  const queue = createHostQueue({ limit: () => limit, perHost: 1 });
  const signal = new AbortController().signal;
  const first = gate();
  const second = gate();
  const started: string[] = [];

  const a = queue.run("alpha.example", signal, async () => {
    started.push("alpha");
    await first.promise;
  });
  const b = queue.run("beta.example", signal, async () => {
    started.push("beta");
    await second.promise;
  });
  const a2 = queue.run("alpha.example", signal, () => {
    started.push("alpha-2");
    return Promise.resolve();
  });

  await Promise.resolve();
  expect(started).toEqual(["alpha"]);

  limit = 4;
  queue.wake();
  await Promise.resolve();
  // Beta starts immediately; second alpha still waits on perHost: 1.
  expect(started).toEqual(["alpha", "beta"]);

  first.release();
  second.release();
  await Promise.all([a, b, a2]);
  expect(started).toEqual(["alpha", "beta", "alpha-2"]);
});
