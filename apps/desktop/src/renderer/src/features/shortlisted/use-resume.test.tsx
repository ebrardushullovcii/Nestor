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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ResumeDraftSchema,
  type JobChange,
  type JobDetail,
  type ResumeCommandInput,
  type ResumeCommandName,
  type ResumeCommandOutputs,
  type StoredResume,
} from "@nestor/contracts";
import {
  JobFinderWindowCloseGuard,
  resetJobFinderWindowCloseGuardForTests,
} from "@renderer/pages/job-finder-window-close-guard";
import { useResume } from "./use-resume";

let saved: StoredResume;
let changed: ((event: JobChange) => void) | null;
const write =
  vi.fn<
    (input: {
      draft: StoredResume["draft"];
      expectedUpdatedAt: string;
    }) => Promise<StoredResume>
  >();
beforeEach(() => {
  resetJobFinderWindowCloseGuardForTests();
  changed = null;
  saved = {
    jobId: 1,
    level: "light",
    state: "ready",
    updatedAt: "2026-10-26T00:00:00.000Z",
    draft: ResumeDraftSchema.parse({
      id: "draft-1",
      jobId: "1",
      status: "draft",
      templateId: "classic_ats",
      createdAt: "2026-10-26T00:00:00.000Z",
      updatedAt: "2026-10-26T00:00:00.000Z",
    }),
    approvedAt: null,
    error: null,
    previousLevel: null,
    levelChangeId: null,
    pdfPath: null,
    pdfSha256: null,
  };
  write.mockReset();
  write.mockImplementation((input) => {
    if (input.expectedUpdatedAt !== saved.updatedAt)
      throw new Error("This resume changed since you opened it.");
    saved = {
      ...saved,
      draft: input.draft,
      updatedAt: new Date(Date.parse(saved.updatedAt) + 1).toISOString(),
    };
    return Promise.resolve(saved);
  });
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: typeof changed) => {
          changed = listener;
          return () => {
            changed = null;
          };
        },
      },
      resumes: {
        run: (
          name: string,
          input: Parameters<typeof write>[0] & { jobId?: number },
        ) =>
          name === "get_resume"
            ? Promise.resolve({
                job: { id: input.jobId ?? 1, title: "Designer" } as JobDetail,
                resume: { ...saved, jobId: input.jobId ?? 1 },
                templates: [],
              })
            : write(input),
        preview: () =>
          Promise.resolve({ html: "<p>Preview</p>", pageCount: 1 }),
      },
    },
  });
});
afterEach(cleanup);

it("retires the old paper immediately and ignores late preview replies for an earlier revision of the same job", async () => {
  let finish!: (value: { html: string; pageCount: number }) => void;
  const draw = vi
    .spyOn(window.nestor.resumes, "preview")
    .mockResolvedValueOnce({ html: "First", pageCount: 1 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ html: "Latest", pageCount: 1 });
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.preview?.html).toBe("First"));
  const revise = async (stamp: string) => {
    saved = {
      ...saved,
      draft: { ...saved.draft!, updatedAt: stamp },
      updatedAt: stamp,
    };
    await act(async () => {
      await result.current.refresh();
    });
  };
  await revise("2026-10-26T00:02:00.000Z");
  expect(result.current.preview).toBeNull();
  await waitFor(() => expect(draw).toHaveBeenCalledTimes(2));
  await revise("2026-10-26T00:03:00.000Z");
  await waitFor(() => expect(result.current.preview?.html).toBe("Latest"));
  await act(async () => {
    finish({ html: "Late", pageCount: 2 });
    await Promise.resolve();
  });
  expect(result.current.preview?.html).toBe("Latest");
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.preview?.html).toBe("Latest");
});

it("keeps the paper through local edits and autosave, then replaces it with the latest drawing", async () => {
  let finish!: (page: { html: string; pageCount: number }) => void;
  const draw = vi
    .spyOn(window.nestor.resumes, "preview")
    .mockResolvedValueOnce({ html: "First", pageCount: 2 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.preview?.html).toBe("First"));
  const page = result.current.preview;
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 3 }));
  expect(result.current.preview).toBe(page);
  await act(async () => result.current.flush());
  await waitFor(() => expect(draw).toHaveBeenCalledTimes(2));
  expect(result.current.preview).toBe(page);
  await act(async () => {
    finish({ html: "Edited", pageCount: 3 });
    await Promise.resolve();
  });
  expect(result.current.preview?.html).toBe("Edited");
});

