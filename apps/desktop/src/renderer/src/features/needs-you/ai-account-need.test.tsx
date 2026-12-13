// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { AiAccountNeed, JobChange } from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";

import { AiAccountNeedItem } from "./ai-account-need";
import { AiServicePausedLine } from "./ai-service-paused-line";
import { useNeedsYouCount, useNeedsYouCounts } from "./use-needs-you-count";

// Synthetic: no real service or account.
const outOfCredit: AiAccountNeed = {
  id: "0123456789abcdef",
  provider: "https://model.example.test",
  reason: "funding",
  owner: "person",
  providerMessage:
    "Insufficient balance. Top up at https://model.example.test/console/account-test/billing?credits=1.",
  actionUrl:
    "https://model.example.test/console/account-test/billing?credits=1",
  since: "2026-11-27T03:45:31.000Z",
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "nestor");
});

function bridge(needs: AiAccountNeed[], other = 0) {
  const listeners = new Set<(change: JobChange) => void>();
  const aiAccount = {
    list: vi.fn(() => Promise.resolve(needs)),
    open: vi.fn(() => Promise.resolve(true)),
    check: vi.fn(() => Promise.resolve(true)),
  };
  const counts = {
    question: 1,
    sign_in: 0,
    captcha: 0,
    mfa: 0,
    other,
    saved: 0,
  };
  const run = vi.fn(() => Promise.resolve(counts));
  Object.assign(window, {
    nestor: {
      needsYou: {
        run,
        aiAccount,
      },
      jobs: {
        onChange: (listener: (change: JobChange) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  });
  return {
    aiAccount,
    counts,
    run,
    change: (cause: JobChange["cause"] = "ai_account") => {
      for (const listener of listeners)
        listener({ cause, stages: [], ids: [], searchId: null });
    },
  };
}

test("counts an open application handoff in the Needs you badge", async () => {
  const { counts, change, run } = bridge([], 1);
  let resolveOld!: (value: typeof counts) => void;
  const old = new Promise<typeof counts>((resolve) => {
    resolveOld = resolve;
  });
  run.mockReturnValueOnce(old);
  const { result } = renderHook(() => useNeedsYouCount());
  act(() => change("application"));
  await waitFor(() => expect(result.current).toBe(2));
  await act(async () => {
    resolveOld({ ...counts, other: 0 });
    await old;
  });
  await waitFor(() => expect(result.current).toBe(2));
});

test("the badge and All items share one read per burst and keep the last change", async () => {
  vi.useFakeTimers();
  const { counts, change, run } = bridge([]);
  const badge = renderHook(() => useNeedsYouCount());
  const items = renderHook(() => useNeedsYouCounts());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(run).toHaveBeenCalledOnce();
  expect(badge.result.current).toBe(1);

  let finish!: (value: typeof counts) => void;
  run.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => {
    for (let i = 0; i < 24; i++) {
      change("application");
      await vi.advanceTimersByTimeAsync(3.5);
    }
    await vi.advanceTimersByTimeAsync(150);
  });
  expect(run).toHaveBeenCalledTimes(2);
  await act(async () => {
    change("application");
    finish({ ...counts, question: 99 });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(badge.result.current).toBe(1);
  run.mockResolvedValue({ ...counts, question: 3 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
  expect(run).toHaveBeenCalledTimes(3);
  expect(badge.result.current).toBe(3);
  expect(items.result.current?.question).toBe(3);

  change("application");
  items.unmount();
  badge.unmount();
  await vi.advanceTimersByTimeAsync(200);
  expect(run).toHaveBeenCalledTimes(3);
});

test("names the top-up as the person's step, quotes the provider and opens its own link", async () => {
  const { aiAccount } = bridge([outOfCredit]);
  render(<AiAccountNeedItem need={outOfCredit} />);
  expect(
    screen.getByRole("heading", { name: "Top up your AI account" }),
  ).toBeTruthy();
  expect(screen.getByText(outOfCredit.providerMessage!)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open the top-up page" }));
  await waitFor(() =>
    expect(aiAccount.open).toHaveBeenCalledWith(outOfCredit.id),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "I've done it, check now" }),
  );
  await waitFor(() => expect(aiAccount.check).toHaveBeenCalledOnce());
  expect(await screen.findByRole("status")).toBeTruthy();
});

test("a key or access refusal says its own step and offers no link it was not given", () => {
  bridge([]);
  render(
    <AiAccountNeedItem
      need={{
        ...outOfCredit,
        reason: "authentication",
        providerMessage: "Invalid API key.",
        actionUrl: null,
      }}
    />,
  );
  expect(
    screen.getByRole("heading", {
      name: "Fix the API key for your AI account",
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open/u })).toBeNull();
});

test("offers Settings > AI navigation when onOpenSettings is provided", () => {
  bridge([]);
  const onOpenSettings = vi.fn();
  render(
    <AiAccountNeedItem need={outOfCredit} onOpenSettings={onOpenSettings} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Settings > AI" }));
  expect(onOpenSettings).toHaveBeenCalledOnce();
});

test("the Needs you badge counts the AI account step once, and drops it when it resolves", async () => {
  const needs = [outOfCredit];
  const { aiAccount, change } = bridge(needs);
  const { result } = renderHook(() => useNeedsYouCount());
  await waitFor(() => expect(result.current).toBe(2));
  aiAccount.list.mockResolvedValue([]);
  act(() => change());
  await waitFor(() => expect(result.current).toBe(1));
});

test("Nestor's bundled key is no Needs you step: the badge leaves it out and the app says its AI is paused", async () => {
  bridge([
    {
      ...outOfCredit,
      owner: "nestor",
      providerMessage: null,
      actionUrl: null,
    },
  ]);
  const { result } = renderHook(() => useNeedsYouCount());
  render(<AiServicePausedLine />);
  expect(
    await screen.findByText(
      "Nestor's AI service is paused. Your work continues by itself when it is back.",
    ),
  ).toBeTruthy();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(result.current).toBe(1);
});
