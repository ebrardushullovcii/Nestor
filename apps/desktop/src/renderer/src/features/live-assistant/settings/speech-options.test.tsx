// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SpeechModel } from "./speech-options";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the speech model offers one download and reports a failure for retry", async () => {
  const installSpeechModel = vi
    .fn()
    .mockRejectedValueOnce(new Error("Could not verify the speech model."))
    .mockResolvedValue(undefined);
  vi.stubGlobal("nestor", { liveAssistant: { installSpeechModel } });
  const { rerender } = render(<SpeechModel ready={false} />);
  expect(screen.getByText(/734 MB download/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  expect((await screen.findByRole("alert")).textContent).toContain("verify");
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  await vi.waitFor(() => expect(installSpeechModel).toHaveBeenCalledTimes(2));
  rerender(<SpeechModel ready />);
  expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  expect(screen.getByText(/Installed/)).toBeDefined();
});
