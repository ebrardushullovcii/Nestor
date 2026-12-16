import { expect, test, vi } from "vitest";
import { NeedsYouTaskSchema } from "@nestor/contracts";
import { createSourceHandoffs } from "./source-handoffs";
import type { EmbeddedBrowser } from "../browser/embedded-browser";

test("a source's task owns its handoff tab until recovery, cancellation or deletion", async () => {
  const task = NeedsYouTaskSchema.parse({
    id: 12,
    kind: "sign_in",
    key: "source-access:4",
    scope: {},
    prompt: "Sign in",
    input: "text",
    options: [],
    openedAt: new Date().toISOString(),
    source: { id: 4, label: "Synthetic", url: "https://synthetic.test/jobs" },
  });
  let current: typeof task | null = task;
  let live: string | null = null;
  const browser = {
    reopenParkedTab: vi.fn<EmbeddedBrowser["reopenParkedTab"]>((_url, id) => {
      live = id ?? "opened";
      return live;
    }),
    sourceHandoffTab: () => live,
    requestAttention: vi.fn(),
    noteSourceAccess: vi.fn(),
    isTabParked: () => live !== null,
    closeParkedTab: vi.fn(() => {
      live = null;
    }),
  };
  const handoffs = createSourceHandoffs({ browser, task: () => current });
  await handoffs.open(task);
  await handoffs.open(task);
  expect(browser.reopenParkedTab.mock.calls[0]?.[2].handoff).toEqual({
    id: task.id,
    source: true,
  });
  expect(browser.reopenParkedTab.mock.calls.map((call) => call[1])).toEqual([
    "source-handoff-12-4",
    "source-handoff-12-4",
  ]);
  handoffs.reconcile();
  expect(browser.closeParkedTab).not.toHaveBeenCalled();
  current = null;
  handoffs.reconcile();
  expect(browser.closeParkedTab).toHaveBeenCalledExactlyOnceWith(
    "source-handoff-12-4",
  );
  current = task;
  await handoffs.open(task);
  current = {
    ...task,
    source: { ...task.source!, url: "https://synthetic.test/new" },
  };
  handoffs.reconcile();
  expect(browser.closeParkedTab).toHaveBeenCalledTimes(2);
  expect(handoffs.open(task)).toBe(false);
  expect(browser.reopenParkedTab).toHaveBeenCalledTimes(3);
});

test.each(["captcha", "sign_in"])(
  "opens and continues a %s task in its own Chrome search tab",
  async (kind) => {
    const task = NeedsYouTaskSchema.parse({
      id: 14,
      kind,
      key: "source-access:6",
      scope: {},
      prompt: "Verify",
      input: "text",
      options: [],
      openedAt: new Date().toISOString(),
      source: { id: 6, label: "Example", url: "https://example.test/jobs" },
    });
    let current: typeof task | null = task;
    const browser = {
      reopenParkedTab: vi.fn(),
      sourceHandoffTab: () => null,
      requestAttention: vi.fn(),
      noteSourceAccess: vi.fn(),
      isTabParked: () => false,
      closeParkedTab: vi.fn(),
    };
    const handoffs = createSourceHandoffs({ browser, task: () => current });
    const retry = vi.fn().mockResolvedValue(undefined);
    const focus = vi.fn().mockResolvedValue(true);
    const release = vi.fn().mockResolvedValue(undefined);
    const onContinue = vi.fn();
    const runAgentDiscovery = vi.fn().mockResolvedValue({
      agentMetadata: {
        accessBlockerReason:
          kind === "captcha" ? "site_protection" : "auth_required",
        parkedTab: { tabId: "owned-page", url: task.source!.url },
      },
    });
    const runtime = handoffs.forSearch(
      {
        discoveryTabs: {
          has: (id: string) => id === "owned-page",
          focus,
          release,
          onContinue,
        },
        runAgentDiscovery,
      } as unknown as Parameters<typeof handoffs.forSearch>[0],
      retry,
    );
    const controller = new AbortController();
    const options = {
      searchRequest: { sourceIds: ["6"] },
      signal: controller.signal,
    } as Parameters<NonNullable<typeof runtime.runAgentDiscovery>>[1];
    await runtime.runAgentDiscovery!("target_site", options);
    handoffs.onSourceAccessRequested(
      6,
      task.id,
      controller.signal,
      task.source!.url,
    );
    controller.abort();
    expect(release).not.toHaveBeenCalled();
    expect(await handoffs.open(task)).toBe(true);
    expect(focus).toHaveBeenCalledWith("owned-page");
    expect(browser.reopenParkedTab).not.toHaveBeenCalled();
    expect(browser.requestAttention).not.toHaveBeenCalled();
    const resume = onContinue.mock.calls[0]![1] as () => Promise<void>;
    await resume();
    expect(retry).toHaveBeenCalledExactlyOnceWith(6);
    await runtime.runAgentDiscovery!("target_site", {
      ...options,
      signal: new AbortController().signal,
    });
    expect(runAgentDiscovery.mock.calls[1]![1]).toMatchObject({
      resumeDiscoveryTabId: "owned-page",
    });
    current = null;
    handoffs.reconcile();
    expect(release).toHaveBeenCalledExactlyOnceWith("owned-page");
    await resume();
    expect(retry).toHaveBeenCalledOnce();
  },
);
