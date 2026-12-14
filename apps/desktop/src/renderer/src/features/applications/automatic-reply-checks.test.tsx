// @vitest-environment jsdom

import type { JobChange, ReplyCheckSchedule } from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AutomaticReplyChecks } from "./automatic-reply-checks";

const off: ReplyCheckSchedule = {
  enabled: false,
  checking: false,
  paused: false,
  browserClosed: false,
  lastCheckedAt: null,
  lastFailedAt: null,
  nextCheckAt: null,
};

function setup() {
  const request = vi
    .fn<(value?: { enabled: boolean }) => Promise<ReplyCheckSchedule>>()
    .mockResolvedValue(off);
  const stop = vi.fn();
  let notify!: (change: Pick<JobChange, "cause">) => void;
  vi.stubGlobal("nestor", {
    tracker: { replySchedule: request },
    jobs: {
      onChange: (callback: typeof notify) => {
        notify = callback;
        return stop;
      },
    },
  });
  const ui = render(<AutomaticReplyChecks />);
  const toggle = screen.getByRole("switch", {
    name: "Check replies automatically",
  });
  const refresh = (state: ReplyCheckSchedule) => {
    request.mockResolvedValue(state);
    return act(async () => {
      notify({ cause: "tracker" });
      await Promise.resolve();
    });
  };
  return { ...ui, request, stop, toggle, refresh };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("reads without opting in, shows when tracking will run, and lets the person stop a check", async () => {
  const { toggle, request, refresh, stop, unmount } = setup();
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  expect(request.mock.calls).toEqual([[]]);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(/signed-in mailbox every 6 hours/)).toBeTruthy();
  const enabled = { ...off, enabled: true, checking: true };
  request.mockResolvedValue(enabled);
  fireEvent.click(toggle);
  await screen.findByText("Checking for replies…");
  expect(request).toHaveBeenLastCalledWith({ enabled: true });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await refresh({ ...enabled, checking: false, paused: true });
  expect(screen.getByText(/resume work on Home/)).toBeTruthy();
  await refresh({ ...enabled, checking: false, browserClosed: true });
  expect(screen.getByText(/closed the browser/)).toBeTruthy();
  const nextCheckAt = Date.now() + 50000;
  await refresh({
    ...enabled,
    checking: false,
    lastCheckedAt: Date.now(),
    nextCheckAt,
  });
  expect(screen.getByText(/Last checked .*Next check/)).toBeTruthy();
  await refresh({
    ...enabled,
    checking: false,
    lastFailedAt: Date.now(),
    nextCheckAt,
  });
  expect(screen.getByText(/Couldn’t finish/)).toBeTruthy();
  await refresh(enabled);
  request.mockResolvedValue(off);
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  expect(request).toHaveBeenLastCalledWith({ enabled: false });
  unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});

it("does not imply a failed save enabled mailbox access", async () => {
  const { toggle, request } = setup();
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  request.mockRejectedValueOnce(new Error("unavailable"));
  fireEvent.click(toggle);
  await screen.findByRole("alert");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(request.mock.calls).toEqual([[], [{ enabled: true }], []]);
});
