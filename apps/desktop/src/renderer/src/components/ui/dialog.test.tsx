// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Dialog } from "./dialog";
afterEach(cleanup);
it("places a modal above the assistant and keeps the full viewport available", () => {
  render(
    <>
      <aside className="fixed z-[120]" aria-label="Assistant">
        Assistant
      </aside>
      <Dialog open title="Confirm changes" onClose={vi.fn()}>
        Review these changes.
      </Dialog>
    </>,
  );
  const dialog = screen.getByRole("dialog", { name: "Confirm changes" });
  expect(dialog.parentElement?.className).toContain("z-[140]");
  expect(dialog.parentElement?.className).toContain("inset-0");
  expect(document.activeElement).toBe(dialog);
});

it("leaves Escape to an open picker and restores focus when the modal closes", () => {
  const close = vi.fn();
  const { rerender } = render(<button>Open settings</button>);
  const opener = screen.getByText("Open settings");
  opener.focus();
  rerender(
    <>
      <button>Open settings</button>
      <Dialog open title="Settings" onClose={close}>
        <div>Editor</div>
      </Dialog>
      <div data-slot="select-content">
        <button>Choice</button>
      </div>
    </>,
  );
  fireEvent.keyDown(screen.getByText("Choice"), { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
  rerender(<button>Open settings</button>);
  expect(document.activeElement).toBe(opener);
});
