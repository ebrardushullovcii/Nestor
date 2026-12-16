// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import {
  JobFinderWindowCloseGuard,
  getJobFinderWindowCloseConfirmation,
} from "@renderer/pages/job-finder-window-close-guard";
import { UNSAVED_CHANGES_SAVE_FAILED } from "@renderer/pages/job-finder-unsaved-changes-dialog";
import { ProfileLeaveGuard } from "./profile-leave-guard";

// The data router builds a fetch Request for each navigation, and jsdom's
// AbortSignal fails Node's brand check inside it; React Router reads only
// the url, method and signal.
class NavigationRequestStub {
  method: string;
  signal: unknown;
  url: string;
  constructor(
    input: string | URL,
    init?: { method?: string; signal?: unknown },
  ) {
    this.url = String(input);
    this.method = (init?.method ?? "GET").toUpperCase();
    this.signal = init?.signal ?? null;
  }
}
beforeAll(() => vi.stubGlobal("Request", NavigationRequestStub));
afterAll(() => vi.unstubAllGlobals());
afterEach(cleanup);

function renderGuard(
  dirty: boolean,
  onSave?: () => Promise<boolean>,
  onDiscard?: () => void,
) {
  Object.assign(window, {
    nestor: { window: { setCloseGuardState: vi.fn(() => Promise.resolve()) } },
  });
  const router = createMemoryRouter(
    [
      {
        path: "/job-finder/profile",
        element: (
          <ProfileLeaveGuard
            dirty={dirty}
            saving={null}
            {...(onSave ? { onSave } : {})}
            {...(onDiscard ? { onDiscard } : {})}
          />
        ),
      },
      { path: "*", element: <p>Elsewhere</p> },
    ],
    { initialEntries: ["/job-finder/profile?section=basics"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

test("unsaved edits ask before leaving, and Stay keeps the screen", async () => {
  const router = renderGuard(true);
  expect(getJobFinderWindowCloseConfirmation()?.reasons).toEqual([
    "Unsaved profile or setup changes",
  ]);
  await act(() => router.navigate("/job-finder/home"));
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Stay/u }));
  expect(router.state.location.pathname).toBe("/job-finder/profile");
});

test("the dialog offers Save, Discard and Stay in plain words", async () => {
  const router = renderGuard(true);
  await act(() => router.navigate("/job-finder/home"));
  const dialog = screen.getByRole("dialog");
  expect(
    [...dialog.querySelectorAll("button")].map((button) => button.textContent),
  ).toEqual(["Stay on this page", "Discard and leave", "Save and leave"]);
  expect(dialog.textContent).toContain(
    "Save your changes before you go, or discard them.",
  );
});

test("Save saves the edits, then goes on", async () => {
  const onSave = vi.fn(() => Promise.resolve(true));
  const router = renderGuard(true, onSave);
  await act(() => router.navigate("/job-finder/home"));
  fireEvent.click(screen.getByRole("button", { name: "Save and leave" }));
  expect(await screen.findByText("Elsewhere")).toBeTruthy();
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a Save that fails stays, says so, and keeps Discard and Stay", async () => {
  const onSave = vi.fn(() => Promise.resolve(false));
  const router = renderGuard(true, onSave);
  await act(() => router.navigate("/job-finder/home"));
  fireEvent.click(screen.getByRole("button", { name: "Save and leave" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    UNSAVED_CHANGES_SAVE_FAILED,
  );
  expect(router.state.location.pathname).toBe("/job-finder/profile");
  fireEvent.click(screen.getByRole("button", { name: /Stay/u }));
  expect(router.state.location.pathname).toBe("/job-finder/profile");
  expect(screen.queryByText("Elsewhere")).toBeNull();
});

/**
 * A screen whose Save retry clears its shown error (so it briefly reports
 * nothing unsaved), then is refused; the error shows again only afterwards.
 */
function RetryThatFails(props: {
  onRefuse: (refuse: () => void, showError: () => void) => void;
}) {
  const [dirty, setDirty] = useState(true);
  return (
    <ProfileLeaveGuard
      dirty={dirty}
      saving={null}
      onSave={() => {
        setDirty(false);
        return new Promise<boolean>((resolve) =>
          props.onRefuse(
            () => resolve(false),
            () => setDirty(true),
          ),
        );
      }}
    />
  );
}

test("Save and leave stays on the dialog when the retry fails, even while nothing was reported unsaved", async () => {
  Object.assign(window, {
    nestor: { window: { setCloseGuardState: vi.fn(() => Promise.resolve()) } },
  });
  let refuse: () => void = () => undefined;
  const router = createMemoryRouter(
    [
      {
        path: "/job-finder/profile",
        element: (
          <RetryThatFails
            onRefuse={(next) => {
              refuse = next;
            }}
          />
        ),
      },
      { path: "*", element: <p>Elsewhere</p> },
    ],
    { initialEntries: ["/job-finder/profile"] },
  );
  render(<RouterProvider router={router} />);
  await act(() => router.navigate("/job-finder/home"));
  fireEvent.click(screen.getByRole("button", { name: "Save and leave" }));
  await act(async () => {
    await Promise.resolve();
  });
  // Mid-save, nothing is reported unsaved; the navigation still waits.
  expect(router.state.location.pathname).toBe("/job-finder/profile");
  expect(screen.queryByText("Elsewhere")).toBeNull();
  await act(async () => {
    refuse();
    await Promise.resolve();
  });
  expect((await screen.findByRole("alert")).textContent).toBe(
    UNSAVED_CHANGES_SAVE_FAILED,
  );
  expect(router.state.location.pathname).toBe("/job-finder/profile");
  expect(screen.queryByText("Elsewhere")).toBeNull();
});

test("Save and close stays on the dialog when the retry fails, and the window stays protected", async () => {
  const listeners = new Set<(request: { requestId: string }) => void>();
  const resolutions: { requestId: string; decision: string }[] = [];
  const guardStates: { blocked: boolean }[] = [];
  Object.assign(window, {
    nestor: {
      window: {
        setCloseGuardState: (input: { blocked: boolean }) => {
          guardStates.push(input);
          return Promise.resolve({ ok: true });
        },
        resolveCloseRequest: (input: {
          requestId: string;
          decision: string;
        }) => {
          resolutions.push(input);
          return Promise.resolve({ ok: true });
        },
        onCloseRequest: (
          listener: (request: { requestId: string }) => void,
        ) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  });
  let refuse: () => void = () => undefined;
  let showError: () => void = () => undefined;
  const router = createMemoryRouter(
    [
      {
        path: "/job-finder/profile",
        element: (
          <>
            <RetryThatFails
              onRefuse={(next, error) => {
                refuse = next;
                showError = error;
              }}
            />
            <JobFinderWindowCloseGuard />
          </>
        ),
      },
    ],
    { initialEntries: ["/job-finder/profile"] },
  );
  render(<RouterProvider router={router} />);
  act(() => {
    for (const listener of listeners) listener({ requestId: "close-retry" });
  });
  await screen.findByRole("dialog");
  const sentBefore = guardStates.length;
  fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(getJobFinderWindowCloseConfirmation()).toBeNull();
  await act(async () => {
    refuse();
    await Promise.resolve();
  });
  expect((await screen.findByRole("alert")).textContent).toBe(
    UNSAVED_CHANGES_SAVE_FAILED,
  );
  expect(resolutions).toEqual([]);
  expect(guardStates.slice(sentBefore)).not.toContainEqual({ blocked: false });
  act(() => showError());
  fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
  await waitFor(() =>
    expect(resolutions).toEqual([
      { requestId: "close-retry", decision: "cancel" },
    ]),
  );
});

test("closing the window offers the same Save, and closes once saved", async () => {
  const onSave = vi.fn(() => Promise.resolve(true));
  const listeners = new Set<(request: { requestId: string }) => void>();
  const resolutions: { requestId: string; decision: string }[] = [];
  Object.assign(window, {
    nestor: {
      window: {
        setCloseGuardState: vi.fn(() => Promise.resolve()),
        resolveCloseRequest: (input: {
          requestId: string;
          decision: string;
        }) => {
          resolutions.push(input);
          return Promise.resolve({ ok: true });
        },
        onCloseRequest: (
          listener: (request: { requestId: string }) => void,
        ) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  });
  const router = createMemoryRouter(
    [
      {
        path: "/job-finder/profile",
        element: (
          <>
            <ProfileLeaveGuard dirty saving={null} onSave={onSave} />
            <JobFinderWindowCloseGuard />
          </>
        ),
      },
    ],
    { initialEntries: ["/job-finder/profile"] },
  );
  render(<RouterProvider router={router} />);
  act(() => {
    for (const listener of listeners) listener({ requestId: "close-1" });
  });
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Close Nestor?");
  fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
  await waitFor(() =>
    expect(resolutions).toEqual([
      { requestId: "close-1", decision: "proceed" },
    ]),
  );
  expect(onSave).toHaveBeenCalledTimes(1);
});

test("Discard goes on without saving; a tab change never asks", async () => {
  const onSave = vi.fn(() => Promise.resolve(true));
  const onDiscard = vi.fn();
  const router = renderGuard(true, onSave, onDiscard);
  await act(() => router.navigate("/job-finder/profile?section=experience"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(() => router.navigate("/job-finder/home"));
  fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
  expect(onSave).not.toHaveBeenCalled();
  expect(onDiscard).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("Elsewhere")).toBeTruthy();
  expect(getJobFinderWindowCloseConfirmation()).toBeNull();
});

test("nothing unsaved never asks", async () => {
  const router = renderGuard(false);
  await act(() => router.navigate("/job-finder/home"));
  expect(screen.getByText("Elsewhere")).toBeTruthy();
});

test("a navigation asked about during a save goes on once the save ends", async () => {
  Object.assign(window, {
    nestor: { window: { setCloseGuardState: vi.fn(() => Promise.resolve()) } },
  });
  function Saving() {
    const [saving, setSaving] = useState<string | null>("Profile");
    return (
      <>
        <ProfileLeaveGuard dirty={false} saving={saving} />
        <button type="button" onClick={() => setSaving(null)}>
          Save done
        </button>
      </>
    );
  }
  const router = createMemoryRouter(
    [
      { path: "/job-finder/profile", element: <Saving /> },
      { path: "*", element: <p>Elsewhere</p> },
    ],
    { initialEntries: ["/job-finder/profile"] },
  );
  render(<RouterProvider router={router} />);
  await act(() => router.navigate("/job-finder/home"));
  expect(screen.getByRole("dialog").textContent).toContain(
    "Profile is still saving",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save done" }));
  expect(await screen.findByText("Elsewhere")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Save during a save waits for it to land, then goes on", async () => {
  Object.assign(window, {
    nestor: { window: { setCloseGuardState: vi.fn(() => Promise.resolve()) } },
  });
  const onSave = vi.fn(() => Promise.resolve(true));
  let finish = () => undefined as void;
  function Saving() {
    const [saving, setSaving] = useState<string | null>("Profile");
    finish = () => setSaving(null);
    return <ProfileLeaveGuard dirty saving={saving} onSave={onSave} />;
  }
  const router = createMemoryRouter(
    [
      { path: "/job-finder/profile", element: <Saving /> },
      { path: "*", element: <p>Elsewhere</p> },
    ],
    { initialEntries: ["/job-finder/profile"] },
  );
  render(<RouterProvider router={router} />);
  await act(() => router.navigate("/job-finder/home"));
  fireEvent.click(screen.getByRole("button", { name: "Save and leave" }));
  expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
  act(() => finish());
  expect(await screen.findByText("Elsewhere")).toBeTruthy();
  expect(onSave).toHaveBeenCalledTimes(1);
});
