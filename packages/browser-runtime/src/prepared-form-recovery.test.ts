import { createHash } from "node:crypto";
import type { BrowserContext, Page } from "playwright";
import { expect, test, vi } from "vitest";
import {
  describePreparedFormAttachments,
  matchRecoveryFile,
  restorePreparedForm,
  type PreparedFormSnapshot,
} from "./prepared-form-recovery";

const snapshot: PreparedFormSnapshot = {
  url: "https://jobs.example/apply",
  structure: createHash("sha256").update("native-single-page").digest("hex"),
  fields: [
    {
      type: "text",
      value: "Synthetic answer",
      checked: false,
      selected: [],
      files: [],
      disabled: false,
      readOnly: false,
    },
  ],
};

test("page creation can finish after the former total deadline", async () => {
  vi.useFakeTimers();
  try {
    const h = setup(snapshot);
    let finish!: (page: Page) => void;
    const context = {
      newPage: () =>
        new Promise<Page>((resolve) => {
          finish = resolve;
        }),
    } as unknown as BrowserContext;
    const pending = restorePreparedForm({ ...h, context, snapshot, files: [] });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.guard).not.toHaveBeenCalled();
    finish(h.page);
    expect(await pending).toBe(h.page);
    expect(h.close).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

function setup(fresh: PreparedFormSnapshot | null, restored = snapshot) {
  const fill = vi.fn().mockResolvedValue(undefined);
  const goto = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);
  const page = {
    frames: () => [{}],
    isClosed: () => false,
    evaluate: vi
      .fn()
      .mockResolvedValueOnce(
        fresh
          ? {
              ...fresh,
              structure:
                fresh.structure === snapshot.structure
                  ? "native-single-page"
                  : "changed",
            }
          : null,
      )
      .mockResolvedValueOnce({ ...restored, structure: "native-single-page" }),
    goto,
    close,
    locator: () => ({ nth: () => ({ fill }) }),
  } as unknown as Page;
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
  } as unknown as BrowserContext;
  const guard = vi.fn().mockResolvedValue(undefined);
  return { page, context, fill, guard, goto, close };
}

test("a changed wizard or unsupported page is closed without refilling anything", async () => {
  const h = setup({ ...snapshot, structure: "first-step-after-reload" });
  expect(await restorePreparedForm({ ...h, snapshot, files: [] })).toBeNull();
  expect(h.fill).not.toHaveBeenCalled();
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.guard.mock.invocationCallOrder[0]).toBeLessThan(
    h.goto.mock.invocationCallOrder[0]!,
  );
});

test("saved answers are accepted only after an exact readback", async () => {
  const h = setup(snapshot);
  expect(await restorePreparedForm({ ...h, snapshot, files: [] })).toBe(h.page);
  expect(h.fill).toHaveBeenCalledWith("Synthetic answer", {
    timeout: 15_000,
    force: true,
  });
  expect(h.close).not.toHaveBeenCalled();
  const changed = setup(snapshot, {
    ...snapshot,
    fields: [{ ...snapshot.fields[0]!, value: "" }],
  });
  expect(
    await restorePreparedForm({ ...changed, snapshot, files: [] }),
  ).toBeNull();
  expect(changed.close).toHaveBeenCalledOnce();
});

test("legacy snapshots without a position still verify answers on a wizard", async () => {
  const current = { ...snapshot, step: { index: 1, total: 4 } };
  const h = setup(current, current);
  expect(await restorePreparedForm({ ...h, snapshot, files: [] })).toBe(h.page);
});

test("an answer mismatch or changed wizard never qualifies for step recovery", async () => {
  const saved = { ...snapshot, step: { index: 4, total: 4 } };
  for (const restored of [
    { ...snapshot, step: { index: 1, total: 3 } },
    { ...snapshot, step: { index: 1, total: 4 }, fields: [{ ...snapshot.fields[0]!, value: "" }] },
  ]) {
    const h = setup(restored, restored);
    const onStepReset = vi.fn();
    expect(await restorePreparedForm({ ...h, snapshot: saved, files: [], onStepReset })).toBeNull();
    expect(onStepReset).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledOnce();
  }
});

