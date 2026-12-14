// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const feed = vi.fn();
const unsubscribe = vi.fn();

/** A fresh copy of the hook's module state for each test. */
async function load() {
  vi.resetModules();
  const hook = await import("./use-activity-feed");
  function Feed() {
    const { feed: value } = hook.useActivityFeed();
    return <p data-testid="feed">{value ? JSON.stringify(value) : "none"}</p>;
  }
  return { ...hook, Feed };
}

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });

beforeEach(() => {
  vi.useFakeTimers();
  feed.mockReset().mockResolvedValue({ rows: [] });
  unsubscribe.mockReset();
  Object.assign(window, {
    nestor: {
      activity: { feed, onChange: () => unsubscribe },
      jobs: { onChange: () => unsubscribe, onSearchStatus: () => unsubscribe },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("a stopped receipt check clears the running count during a progress burst", async () => {
  const { Feed } = await load();
  const onChange = vi.fn<typeof window.nestor.jobs.onChange>(() => unsubscribe);
  Object.assign(window.nestor.jobs, { onChange });
  feed.mockResolvedValueOnce({ running: 1 });
  render(<Feed />);
  await settle();
  const changed = onChange.mock.calls[0]![0];
  const change = { ids: [7], stages: [], searchId: null };
  changed({ ...change, cause: "application_progress" });
  expect(feed).toHaveBeenCalledTimes(1);
  feed.mockResolvedValueOnce({ running: 0 });
  changed({ ...change, cause: "application", deliveryChanged: true });
  await settle();
  expect(screen.getByTestId("feed").textContent).toBe('{"running":0}');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(feed).toHaveBeenCalledTimes(2);
});

test("a refresh due after the last user unmounts never reads", async () => {
  const { Feed, refreshActivityFeed } = await load();
  render(<Feed />);
  await settle();
  expect(feed).toHaveBeenCalledTimes(1);
  refreshActivityFeed();
  cleanup();
  expect(unsubscribe).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(feed).toHaveBeenCalledTimes(1);
  // With nobody using it, a refresh schedules nothing either.
  refreshActivityFeed();
  expect(vi.getTimerCount()).toBe(0);
});

test("a read still on its way when the last user unmounts is dropped", async () => {
  const { Feed } = await load();
  let answer!: (value: unknown) => void;
  feed.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  render(<Feed />);
  await settle();
  cleanup();
  answer({ rows: ["late"] });
  await vi.advanceTimersByTimeAsync(0);
  // Mounted again, it shows its own fresh read, never the dropped one.
  feed.mockReturnValueOnce(new Promise(() => undefined));
  render(<Feed />);
  await settle();
  expect(screen.getByTestId("feed").textContent).toBe("none");
  expect(feed).toHaveBeenCalledTimes(2);
});

test("Try again reads at once, and an older failed read cannot hide its answer", async () => {
  const { Feed, readActivityFeedNow, refreshActivityFeed } = await load();
  let fail!: (error: Error) => void;
  feed.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  render(<Feed />);
  await settle();
  refreshActivityFeed();
  feed.mockResolvedValueOnce({ rows: ["fresh"] });
  readActivityFeedNow();
  expect(feed).toHaveBeenCalledTimes(2);
  await settle();
  fail(new Error("database is locked"));
  await settle();
  expect(screen.getByTestId("feed").textContent).toContain("fresh");
  // The refresh waiting out its gap was folded into that read.
  await vi.advanceTimersByTimeAsync(5_000);
  expect(feed).toHaveBeenCalledTimes(2);
});

test("a change after a quiet gap reads at once, and a burst still reads once a second", async () => {
  const { Feed, refreshActivityFeed } = await load();
  render(<Feed />);
  await settle();
  expect(feed).toHaveBeenCalledTimes(1);
  // Within the gap after the first read: folded into one read when it ends.
  refreshActivityFeed();
  refreshActivityFeed();
  expect(feed).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(feed).toHaveBeenCalledTimes(2);
  // A quiet second later, the next change (an application finishing) reads
  // without waiting out another gap.
  await vi.advanceTimersByTimeAsync(1_500);
  refreshActivityFeed();
  expect(feed).toHaveBeenCalledTimes(3);
  // The burst behind it waits for the gap again.
  refreshActivityFeed();
  expect(feed).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(feed).toHaveBeenCalledTimes(4);
});