it("groups typing by field, saves undo and redo and drops history on replacement", async () => {
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.draft).not.toBeNull());
  const initial = result.current.draft!;
  act(() => {
    result.current.edit({ ...initial, language: "F" }, "language");
    result.current.edit({ ...initial, language: "French" }, "language");
  });
  await act(async () => result.current.flush());
  await act(async () => result.current.refresh());
  act(() => result.current.undo!());
  expect(result.current.draft).toBe(initial);
  expect(result.current.undo).toBeNull();
  await act(async () => result.current.flush());
  expect(saved.draft).toEqual(initial);
  act(() => result.current.redo!());
  expect(result.current.draft?.language).toBe("French");
  await act(async () => result.current.flush());
  expect(saved.draft?.language).toBe("French");
  act(() => result.current.undo!());
  act(() => result.current.edit({ ...initial, targetPageCount: 1 }));
  expect(result.current.redo).toBeNull();
  await act(async () => result.current.flush());
  saved = { ...saved, draft: initial, updatedAt: "2026-10-26T00:02:00.000Z" };
  await act(async () => result.current.refresh());
  expect(result.current.undo).toBeNull();
  act(() => result.current.edit({ ...initial, language: "Italian" }));
  rerender({ id: 2 });
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  expect(result.current.undo).toBeNull();
  expect(result.current.redo).toBeNull();
});

it("shows a failed drawing for this draft and retries without discarding the draft", async () => {
  vi.spyOn(window.nestor.resumes, "preview")
    .mockRejectedValueOnce(new Error("Paper failed"))
    .mockResolvedValueOnce({ html: "Redrawn", pageCount: 1 });
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.previewError).toBe("Paper failed"));
  const draft = result.current.draft;
  act(() => result.current.redraw());
  await waitFor(() => expect(result.current.preview?.html).toBe("Redrawn"));
  expect(result.current.draft).toBe(draft);
  expect(result.current.previewError).toBeNull();
});

it("keeps the newer read when an older queued snapshot arrives with the same timestamp", async () => {
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume?.state).toBe("ready"));
  const read = window.nestor.resumes.run.bind(window.nestor.resumes);
  let finish!: () => void;
  const heldRead = <K extends ResumeCommandName>(
    name: K,
    input: ResumeCommandInput<K>,
  ): Promise<ResumeCommandOutputs[K]> => {
    if (name !== "get_resume") return read(name, input);
    return new Promise<ResumeCommandOutputs["get_resume"]>((resolve) => {
      finish = () =>
        resolve({
          job: { id: 1, title: "Designer" } as JobDetail,
          resume: { ...saved, state: "queued" },
          templates: [],
        });
    }) as Promise<ResumeCommandOutputs[K]>;
  };
  vi.spyOn(window.nestor.resumes, "run").mockImplementationOnce(heldRead);
  act(() => {
    void result.current.refresh();
  });
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => {
    await result.current.refresh();
  });
  await act(async () => {
    finish();
    await Promise.resolve();
  });
  expect(result.current.resume?.state).toBe("ready");
});

it("opens another job while the previous job is still saving", async () => {
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  let finish!: (value: StoredResume) => void;
  write.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.flush().catch(() => undefined);
  });
  rerender({ id: 2 });
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  await act(async () => {
    finish(saved);
    await pending;
  });
  expect(result.current.job?.id).toBe(2);
  expect(result.current.resume?.jobId).toBe(2);
});

it("keeps unsaved typing across an external change, and replaces saved content only after the person chooses Save my edits", async () => {
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  const revision = result.current.resume!.updatedAt;
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  saved = {
    ...saved,
    updatedAt: "2026-10-26T00:00:01.000Z",
    draft: { ...saved.draft!, targetPageCount: 3 },
  };
  act(() =>
    changed!({
      cause: "resume",
      ids: [1],
      stages: ["shortlisted"],
      searchId: null,
    }),
  );
  await waitFor(() => expect(result.current.saveStatus).toBe("failed"));
  expect(result.current.draft?.targetPageCount).toBe(1);
  expect(result.current.resume?.updatedAt).toBe(revision);
  await expect(result.current.flush()).rejects.toThrow("typing is kept");
  expect(write).not.toHaveBeenCalled();
  await act(() => result.current.saveMyEdits());
  expect(saved.draft?.targetPageCount).toBe(1);
  expect(result.current.dirty).toBe(false);
});

it("does not discard typing when a save conflicts, and loads saved content only on request", async () => {
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  write.mockRejectedValueOnce(
    new Error("This resume changed since you opened it."),
  );
  await act(async () => {
    await expect(result.current.flush()).rejects.toThrow();
  });
  expect(result.current.draft?.targetPageCount).toBe(1);
  expect(result.current.dirty).toBe(true);
  act(() => result.current.loadSaved());
  await waitFor(() => expect(result.current.draft?.targetPageCount).toBe(2));
  expect(result.current.dirty).toBe(false);
});

