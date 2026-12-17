import { expect, test } from "vitest";
import { shortcutInput, shortcutKeys } from "./shortcut-labels";

test("portable modifiers follow the platform while physical Control stays Control", () => {
  expect(shortcutKeys("CmdOrCtrl+B", "darwin")).toEqual(["⌘", "B"]);
  expect(shortcutKeys("CommandOrControl+B", "win32")).toEqual(["Ctrl", "B"]);
  expect(shortcutKeys("Ctrl+Shift+Enter", "darwin", "names")).toEqual([
    "Control",
    "Shift",
    "Return",
  ]);
  expect(shortcutKeys("Super+Up", "win32")).toEqual(["Win", "↑"]);
  expect(shortcutKeys("Alt+Shift+Enter", "darwin", "hint")).toEqual([
    "⌥ Option",
    "⇧ Shift",
    "↩ Return",
  ]);
  expect(shortcutKeys("Alt+Shift+Enter", "win32", "hint")).toEqual([
    "Alt",
    "Shift",
    "Enter",
  ]);
});

test("names, keycaps and copied tips round-trip through shortcut editing", () => {
  for (const platform of ["darwin", "win32"] as const) {
    for (const style of ["names", "caps", "hint"] as const) {
      for (const combo of [
        "Alt+Shift+A",
        "Alt+Shift+Enter",
        "Ctrl+Left",
        "Ctrl+Plus",
        "Alt+F10",
        "Shift+Backspace",
      ]) {
        expect(
          shortcutInput(shortcutKeys(combo, platform, style).join(" + ")),
        ).toBe(combo);
      }
    }
  }
  expect(shortcutInput("⌘⌥⇧a")).toBe("Cmd+Alt+Shift+A");
  expect(shortcutInput("Win + ←")).toBe("Super+Left");
  expect(shortcutInput("  ")).toBe("");
  expect(shortcutInput("Alt++X")).toBe("Alt++X");
});
