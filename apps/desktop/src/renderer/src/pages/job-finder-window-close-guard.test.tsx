// @vitest-environment jsdom

import { StrictMode, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  JobFinderWindowCloseGuard,
  applyJobFinderWindowCloseGuard,
  getJobFinderWindowCloseConfirmation,
  resetJobFinderWindowCloseGuardForTests,
  setPendingCloseSave,
} from "./job-finder-window-close-guard";
import {
  JobFinderUnsavedChangesDialog,
  UNSAVED_CHANGES_SAVE_FAILED,
} from "./job-finder-unsaved-changes-dialog";
import { resetJobFinderOverlaysForTests } from "../features/job-finder/lib/job-finder-overlay-ownership";

type CloseResolution = {
  requestId: string;
  decision: "proceed" | "cancel";
};

interface CloseBridgeMock {
  resolutions: CloseResolution[];
  guardStates: Array<{ blocked: boolean }>;
  emitCloseRequest(requestId: string): void;
  subscriberCount(): number;
}

function installCloseBridgeMock(): CloseBridgeMock {
  const listeners = new Set<(request: { requestId: string }) => void>();
  const resolutions: CloseResolution[] = [];
  const guardStates: Array<{ blocked: boolean }> = [];

  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      ping: vi.fn(() => Promise.reject(new Error("unused in these tests"))),
      jobs: {
        run: vi.fn(() => new Promise(() => undefined)),
        onChange: () => () => undefined,
      },
      home: { summary: () => new Promise(() => undefined) },
      jobFinder: {},
      window: {
        setCloseGuardState: (input: { blocked: boolean }) => {
          guardStates.push(input);
          return Promise.resolve({ ok: true as const });
        },
        resolveCloseRequest: (input: CloseResolution) => {
          resolutions.push(input);
          return Promise.resolve({ ok: true as const });
        },
        onCloseRequest: (
          listener: (request: { requestId: string }) => void,
        ) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
    },
  });

  return {
    resolutions,
    guardStates,
    emitCloseRequest(requestId: string) {
      // Main keeps one close request outstanding over this channel.
      for (const listener of [...listeners]) {
        listener({ requestId });
      }
    },
    subscriberCount: () => listeners.size,
  };
}

// The data router constructs a real fetch Request for navigation; jsdom's
// AbortSignal fails Node's brand check inside Request, so hand React Router
// the tiny stubbed surface it reads (same approach as the navigation-guard
// suite).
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

beforeAll(() => {
  vi.stubGlobal("Request", NavigationRequestStub);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  // The module-level mirror persists across tests; drop it without a bridge
  // present so every test starts from an unprotected session.
  Reflect.deleteProperty(window, "nestor");
  resetJobFinderWindowCloseGuardForTests();
  resetJobFinderOverlaysForTests();
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "nestor");
  resetJobFinderOverlaysForTests();
});

describe("JobFinderWindowCloseGuard subscription lifecycle", () => {
  it("subscribes once on mount and unsubscribes on unmount", () => {
    const bridge = installCloseBridgeMock();

    const view = render(<JobFinderWindowCloseGuard />);
    expect(bridge.subscriberCount()).toBe(1);

    view.unmount();
    expect(bridge.subscriberCount()).toBe(0);
  });

  it("keeps exactly one answering subscription under StrictMode", () => {
    const bridge = installCloseBridgeMock();

    render(
      <StrictMode>
        <JobFinderWindowCloseGuard />
      </StrictMode>,
    );

    act(() => {
      bridge.emitCloseRequest("req_strict");
    });

    // Two live listeners would each answer the same request.
    expect(bridge.resolutions).toEqual([
      { requestId: "req_strict", decision: "proceed" },
    ]);
  });
});

