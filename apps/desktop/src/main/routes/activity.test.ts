import type { IpcMain } from "electron";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  ACTIVITY_CHANGED_CHANNEL,
  ACTIVITY_FEED_CHANNEL,
  JobSearchSettingsSchema,
  type ActivityFeed,
} from "@nestor/contracts";
import { createActivityControlStore, openJobStore } from "@nestor/db/job-store";
import { createActivityBridge } from "../../preload/activity";
import { registerActivityRoutes } from "./activity";

const mocks = vi.hoisted(() => ({
  aiAccessStatus: vi.fn(),
  getJobStore: vi.fn(),
  getCurrentJobSearchStatus: vi.fn(),
  broadcastToJobSubscribers: vi.fn(),
}));

vi.mock("@nestor/ai-providers/access-state", () => ({
  aiAccessStatus: mocks.aiAccessStatus,
}));
vi.mock("../services/job-store", () => ({ getJobStore: mocks.getJobStore }));
vi.mock("../services/job-commands", () => ({
  getCurrentJobSearchStatus: mocks.getCurrentJobSearchStatus,
  broadcastToJobSubscribers: mocks.broadcastToJobSubscribers,
}));

it("reads live access and search holds and forwards pause changes once through the Activity bridge", async () => {
  const store = openJobStore(":memory:");
  onTestFinished(() => store.close());
  mocks.getJobStore.mockReturnValue(store);
  const search = store.searches.start(JobSearchSettingsSchema.parse({}), 2);
  mocks.getCurrentJobSearchStatus.mockReturnValue({
    search,
    parked: { owner: "nestor" },
  });
  mocks.aiAccessStatus.mockReturnValue("blocked");
  const handle = vi.fn();
  registerActivityRoutes({ handle } as unknown as IpcMain);
  expect(handle).toHaveBeenCalledWith(
    ACTIVITY_FEED_CHANNEL,
    expect.any(Function),
  );
  const read = handle.mock.calls[0]![1] as () => ActivityFeed;
  const listeners = new Set<() => void>();
  const bridge = createActivityBridge({
    invoke: () => Promise.resolve(read()),
    on: (channel, listener) => {
      expect(channel).toBe(ACTIVITY_CHANGED_CHANNEL);
      listeners.add(listener);
    },
    removeListener: (_channel, listener) => listeners.delete(listener),
  });
  mocks.broadcastToJobSubscribers.mockImplementation((channel: string) => {
    if (channel === ACTIVITY_CHANGED_CHANNEL)
      for (const listener of listeners) listener();
  });
  const refresh = vi.fn();
  const unsubscribe = bridge.onChange(refresh);
  expect(await bridge.feed()).toMatchObject({
    running: 0,
    aiAccessPaused: true,
    searches: [{ id: search.id, aiAccessPaused: true }],
  });
  mocks.getCurrentJobSearchStatus.mockReturnValue({ search, parked: null });
  mocks.aiAccessStatus.mockReturnValue("available");
  const recovered = await bridge.feed();
  expect(recovered.running).toBe(1);
  expect(recovered.aiAccessPaused).toBeUndefined();
  expect(recovered.searches[0]?.aiAccessPaused).toBeUndefined();
  const control = createActivityControlStore(store);
  control.save({ paused: true, pausedAt: null, reason: null });
  expect((await bridge.feed()).applyPaused).toBe(true);
  expect(refresh).toHaveBeenCalledOnce();
  unsubscribe();
  control.save({ paused: false, pausedAt: null, reason: null });
  expect(refresh).toHaveBeenCalledOnce();
});