it("keeps newer typing when an in-flight save completes and refuses to approve or export the older edit", async () => {
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  let finish!: (value: StoredResume) => void;
  write.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  let flush!: Promise<void>;
  act(() => {
    flush = result.current.flush();
  });
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 3 }));
  await act(async () => {
    finish({ ...saved, updatedAt: "2026-10-26T00:00:00.001Z" });
    await expect(flush).rejects.toThrow("typing is kept");
  });
  expect(result.current.draft?.targetPageCount).toBe(3);
  expect(result.current.dirty).toBe(true);
});

it("flushes the latest wording for export even when an earlier autosave is still running", async () => {
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  let complete!: (value: StoredResume) => void;
  write.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce(), { timeout: 2000 });
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 3 }));
  await act(async () => {
    const exporting = result.current.flush();
    saved = {
      ...saved,
      updatedAt: "2026-10-26T00:00:00.001Z",
      draft: write.mock.calls[0]![0].draft,
    };
    complete(saved);
    await exporting;
  });
  expect(write).toHaveBeenCalledTimes(2);
  expect(saved.draft?.targetPageCount).toBe(3);
  expect(result.current.dirty).toBe(false);
});

it("waits for a selected draft already saving in the background, and ignores unrelated jobs", async () => {
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.draft).not.toBeNull());
  let finish!: (value: StoredResume) => void;
  write.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 2 }));
  rerender({ id: 2 });
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  expect(write).toHaveBeenCalledOnce();
  const queued = vi.fn();
  const pending = result.current.flush({ ids: [1] }).then(queued);
  await result.current.flush({ ids: [2] });
  expect(queued).not.toHaveBeenCalled();
  await act(async () => {
    finish(saved);
    await pending;
  });
  expect(queued).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
});

it("saves a pending edit on the job left behind instead of dropping it", async () => {
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  // Another job opens well before the autosave delay.
  rerender({ id: 2 });
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write.mock.calls[0]?.[0]).toMatchObject({
    jobId: 1,
    draft: { targetPageCount: 1 },
  });
  expect(saved.draft?.targetPageCount).toBe(1);
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  expect(result.current.dirty).toBe(false);
});

it("keeps a conflicted edit for when the person comes back, without overwriting", async () => {
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  write.mockRejectedValueOnce(
    new Error("This resume changed since you opened it."),
  );
  await act(async () => {
    await expect(result.current.flush()).rejects.toThrow();
  });
  write.mockClear();
  rerender({ id: 2 });
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  expect(write).not.toHaveBeenCalled();
  rerender({ id: 1 });
  await waitFor(() => expect(result.current.draft?.targetPageCount).toBe(1));
  expect(result.current.dirty).toBe(true);
});

it("saves a pending edit when Shortlisted closes before the autosave", async () => {
  const { result, unmount } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  unmount();
  await waitFor(() => expect(saved.draft?.targetPageCount).toBe(1));
  expect(write).toHaveBeenCalledTimes(1);
});