describe("JobFinderWindowCloseGuard decisions", () => {
  it("saves an edit typed a moment ago, then closes without asking", async () => {
    const bridge = installCloseBridgeMock();
    const key = Symbol("pending");
    let finishSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSave = resolve;
        }),
    );
    setPendingCloseSave(key, save);
    // No guard yet: nothing could answer a close, so nothing is held.
    expect(bridge.guardStates).toEqual([]);

    render(<JobFinderWindowCloseGuard />);
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: true });
    act(() => {
      bridge.emitCloseRequest("req_pending");
    });

    expect(save).toHaveBeenCalledTimes(1);
    // The close waits for the save; protection is not dropped meanwhile.
    act(() => setPendingCloseSave(key, null));
    expect(bridge.resolutions).toEqual([]);
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: true });

    await act(async () => {
      finishSave(true);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_pending", decision: "proceed" },
      ]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks only when the pending edit could not be saved", async () => {
    const bridge = installCloseBridgeMock();
    const key = Symbol("pending");
    setPendingCloseSave(key, () => Promise.resolve(false));

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_failed_save");
    });

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(
      screen.getByText("Your latest resume edits could not be saved"),
    ).toBeTruthy();
    expect(bridge.resolutions).toEqual([]);
    setPendingCloseSave(key, null);
  });

  it("auto-proceeds a clean close without showing any dialog", async () => {
    const bridge = installCloseBridgeMock();
    expect(getJobFinderWindowCloseConfirmation()).toBeNull();

    render(<JobFinderWindowCloseGuard />);

    act(() => {
      bridge.emitCloseRequest("req_clean");
    });

    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_clean", decision: "proceed" },
      ]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("parks a dirty close behind the branded dialog and cancels exactly once", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard({
      title: "Leave this page?",
      description: "Your unsaved changes will be lost.",
      reasons: ["Unsaved resume edits"],
    });

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_dirty");
    });

    const dialog = await screen.findByRole("dialog", {
      name: /close nestor\?/i,
    });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByText("Unsaved resume edits").textContent).toBe(
      "Unsaved resume edits",
    );
    expect(bridge.resolutions).toEqual([]);

    // A double click on the same control must not resolve the request twice.
    const stayButton = screen.getByRole("button", {
      name: "Stay on this page",
    });
    fireEvent.click(stayButton);
    fireEvent.click(stayButton);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(bridge.resolutions).toEqual([
      { requestId: "req_dirty", decision: "cancel" },
    ]);
  });

  it("proceeds exactly once when the user discards drafts", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard({
      title: "Leave this page?",
      description: "Your unsaved changes will be lost.",
      reasons: ["Unsaved resume edits"],
    });

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_leave");
    });
    await screen.findByRole("dialog", { name: /close nestor\?/i });

    const leaveButton = screen.getByRole("button", {
      name: "Discard and close",
    });
    fireEvent.click(leaveButton);
    fireEvent.click(leaveButton);

    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_leave", decision: "proceed" },
      ]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers Save, Discard and Stay; Save saves everything, then closes", async () => {
    const bridge = installCloseBridgeMock();
    const pendingKey = Symbol("pending");
    const order: string[] = [];
    // A resume edit whose autosave failed once, and a dirty Profile.
    let pendingSaved = false;
    setPendingCloseSave(pendingKey, () => {
      order.push("pending");
      const saved = pendingSaved;
      pendingSaved = true;
      return Promise.resolve(saved);
    });
    const profileSave = vi.fn(() => {
      order.push("profile");
      return Promise.resolve(true);
    });
    applyJobFinderWindowCloseGuard(
      {
        title: "Leave this page?",
        description: "Save your changes before you go, or discard them.",
        reasons: ["Unsaved profile or setup changes"],
      },
      profileSave,
    );

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_save");
    });
    const dialog = await screen.findByRole("dialog", {
      name: /close nestor\?/i,
    });
    expect(
      [...dialog.querySelectorAll("button")].map(
        (button) => button.textContent,
      ),
    ).toEqual(["Stay on this page", "Discard and close", "Save and close"]);
    expect(dialog.textContent).toContain(
      "Save your changes before Nestor closes, or discard them.",
    );
    order.length = 0;

    fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_save", decision: "proceed" },
      ]);
    });
    expect(order).toEqual(["pending", "profile"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    setPendingCloseSave(pendingKey, null);
  });

  it("keeps the window open and says so when Save could not save", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard(
      {
        title: "Leave this page?",
        description: "Save your changes before you go, or discard them.",
        reasons: ["Unsaved profile or setup changes"],
      },
      () => Promise.resolve(false),
    );

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_save_failed");
    });
    await screen.findByRole("dialog", { name: /close nestor\?/i });
    fireEvent.click(screen.getByRole("button", { name: "Save and close" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      UNSAVED_CHANGES_SAVE_FAILED,
    );
    expect(bridge.resolutions).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_save_failed", decision: "cancel" },
      ]);
    });
  });

  it("keeps the window protected after a Save that fails, even when the screen briefly reported nothing unsaved", async () => {
    const bridge = installCloseBridgeMock();
    const confirmation = {
      title: "Leave this page?",
      description: "Save your changes before you go, or discard them.",
      reasons: ["Unsaved profile or setup changes"],
    };
    let refuse: () => void = () => undefined;
    applyJobFinderWindowCloseGuard(
      confirmation,
      () =>
        new Promise<boolean>((resolve) => {
          // The retry clears the shown error first: nothing is reported
          // unsaved until it is refused.
          applyJobFinderWindowCloseGuard(null);
          // Refused before the screen reports its error again.
          refuse = () => resolve(false);
        }),
    );

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_retry_failed");
    });
    await screen.findByRole("dialog", { name: /close nestor\?/i });
    const sentBefore = bridge.guardStates.length;
    fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(bridge.guardStates.slice(sentBefore)).toEqual([]);

    await act(async () => {
      refuse();
      await Promise.resolve();
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      UNSAVED_CHANGES_SAVE_FAILED,
    );
    expect(bridge.resolutions).toEqual([]);
    expect(bridge.guardStates.slice(sentBefore)).not.toContainEqual({
      blocked: false,
    });
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: true });
    act(() => applyJobFinderWindowCloseGuard(confirmation));
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_retry_failed", decision: "cancel" },
      ]);
    });
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: true });
  });

  it("releases main when the guard unmounts with edits pending, and ignores a save that settles afterwards", async () => {
    const bridge = installCloseBridgeMock();
    const key = Symbol("pending");
    let finishSave: (saved: boolean) => void = () => undefined;
    setPendingCloseSave(
      key,
      () =>
        new Promise<boolean>((resolve) => {
          finishSave = resolve;
        }),
    );

    const view = render(<JobFinderWindowCloseGuard />);
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: true });
    act(() => {
      bridge.emitCloseRequest("req_switch_module");
    });

    // Another module replaces Job Finder while the close is saving.
    view.unmount();
    expect(bridge.resolutions).toEqual([
      { requestId: "req_switch_module", decision: "cancel" },
    ]);
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: false });

    const sentBefore = bridge.guardStates.length;
    await act(async () => {
      finishSave(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(bridge.resolutions).toHaveLength(1);
    expect(bridge.guardStates.slice(sentBefore)).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Still registered, but with no guard mounted main is never held.
    act(() =>
      setPendingCloseSave(Symbol("another"), () => Promise.resolve(true)),
    );
    expect(bridge.guardStates.slice(sentBefore)).toEqual([]);
    setPendingCloseSave(key, null);
  });

  it("ignores a duplicate request while one decision is held", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard({
      title: "Leave this page?",
      description: "Your unsaved changes will be lost.",
      reasons: ["Unsaved resume edits"],
    });

    render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_first");
    });
    await screen.findByRole("dialog", { name: /close nestor\?/i });

    act(() => {
      bridge.emitCloseRequest("req_second");
    });

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));

    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_first", decision: "cancel" },
      ]);
    });
  });

  it("releases a held request as cancelled when the responder unmounts", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard({
      title: "Leave this page?",
      description: "Your unsaved changes will be lost.",
      reasons: ["Unsaved resume edits"],
    });

    const view = render(<JobFinderWindowCloseGuard />);
    act(() => {
      bridge.emitCloseRequest("req_unmount");
    });
    await screen.findByRole("dialog", { name: /close nestor\?/i });

    view.unmount();

    expect(bridge.resolutions).toEqual([
      { requestId: "req_unmount", decision: "cancel" },
    ]);
  });
});

