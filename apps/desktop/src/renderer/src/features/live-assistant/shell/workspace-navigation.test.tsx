// @vitest-environment jsdom
import { useCallWorkspace } from "../state/use-call-workspace";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useWorkspaceSidebar } from "@renderer/components/workspace/use-workspace-sidebar";
import { WorkspaceNavigation } from "./workspace-navigation";

function Navigation({ help }: { help: () => void }) {
  const sidebar = useWorkspaceSidebar("test.live.sidebar");
  const { tab, select, nav } = useCallWorkspace({
    id: "1",
    status: "active",
    title: "Test",
    context: "",
    startedAt: "",
    endedAt: null,
    lineCount: 0,
    turnCount: 0,
  });
  return (
    <>
      <WorkspaceNavigation
        tab={tab}
        select={select}
        nav={nav}
        platform="darwin"
        sidebar={sidebar}
        shortcuts={false}
        openShortcuts={help}
      />
      <input aria-label="Question" />
    </>
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

test("live call navigation uses the workspace footer and protects typing from shortcuts", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 1200px)",
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("nestor", {
    jobs: { onChange: () => () => {} },
    liveAssistant: { listInterviews: () => Promise.resolve([]) },
  });
  const help = vi.fn();
  render(<Navigation help={help} />);
  const sidebar = within(
    screen.getByRole("complementary", { name: "Live Assistant sidebar" }),
  );
  const footer = within(sidebar.getByRole("group", { name: "Workspace" }));
  expect(
    sidebar
      .getByRole("button", { name: "Current call" })
      .getAttribute("aria-current"),
  ).toBe("page");
  const settings = footer.getByRole("button", { name: "Settings" });
  fireEvent.click(settings);
  expect(settings.getAttribute("aria-current")).toBe("page");
  fireEvent.click(footer.getByRole("button", { name: "Keyboard shortcuts" }));
  fireEvent.keyDown(screen.getByLabelText("Question"), { key: "?" });
  expect(help).toHaveBeenCalledOnce();
  fireEvent.keyDown(document, { key: "?" });
  expect(help).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(screen.getByLabelText("Question"), {
    key: "b",
    metaKey: true,
  });
  expect(window.localStorage.getItem("test.live.sidebar")).toBeNull();
  fireEvent.keyDown(document, { key: "b", metaKey: true });
  expect(window.localStorage.getItem("test.live.sidebar")).toBe("true");
  expect(
    footer
      .getByRole("button", { name: "Expand sidebar" })
      .getAttribute("aria-keyshortcuts"),
  ).toBe("Meta+b");
  const history = sidebar.getByRole("button", { name: "History" });
  fireEvent.focus(history);
  expect((await screen.findByRole("tooltip")).textContent).toBe("History");
});
