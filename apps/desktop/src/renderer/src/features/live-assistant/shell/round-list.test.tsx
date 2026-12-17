// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { LiveSession } from "@nestor/contracts";
import { useCallWorkspace } from "../state/use-call-workspace";
import { InterviewJobs } from "./job-list";

const job = { id: 12, company: "Harbor", title: "Engineer" };
const session: LiveSession = {
  id: "abc",
  job,
  roundKey: "12:44",
  title: "Design",
  startedAt: new Date().toISOString(),
  endedAt: null,
  status: "paused",
  lineCount: 0,
  turnCount: 0,
  context: "",
};
const past = {
  ...session,
  id: "older",
  title: "Recruiter",
  roundKey: "12:11",
  startedAt: "2024-03-11T12:00:00Z",
  endedAt: "2024-03-11T12:25:00Z",
  status: "ended",
};
function Workspace() {
  const workspace = useCallWorkspace(session);
  return (
    <>
      <aside>
        <InterviewJobs {...workspace.nav} />
      </aside>
      <main>
        {workspace.tab} {workspace.nav.selected}
      </main>
    </>
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("scheduled and saved rounds share one chronology, with a return row while browsing", async () => {
  const scheduled = {
    job,
    eventId: 44,
    round: "Design",
    dueAt: session.startedAt,
    place: null,
  };
  const rows = [
    scheduled,
    {
      ...scheduled,
      eventId: 45,
      round: "Panel",
      dueAt: new Date(Date.now() + 3 * 86400000).toISOString(),
    },
    {
      ...scheduled,
      eventId: 8,
      job: { ...job, id: 3, company: "Summit" },
      dueAt: null,
      round: null,
    },
  ];
  vi.stubGlobal("nestor", {
    jobs: { onChange: () => () => {} },
    liveAssistant: {
      listInterviews: () => Promise.resolve(rows),
      listSessions: ({ job }: { job: unknown }) =>
        Promise.resolve(
          job
            ? [past]
            : [
                past,
                { ...past, id: "coffee", job: null, title: "Coffee chat" },
              ],
        ),
    },
  });
  render(<Workspace />);
  const sidebar = within(screen.getByRole("complementary"));
  await sidebar.findByText("Recruiter");
  expect(sidebar.getByText("Today")).toBeDefined();
  expect(sidebar.getByText("Awaiting date")).toBeDefined();
  expect(sidebar.getByText("Unlinked calls")).toBeDefined();
  expect(sidebar.getAllByText("Recruiter")).toHaveLength(1);
  const labels = sidebar
    .getAllByRole("button")
    .map((row) => row.textContent)
    .join(" ");
  expect(labels).toMatch(/Recruiter.*DesignPaused.*Panel.*Add round/);
  fireEvent.click(sidebar.getByText("Summit"));
  expect(screen.getByRole("main").textContent).toBe("prep 3");
  fireEvent.click(sidebar.getByRole("button", { name: "Current call" }));
  expect(screen.getByRole("main").textContent).toBe("call 12");
  fireEvent.click(sidebar.getByText("Coffee chat"));
  expect(screen.getByRole("main").textContent).toContain("review");
  fireEvent.click(sidebar.getByText("Paused"));
  expect(screen.getByRole("main").textContent).toBe("call 12");
});
