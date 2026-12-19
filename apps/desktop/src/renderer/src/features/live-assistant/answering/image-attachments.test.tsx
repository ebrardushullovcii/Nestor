// @vitest-environment jsdom
import { LIVE_IMAGE_MAX_BYTES, LiveAskInputSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AskBox } from "./ask-box";

vi.mock("../state/live-store", () => ({ useLiveValue: () => undefined }));
vi.mock("./use-answer-draft", () => ({
  useAnswerDraft: () => ({ question: "", setQuestion: vi.fn(), failed: false }),
}));
const createObjectURL = vi.fn((file: File) => "blob:" + file.name);
const revokeObjectURL = vi.fn();
beforeEach(() => {
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function file(index: number) {
  return {
    name: `test-${index}.png`,
    type: "image/png",
    size: 1,
    arrayBuffer: () => Promise.resolve(new Uint8Array([index]).buffer),
  };
}

test.each([true, false])(
  "keeps more than four files across picker and paste, compact=%s",
  async (compact) => {
    const ask = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("nestor", { liveAssistant: { ask } });
    const { container } = render(<AskBox disabled={false} compact={compact} />);
    const picker = container.querySelector('input[type="file"]')!;
    const send = screen.getByRole("button", { name: "Ask" });
    const files = Array.from({ length: 6 }, (_, i) => file(i));
    fireEvent.change(picker, { target: { files } });
    fireEvent.paste(screen.getByLabelText("Question"), {
      clipboardData: { files: [file(6)] },
    });
    fireEvent.click(send);
    expect(ask).not.toHaveBeenCalled();
    const preview = await screen.findByRole("button", {
      name: "Preview test-6.png",
    });
    await waitFor(() =>
      expect(preview.querySelector("img")?.getAttribute("src")).toBe(
        "blob:test-6.png",
      ),
    );
    fireEvent.click(preview);
    expect(screen.getByRole("dialog", { name: "test-6.png" })).toBeDefined();
    expect(screen.getByAltText("test-6.png").getAttribute("src")).toBe(
      "blob:test-6.png",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove test-1.png" }));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-1.png");
    expect(createObjectURL).toHaveBeenCalledTimes(7);
    fireEvent.click(send);
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    const input = LiveAskInputSchema.parse(ask.mock.calls[0]![0]);
    expect(input.images.map((i) => i.bytes[0])).toEqual([0, 2, 3, 4, 5, 6]);
    expect(screen.queryByLabelText("Attached images")).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledTimes(7);
  },
);

test("shows per-file size errors before reading a large file", async () => {
  render(<AskBox disabled={false} />);
  const arrayBuffer = vi.fn();
  const files = [{ ...file(1), size: LIVE_IMAGE_MAX_BYTES + 1, arrayBuffer }];
  fireEvent.paste(screen.getByLabelText("Question"), {
    clipboardData: { files },
  });
  expect((await screen.findByRole("alert")).textContent).toContain("12 MiB");
  expect(arrayBuffer).not.toHaveBeenCalled();
});

test("removing from the keyboard preserves focus even with repeated filenames", async () => {
  const { container } = render(<AskBox disabled={false} />);
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [file(1), file(1)] },
  });
  const [one, two] = await screen.findAllByRole("button", {
    name: "Preview test-1.png",
  });
  if (!one || !two) throw new Error("Both tiles should be visible");
  await waitFor(() => expect(two.hasAttribute("disabled")).toBe(false));
  one.focus();
  fireEvent.keyDown(one, { key: "Delete" });
  expect(document.activeElement).toBe(two);
  fireEvent.keyDown(two, { key: "Backspace" });
  expect(document.activeElement).toBe(screen.getByLabelText("Question"));
  expect(screen.queryByLabelText("Attached images")).toBeNull();
});
