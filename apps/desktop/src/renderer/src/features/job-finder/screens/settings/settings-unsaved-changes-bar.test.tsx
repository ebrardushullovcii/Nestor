// @vitest-environment jsdom

import { act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsUnsavedChangesBar } from "./settings-unsaved-changes-bar";

type Observed = {
  callback: IntersectionObserverCallback;
  targets: Element[];
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubIntersectionObserver() {
  const observers: Observed[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private entry: Observed;
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      disconnect() {}
    },
  );
  const show = (target: Element, isIntersecting: boolean) =>
    act(() => {
      for (const observer of observers)
        if (observer.targets.includes(target))
          observer.callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
    });
  return { show };
}

const section = {
  anchorId: "settings-ai-provider",
  isSaving: false,
  label: "AI provider",
  order: 0,
  save: () => true,
  saveLabel: "Save AI settings",
};

describe("SettingsUnsavedChangesBar", () => {
  it("steps aside while the section's own Save / Discard row is on screen, so it never covers Discard", () => {
    const { show } = stubIntersectionObserver();
    const { container } = render(
      <>
        <section id="settings-ai-provider">
          <div data-settings-commit-row="">
            <button type="button">Discard changes</button>
          </div>
        </section>
        <SettingsUnsavedChangesBar dirtySections={[section]} />
      </>,
    );
    const bar = container.querySelector("[data-settings-unsaved-bar]")!;
    const row = container.querySelector("[data-settings-commit-row]")!;
    expect(bar.className).not.toContain("invisible");

    show(row, true);
    expect(bar.className).toContain("invisible");
    expect(bar.hasAttribute("data-commit-rows-in-view")).toBe(true);

    show(row, false);
    expect(bar.className).not.toContain("invisible");
    expect(screen.getByText("Unsaved changes in AI provider.")).toBeTruthy();
  });

  it("stays while another dirty section's row is off screen", () => {
    const { show } = stubIntersectionObserver();
    const { container } = render(
      <>
        <section id="settings-ai-provider">
          <div data-settings-commit-row="" />
        </section>
        <section id="settings-app-device">
          <div data-settings-commit-row="" />
        </section>
        <SettingsUnsavedChangesBar
          dirtySections={[
            section,
            {
              ...section,
              anchorId: "settings-app-device",
              label: "App & device",
              order: 1,
            },
          ]}
        />
      </>,
    );
    const bar = container.querySelector("[data-settings-unsaved-bar]")!;
    const [first, second] = container.querySelectorAll(
      "[data-settings-commit-row]",
    );
    show(first!, true);
    expect(bar.className).not.toContain("invisible");
    show(second!, true);
    expect(bar.className).toContain("invisible");
  });
});