/** The window-close bridge, with the guard that answers close requests. */
function renderCloseGuard() {
  const listeners = new Set<(request: { requestId: string }) => void>();
  const resolutions: { requestId: string; decision: string }[] = [];
  const guardStates: { blocked: boolean }[] = [];
  Object.assign(window.nestor, {
    window: {
      setCloseGuardState: (input: { blocked: boolean }) => {
        guardStates.push(input);
        return Promise.resolve({ ok: true });
      },
      resolveCloseRequest: (input: { requestId: string; decision: string }) => {
        resolutions.push(input);
        return Promise.resolve({ ok: true });
      },
      onCloseRequest: (listener: (request: { requestId: string }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  render(<JobFinderWindowCloseGuard />);
  return {
    resolutions,
    guardStates,
    close: (requestId: string) => {
      act(() => {
        for (const listener of listeners) listener({ requestId });
      });
    },
  };
}

it("closing the window saves a pending edit first, then closes without asking", async () => {
  const { resolutions, guardStates, close } = renderCloseGuard();
  const { result } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  // The edit holds the window open until it is saved.
  expect(guardStates.at(-1)).toEqual({ blocked: true });
  close("close-1");
  await waitFor(() =>
    expect(resolutions).toEqual([
      { requestId: "close-1", decision: "proceed" },
    ]),
  );
  expect(saved.draft?.targetPageCount).toBe(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(guardStates.at(-1)).toEqual({ blocked: false }));
});

it("a conflicted edit left behind keeps the window from closing until the person answers", async () => {
  const { resolutions, guardStates, close } = renderCloseGuard();
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  // The saved resume changes elsewhere: the typing on job 1 is in conflict.
  saved = {
    ...saved,
    updatedAt: "2026-10-26T00:00:01.000Z",
    draft: { ...saved.draft!, targetPageCount: 3 },
  };
  act(() =>
    changed!({
      cause: "resume",
      ids: [1],
      stages: ["shortlisted"],
      searchId: null,
    }),
  );
  await waitFor(() => expect(result.current.saveStatus).toBe("failed"));
  // Job 2 opens clean; job 1's typing is still not saved anywhere.
  rerender({ id: 2 });
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  expect(result.current.dirty).toBe(false);
  expect(guardStates.at(-1)).toEqual({ blocked: true });

  close("close-conflict");
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "Your latest resume edits could not be saved",
  );
  expect(resolutions).toEqual([]);
  // Never written over the newer saved resume.
  expect(write).not.toHaveBeenCalled();
  expect(saved.draft?.targetPageCount).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
  await waitFor(() =>
    expect(resolutions).toEqual([
      { requestId: "close-conflict", decision: "cancel" },
    ]),
  );
  await waitFor(() => expect(guardStates.at(-1)).toEqual({ blocked: true }));

  // Back on job 1, choosing the saved resume settles it and lifts protection.
  rerender({ id: 1 });
  await waitFor(() => expect(result.current.saveStatus).toBe("failed"));
  expect(result.current.draft?.targetPageCount).toBe(1);
  act(() => result.current.loadSaved());
  await waitFor(() => expect(result.current.draft?.targetPageCount).toBe(3));
  await waitFor(() => expect(guardStates.at(-1)).toEqual({ blocked: false }));
});

it("a background save that fails keeps the window protected, and a close during it asks", async () => {
  const { resolutions, guardStates, close } = renderCloseGuard();
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  let fail!: () => void;
  write.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error("Could not write the resume."));
      }),
  );
  write.mockRejectedValueOnce(new Error("Could not write the resume."));
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  rerender({ id: 2 });
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(guardStates.at(-1)).toEqual({ blocked: true });

  // The close arrives while job 1 is still saving, and that save fails; the
  // close tries once more, which fails too, so it asks.
  close("close-failed");
  await act(async () => {
    fail();
    await Promise.resolve();
  });
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "Your latest resume edits could not be saved",
  );
  expect(resolutions).toEqual([]);
  expect(write).toHaveBeenCalledTimes(2);
  expect(saved.draft?.targetPageCount).not.toBe(1);
  expect(guardStates.at(-1)).toEqual({ blocked: true });

  // Save and close retries the job left behind; once it saves, Nestor closes.
  fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
  await waitFor(() =>
    expect(resolutions).toEqual([
      { requestId: "close-failed", decision: "proceed" },
    ]),
  );
  expect(saved.draft?.targetPageCount).toBe(1);
  await waitFor(() => expect(guardStates.at(-1)).toEqual({ blocked: false }));
});

it("a background save that fails with no close pending keeps protection on", async () => {
  const { guardStates } = renderCloseGuard();
  const { result, rerender } = renderHook(({ id }) => useResume(id), {
    initialProps: { id: 1 },
  });
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  write.mockRejectedValueOnce(new Error("Could not write the resume."));
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  rerender({ id: 2 });
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(result.current.job?.id).toBe(2));
  await act(async () => {
    await Promise.resolve();
  });
  expect(guardStates.at(-1)).toEqual({ blocked: true });
  // Coming back restores the typing, which then saves and lifts protection.
  rerender({ id: 1 });
  await waitFor(() => expect(saved.draft?.targetPageCount).toBe(1), {
    timeout: 3000,
  });
  await waitFor(() => expect(guardStates.at(-1)).toEqual({ blocked: false }));
});

it("unmounting with a conflicted edit drops its close protection and never overwrites", async () => {
  const { resolutions, guardStates, close } = renderCloseGuard();
  const { result, unmount } = renderHook(() => useResume(1));
  await waitFor(() => expect(result.current.resume).not.toBeNull());
  act(() => result.current.edit({ ...saved.draft!, targetPageCount: 1 }));
  saved = {
    ...saved,
    updatedAt: "2026-10-26T00:00:01.000Z",
    draft: { ...saved.draft!, targetPageCount: 3 },
  };
  act(() =>
    changed!({
      cause: "resume",
      ids: [1],
      stages: ["shortlisted"],
      searchId: null,
    }),
  );
  await waitFor(() => expect(result.current.saveStatus).toBe("failed"));
  expect(guardStates.at(-1)).toEqual({ blocked: true });

  unmount();
  expect(guardStates.at(-1)).toEqual({ blocked: false });
  // Nothing of the dead editor is left to hold a close.
  close("close-after-unmount");
  await waitFor(() =>
    expect(resolutions).toEqual([
      { requestId: "close-after-unmount", decision: "proceed" },
    ]),
  );
  expect(write).not.toHaveBeenCalled();
  expect(saved.draft?.targetPageCount).toBe(3);
});