test("a stalled reopen closes its recovery tab and releases the caller", async () => {
  vi.useFakeTimers();
  try {
    const h = setup(snapshot);
    h.goto.mockImplementation(() => new Promise(() => {}));
    const onFailure = vi.fn();
    const restore = restorePreparedForm({
      ...h,
      snapshot,
      files: [],
      onFailure,
    });
    await vi.advanceTimersByTimeAsync(15_001);
    await expect(restore).resolves.toBeNull();
    expect(h.fill).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledOnce();
    expect(onFailure).toHaveBeenCalledWith("reopen_failed");
  } finally {
    vi.useRealTimers();
  }
});

test("restores the exact file by sha256 when multiple attachments share a filename", async () => {
  const originalBytes = new Uint8Array(Buffer.from("%PDF-1.4 Original Resume"));
  const tailoredBytes = new Uint8Array(Buffer.from("%PDF-1.4 Tailored Resume Job B"));
  const originalSha = createHash("sha256").update(originalBytes).digest("hex");
  const tailoredSha = createHash("sha256").update(tailoredBytes).digest("hex");
  const fileSnapshot: PreparedFormSnapshot = {
    url: "https://jobs.example/apply/b",
    structure: createHash("sha256").update("native-file-form").digest("hex"),
    fields: [
      {
        type: "file",
        value: "",
        checked: false,
        selected: [],
        files: [
          {
            name: "Jordan-Resume.pdf",
            type: "application/pdf",
            size: tailoredBytes.byteLength,
            sha256: tailoredSha,
          },
        ],
        disabled: false,
        readOnly: false,
      },
    ],
  };

  const descriptors = describePreparedFormAttachments(fileSnapshot, [
    {
      kind: "resume_source",
      id: "orig_1",
      name: "Jordan-Resume.pdf",
      sha256: originalSha,
    },
    {
      kind: "resume_export",
      id: "tailored_b",
      name: "Jordan-Resume.pdf",
      sha256: tailoredSha,
    },
  ]);
  expect(descriptors).toEqual([
    {
      kind: "resume_export",
      id: "tailored_b",
      name: "Jordan-Resume.pdf",
      sha256: tailoredSha,
    },
  ]);

  const setInputFiles = vi.fn().mockResolvedValue(undefined);
  const page = {
    frames: () => [{}],
    isClosed: () => false,
    evaluate: vi
      .fn()
      .mockResolvedValueOnce({ ...fileSnapshot, structure: "native-file-form" })
      .mockResolvedValueOnce({ ...fileSnapshot, structure: "native-file-form" }),
    goto: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    locator: () => ({ nth: () => ({ setInputFiles }) }),
  } as unknown as Page;
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
  } as unknown as BrowserContext;
  const restored = await restorePreparedForm({
    context,
    snapshot: fileSnapshot,
    files: [
      {
        name: "Jordan-Resume.pdf",
        sha256: originalSha,
        load: () => Promise.resolve(originalBytes),
      },
      {
        name: "Jordan-Resume.pdf",
        sha256: tailoredSha,
        load: () => Promise.resolve(tailoredBytes),
      },
    ],
    guard: vi.fn().mockResolvedValue(undefined),
  });
  expect(restored).toBe(page);
  expect(setInputFiles).toHaveBeenCalledWith(
    [
      {
        name: "Jordan-Resume.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(tailoredBytes),
      },
    ],
    expect.objectContaining({ timeout: 15_000 }),
  );
});

test("a known different digest is not a fallback for the only matching filename", () => {
  const original = { name: "resume.pdf", sha256: "a".repeat(64), load: vi.fn() };
  const target = { name: original.name, sha256: "b".repeat(64) };
  expect(matchRecoveryFile([original], target)).toBeNull();
  const legacy = { name: original.name, load: vi.fn() };
  expect(matchRecoveryFile([legacy], target)).toBe(legacy);
  expect(matchRecoveryFile([original, legacy], target)).toBeNull();
});
