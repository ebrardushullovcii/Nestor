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
import { WorkspaceSettings } from "@renderer/components/workspace/workspace-settings";
import { WorkspaceNavigation } from "./workspace-navigation";

function Navigation({ help }: { help: () => void }) {
  const sidebar = useWorkspaceSidebar("test.live.sidebar", 899);
  const { tab, settingsOpen, showSettings, select, nav } = useCallWorkspace({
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
      {settingsOpen ? (
        <WorkspaceSettings
          calls={<p>Call preferences</p>}
          jobs={<p>Job preferences</p>}
          close={() => showSettings(false)}
        />
      ) : null}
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
    // 1024px supports the Live Assistant sidebar, but not the Job Finder one.
    matches: query === "(max-width: 1199px)",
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
    liveAssistant: {
      listInterviews: () => Promise.resolve([]),
      listSessions: () => Promise.resolve([]),
    },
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
  settings.focus();
  fireEvent.click(settings);
  const modal = within(screen.getByRole("dialog", { name: "Settings" }));
  expect(settings.hasAttribute("aria-current")).toBe(false);
  expect(modal.getByText("Call preferences")).toBeDefined();
  fireEvent.click(modal.getByRole("button", { name: "Job Finder" }));
  expect(modal.getByText("Job preferences")).toBeDefined();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(settings);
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
  const rounds = sidebar.getByRole("button", { name: "Jobs and rounds" });
  fireEvent.focus(rounds);
  expect((await screen.findByRole("tooltip")).textContent).toBe(
    "Jobs and rounds",
  );
});
