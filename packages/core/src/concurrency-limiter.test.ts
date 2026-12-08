import { expect, test } from "vitest";
import {
  createAdaptiveConcurrencyLimiter,
  createConcurrencyLimiter,
} from "./concurrency-limiter";

test("queued permits are FIFO, release once, and survive operation failures", async () => {
  const limiter = createConcurrencyLimiter(1);
  const release = await limiter.acquire();
  const started: number[] = [];
  const first = limiter
    .run(() => {
      started.push(1);
      return Promise.reject(new Error("failed"));
    })
    .catch(() => undefined);
  const second = limiter.run(() => {
    started.push(2);
    return Promise.resolve("kept");
  });
  expect(started).toEqual([]);
  release();
  release();
  await first;
  expect(await second).toBe("kept");
  expect(started).toEqual([1, 2]);
  expect(await limiter.run(() => Promise.resolve("still usable"))).toBe(
    "still usable",
  );
});

test("an overloaded service halves new starts once per cool-down and successes restore them", async () => {
  let clock = 0;
  const limiter = createAdaptiveConcurrencyLimiter({
    max: 8,
    min: 2,
    coolDownMs: 1_000,
    now: () => clock,
  });
  const held = await Promise.all(
    Array.from({ length: 8 }, () => limiter.acquire()),
  );
  limiter.recordOverload();
  limiter.recordOverload();
  expect(limiter.capacity()).toBe(4);
  let started = false;
  const waiting = limiter.acquire().then((release) => {
    started = true;
    return release;
  });
  // Holders above the lowered capacity finish; the new start waits until
  // fewer than four are running.
  for (const release of held.slice(0, 4)) release();
  await Promise.resolve();
  expect(started).toBe(false);
  held[4]!();
  (await waiting)();
  expect(started).toBe(true);
  clock = 1_000;
  limiter.recordOverload();
  limiter.recordOverload();
  clock = 2_000;
  limiter.recordOverload();
  expect(limiter.capacity()).toBe(2);
  for (let index = 0; index < 10; index += 1) limiter.recordSuccess();
  expect(limiter.capacity()).toBe(8);
  for (const release of held.slice(5)) release();
});

test("setMax scales capacity dynamically while preserving overload backoff and acquire honors AbortSignal", async () => {
  const clock = 0;
  const limiter = createAdaptiveConcurrencyLimiter({
    max: 2,
    min: 1,
    coolDownMs: 1_000,
    now: () => clock,
  });
  const first = await limiter.acquire();
  const second = await limiter.acquire();

  // Third caller waits; raising max while at ceiling wakes it immediately.
  let thirdStarted = false;
  const thirdPromise = limiter.acquire().then((release) => {
    thirdStarted = true;
    return release;
  });
  await Promise.resolve();
  expect(thirdStarted).toBe(false);
  limiter.setMax(4);
  expect(limiter.capacity()).toBe(4);
  const third = await thirdPromise;
  expect(thirdStarted).toBe(true);

  // Fill to 4, then queue a 5th with an AbortSignal and cancel it before release.
  const fourth = await limiter.acquire();
  const abortController = new AbortController();
  const abortedPromise = limiter.acquire(abortController.signal);
  abortController.abort(new Error("cancelled"));
  await expect(abortedPromise).rejects.toThrow("cancelled");

  // Overload halves capacity (4 -> 2); raising max while backed off keeps current capacity at 2.
  limiter.recordOverload();
  expect(limiter.capacity()).toBe(2);
  limiter.setMax(8);
  expect(limiter.capacity()).toBe(2);
  expect(limiter.max()).toBe(8);

  // Successes can now recover up to the new max (8).
  for (let i = 0; i < 10; i += 1) limiter.recordSuccess();
  expect(limiter.capacity()).toBe(8);

  // Shrinking max clamps capacity cleanly.
  limiter.setMax(3);
  expect(limiter.capacity()).toBe(3);

  // Overload backoff survives lowering max below backed-off capacity and raising max again
  // (e.g. Maximum 16 -> overload 8 -> Standard 6 -> Maximum 16 must stay at 8, not jump to 16).
  const backoffClock = { now: 0 };
  const speedLimiter = createAdaptiveConcurrencyLimiter({
    max: 16,
    min: 1,
    coolDownMs: 1_000,
    now: () => backoffClock.now,
  });
  speedLimiter.recordOverload();
  expect(speedLimiter.capacity()).toBe(8);
  speedLimiter.setMax(6);
  expect(speedLimiter.capacity()).toBe(6);
  // Successes while capped at Standard (6) must not erase the unrecovered backoff ceiling (8).
  speedLimiter.recordSuccess();
  speedLimiter.setMax(16);
  expect(speedLimiter.capacity()).toBe(8);
  for (let i = 0; i < 8; i += 1) speedLimiter.recordSuccess();
  expect(speedLimiter.capacity()).toBe(16);

  first();
  second();
  third();
  fourth();
  expect(limiter.active()).toBe(0);
});
