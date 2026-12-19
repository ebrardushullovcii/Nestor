import { expect, test, vi } from "vitest";
const unregister = vi.hoisted(() => vi.fn());
import { createSessionHotkeys } from "./hotkeys/session-hotkeys";
vi.mock("electron", () => ({
  globalShortcut: {
    isRegistered: vi.fn((key: string) => key === "Alt+A"),
    register: vi.fn((key: string) => key !== "Alt+B"),
    unregister,
  },
}));
test("probe leaves existing app shortcuts and OS conflicts alone, releasing only its own temporary bindings", () => {
  const probe = createSessionHotkeys(vi.fn());
  expect(
    probe.register([
      { action: "answer_now", accelerator: "Alt+A" },
      { action: "toggle_pause", accelerator: "Alt+B" },
      { action: "toggle_popup", accelerator: "Alt+C" },
    ]),
  ).toMatchObject([{ accelerator: "Alt+A" }, { accelerator: "Alt+B" }]);
  probe.release();
  probe.release();
  expect(unregister.mock.calls).toEqual([["Alt+C"]]);
});