describe("JobFinderWindowCloseGuard under an active overlay", () => {
  let lowerResolveCount = 0;

  // Simulates the parked resume-studio action dialog: a real branded dialog
  // that owns one LIFO overlay entry until it is resolved. The dialog sits in
  // a stable slot (present/null) so closing it never remounts the responder
  // beside it — exactly how the real page keeps the guard mounted.
  function OverlayScenarioHarness() {
    const [lowerOpen, setLowerOpen] = useState(true);

    return (
      <>
        {lowerOpen ? (
          <JobFinderUnsavedChangesDialog
            confirmation={{
              title: "Leave this page?",
              description: "Your unsaved changes will be lost.",
              reasons: ["Unsaved profile or setup changes"],
            }}
            onLeaveWithoutSaving={() => {
              lowerResolveCount += 1;
              setLowerOpen(false);
            }}
            onSave={() => Promise.resolve(false)}
            onStay={() => {
              lowerResolveCount += 1;
              setLowerOpen(false);
            }}
          />
        ) : null}
        <JobFinderWindowCloseGuard />
      </>
    );
  }

  beforeEach(() => {
    lowerResolveCount = 0;
  });

  it("defers a blocked close while another dialog owns the stack, then promotes it", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard({
      title: "Leave this page?",
      description: "Your unsaved changes will be lost.",
      reasons: ["Unsaved resume edits"],
    });

    render(<OverlayScenarioHarness />);
    await screen.findByRole("dialog", { name: /leave this page\?/i });

    // The parked resume-studio action dialog owns the LIFO stack: the close
    // request waits instead of stacking a second question over it.
    act(() => {
      bridge.emitCloseRequest("req_deferred");
    });

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(bridge.resolutions).toEqual([]);

    // Escape belongs to the topmost (pre-existing) dialog only.
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(lowerResolveCount).toBe(1);
    });
    expect(bridge.resolutions).toEqual([]);

    // With the stack settled and the draft still unsaved, the held request
    // is promoted into the single visible dialog.
    const closeDialog = await screen.findByRole("dialog", {
      name: /close nestor\?/i,
    });
    expect(closeDialog.getAttribute("aria-modal")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Discard and close" }));
    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_deferred", decision: "proceed" },
      ]);
    });
  });

  it("asks after the overlay closes when the edits it tried to save could not be saved", async () => {
    const bridge = installCloseBridgeMock();
    const key = Symbol("pending");
    const save = vi.fn(() => Promise.resolve(false));
    setPendingCloseSave(key, save);

    render(<OverlayScenarioHarness />);
    await screen.findByRole("dialog", { name: /leave this page\?/i });

    // The resume edit's save fails while another dialog owns the stack;
    // nothing else is mirrored, so only the failed save says what is unsaved.
    await act(async () => {
      bridge.emitCloseRequest("req_deferred_failed");
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(getJobFinderWindowCloseConfirmation()).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(lowerResolveCount).toBe(1);
    });

    const closeDialog = await screen.findByRole("dialog", {
      name: /close nestor\?/i,
    });
    expect(closeDialog.textContent).toContain(
      "Your latest resume edits could not be saved",
    );
    expect(bridge.resolutions).toEqual([]);
    expect(bridge.guardStates.at(-1)).toEqual({ blocked: true });

    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_deferred_failed", decision: "cancel" },
      ]);
    });
    setPendingCloseSave(key, null);
  });

  it("answers a deferred close when the work was saved while waiting", async () => {
    const bridge = installCloseBridgeMock();
    applyJobFinderWindowCloseGuard({
      title: "Leave this page?",
      description: "Your unsaved changes will be lost.",
      reasons: ["Unsaved resume edits"],
    });

    render(<OverlayScenarioHarness />);
    await screen.findByRole("dialog", { name: /leave this page\?/i });

    act(() => {
      bridge.emitCloseRequest("req_saved");
    });
    expect(bridge.resolutions).toEqual([]);

    // A racing save completes while the request waits behind the overlay.
    act(() => {
      applyJobFinderWindowCloseGuard(null);
    });

    // Settling the stack must proceed instead of asking a pointless question.
    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(bridge.resolutions).toEqual([
        { requestId: "req_saved", decision: "proceed" },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});
