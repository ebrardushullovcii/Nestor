// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { SpeedTip, isStrongComputer } from "./speed-tip";

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.hash}`}</p>;
}

let found = 12;
let notify: ((change: { stages: string[] }) => void) | null = null;

function install(device: { memoryGb: number; cores: number }, speed?: string) {
  Object.assign(window, {
    nestor: {
      ping: () => Promise.resolve({ ok: true, platform: "win32", ...device }),
      jobs: {
        run: (name: string) =>
          Promise.resolve(
            name === "stage_counts"
              ? { found, hidden: 0, shortlisted: 0, resume: 0, applied: 0 }
              : speed
                ? { speedLevel: speed }
                : {},
          ),
        onChange: (listener: (change: { stages: string[] }) => void) => {
          notify = listener;
          return () => {
            notify = null;
          };
        },
      },
    },
  });
}

function renderTip(collapsed = false) {
  render(
    <MemoryRouter initialEntries={["/job-finder/home"]}>
      <nav aria-label="Sidebar">
        <SpeedTip collapsed={collapsed} />
      </nav>
      <Routes>
        <Route element={<Where />} path="*" />
      </Routes>
    </MemoryRouter>,
  );
}

async function waitForTip() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  found = 12;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("a strong computer counts from 16 GB and 8 cores", () => {
  expect(isStrongComputer({ memoryGb: 15.8, cores: 8 })).toBe(true);
  expect(isStrongComputer({ memoryGb: 7.8, cores: 8 })).toBe(false);
  expect(isStrongComputer({ memoryGb: 31.8, cores: 4 })).toBe(false);
});

test("on a strong computer at Standard, the tip opens the Speed setting once", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderTip();
  await waitForTip();
  fireEvent.click(screen.getByRole("button", { name: "Speed setting" }));
  expect(screen.getByTestId("where").textContent).toBe(
    "/job-finder/settings#settings-speed",
  );
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
  cleanup();
  renderTip();
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
});

test("the tip goes twelve seconds after it shows, unless the person is on it", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderTip();
  await waitForTip();
  const tip = () => screen.queryByText(/Run more at once/u);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(tip()).toBeTruthy();
  const aside = tip()!.closest("[data-speed-tip-region]")!;
  fireEvent.mouseEnter(aside);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(tip()).toBeTruthy();
  fireEvent.mouseLeave(aside);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(11_000);
  });
  expect(tip()).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(tip()).toBeNull();
});

test("keyboard dismissal of the overlaid note focuses the first footer action", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  render(
    <MemoryRouter initialEntries={["/job-finder/home"]}>
      <aside data-job-finder-sidebar>
        <div>
          <nav>
            <button type="button">Home</button>
          </nav>
          <SpeedTip />
        </div>
        <div data-job-finder-sidebar-footer>
          <button type="button">Settings</button>
        </div>
      </aside>
    </MemoryRouter>,
  );
  await waitForTip();
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  act(() => {
    dismiss.focus();
  });
  fireEvent.click(dismiss);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Settings" }),
  );
});

test("dismissing the tip ends it for good", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderTip();
  await waitForTip();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  cleanup();
  renderTip();
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
});

test("no tip on an 8 GB laptop or when a faster level is already on", async () => {
  install({ memoryGb: 7.8, cores: 8 });
  renderTip();
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
  cleanup();
  install({ memoryGb: 31.8, cores: 16 }, "faster");
  renderTip();
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
});

test("the tip is a quiet side note: no main button, gone by itself, and seen once shown", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderTip();
  await waitForTip();
  expect(screen.getByText(/Run more at once/u)).toBeTruthy();
  // No claim about free memory, and no button that outranks the screen's own.
  expect(screen.queryByText(/plenty of memory/u)).toBeNull();
  expect(screen.queryByRole("button", { name: /Open Speed/u })).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(13_000);
  });
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
  cleanup();
  renderTip();
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
});

test("waits for the first search: no tip over a first run's empty screens", async () => {
  found = 0;
  install({ memoryGb: 31.8, cores: 16 });
  renderTip();
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
  // The first search finds jobs; the tip follows a moment later.
  found = 9;
  act(() => notify?.({ stages: ["found"] }));
  await waitForTip();
  expect(screen.getByText(/Run more at once/u)).toBeTruthy();
});

test("the tip sits in the sidebar, appears once, and stays put while the person moves between screens", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  function Go() {
    const navigate = useNavigate();
    return (
      <button
        onClick={() => void navigate("/job-finder/discovery")}
        type="button"
      >
        Go
      </button>
    );
  }
  render(
    <MemoryRouter initialEntries={["/job-finder/home"]}>
      <nav aria-label="Sidebar">
        <SpeedTip />
      </nav>
      <Go />
      <Routes>
        <Route element={<Where />} path="*" />
      </Routes>
    </MemoryRouter>,
  );
  await waitForTip();
  const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
  expect(within(sidebar).getByText(/Run more at once/u)).toBeTruthy();
  // Not a toast: nothing is placed over the title bar or the page.
  expect(document.querySelector("[data-toast]")).toBeNull();
  const note = document.querySelector("[data-speed-tip]");
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(screen.getByTestId("where").textContent).toBe("/job-finder/discovery");
  // The same note, not a new one raised over the next screen.
  expect(document.querySelector("[data-speed-tip]")).toBe(note);
  expect(screen.getAllByText(/Run more at once/u)).toHaveLength(1);
});

test("on the icon rail the tip is one icon whose name and tooltip keep the words", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderTip(true);
  await waitForTip();
  const icon = screen.getByRole("button", {
    name: "Run more at once: open the Speed setting",
  });
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
  fireEvent.click(icon);
  expect(screen.getByTestId("where").textContent).toBe(
    "/job-finder/settings#settings-speed",
  );
  expect(
    screen.queryByRole("button", {
      name: "Run more at once: open the Speed setting",
    }),
  ).toBeNull();
});

function renderInSidebarBox(roomPx: number, collapsed = false) {
  render(
    <MemoryRouter initialEntries={["/job-finder/home"]}>
      <div data-testid="box" style={{ position: "relative" }}>
        <nav aria-label="Sidebar">
          <button type="button">Applications</button>
        </nav>
        <SpeedTip collapsed={collapsed} />
      </div>
      <Routes>
        <Route element={<Where />} path="*" />
      </Routes>
    </MemoryRouter>,
  );
  const box = screen.getByTestId("box");
  const last = screen.getByRole("button", { name: "Applications" });
  const rect = (top: number, bottom: number) =>
    ({ top, bottom, height: bottom - top }) as DOMRect;
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(rect(0, 400));
  vi.spyOn(last, "getBoundingClientRect").mockReturnValue(
    rect(0, 400 - roomPx),
  );
}

test("the tip waits for another launch rather than cover a destination", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderInSidebarBox(30);
  await waitForTip();
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
  // Not shown, so not spent: a taller window shows it next time.
  expect(localStorage.getItem("nestor.speed-tip-seen-v1")).toBeNull();
  cleanup();
  renderInSidebarBox(200);
  await waitForTip();
  expect(screen.getByText(/Run more at once/u)).toBeTruthy();
  // It lies over the box's free foot; it takes no room from the list.
  expect(
    document.querySelector("[data-speed-tip-region]")?.className,
  ).toContain("absolute");
});

test("focus on the tip holds it, like the pointer", async () => {
  install({ memoryGb: 31.8, cores: 16 });
  renderTip();
  await waitForTip();
  const link = screen.getByRole("button", { name: "Speed setting" });
  fireEvent.focus(link);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(screen.getByText(/Run more at once/u)).toBeTruthy();
  fireEvent.blur(link);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12_000);
  });
  expect(screen.queryByText(/Run more at once/u)).toBeNull();
});
