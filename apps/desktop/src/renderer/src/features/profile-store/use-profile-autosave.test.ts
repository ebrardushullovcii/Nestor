// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useProfileAutosave } from "./use-profile-autosave";

it("saveNow saves an edit whose autosave failed, for the leave dialog's Save", async () => {
  const save = vi
    .fn<(value: { name: string }) => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const { result } = renderHook(() =>
    useProfileAutosave({ value: { name: "Sam" }, blocked: false, save }),
  );
  // The timed autosave fails once…
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  expect(save).toHaveBeenCalledTimes(1);
  expect(result.current.error).toBe("Your latest changes could not be saved.");
  // …and Save tries the same edit again, resolving once it saved.
  let saved = false;
  await act(async () => {
    saved = await result.current.saveNow();
  });
  expect(saved).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
  // Nothing left to save: no third write.
  await act(async () => {
    saved = await result.current.saveNow();
  });
  expect(saved).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
});

it("saveNow refuses while a hold keeps writes back", async () => {
  const save = vi.fn(() => Promise.resolve(true));
  const { result } = renderHook(() =>
    useProfileAutosave({ value: { name: "Sam" }, blocked: true, save }),
  );
  let saved = true;
  await act(async () => {
    saved = await result.current.saveNow();
  });
  expect(saved).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it("saveNow waits for a write under way, then reports it", async () => {
  let finish!: (ok: boolean) => void;
  const save = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const { result } = renderHook(() =>
    useProfileAutosave({ value: { name: "Sam" }, blocked: false, save }),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  expect(save).toHaveBeenCalledTimes(1);
  let saved: Promise<boolean> = Promise.resolve(false);
  act(() => {
    saved = result.current.saveNow();
  });
  await act(async () => {
    finish(true);
    await saved;
  });
  await expect(saved).resolves.toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
});

it("does not flush on unmount when flushOnUnmount is false or cancel() was called", async () => {
  const saveConflict = vi.fn(() => Promise.resolve(true));
  const first = renderHook(() =>
    useProfileAutosave({
      value: { name: "Conflicted" },
      blocked: true,
      flushOnUnmount: false,
      save: saveConflict,
    }),
  );
  first.unmount();
  await Promise.resolve();
  expect(saveConflict).not.toHaveBeenCalled();

  const saveDiscarded = vi.fn(() => Promise.resolve(true));
  const preserveDiscarded = vi.fn(() => Promise.resolve());
  const second = renderHook(() =>
    useProfileAutosave({
      value: { name: "Discarded" },
      blocked: false,
      preserve: preserveDiscarded,
      save: saveDiscarded,
    }),
  );
  act(() => {
    second.result.current.cancel();
  });
  second.unmount();
  await Promise.resolve();
  expect(saveDiscarded).not.toHaveBeenCalled();
});
