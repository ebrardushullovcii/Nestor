// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import {
  createMemoryRouter,
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { JobChange, JobDetail, JobFinderSettings } from "@nestor/contracts";
import { useKeptRouteHidden } from "@renderer/features/job-finder/lib/kept-route-visibility";
import {
  LIST_DETAIL_REGION_ID,
  ListDetailLayout,
  ListPane,
  ListRowFrame,
  NO_SELECTION,
  useJobDetail,
  useListDetailRegionId,
} from "@renderer/features/job-lists";
import { useStoredSettings } from "@renderer/features/profile-store/use-stored-settings";
import { SettingsLeaveGuard } from "@renderer/features/job-finder/screens/settings/settings-leave-guard";
import { JobFinderKeptRoutesOutlet } from "./job-finder-kept-routes";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const NavigableRequest = globalThis.Request;
  if (NavigableRequest) {
    class TestRequest extends NavigableRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        if (!init) {
          super(input);
          return;
        }
        const stripped: RequestInit = { ...init };
        delete stripped.signal;
        super(input, stripped);
      }
    }
    globalThis.Request = TestRequest as typeof Request;
  }
});

afterEach(() => {
  cleanup();
  renders.mockClear();
});

const renders = vi.fn<(name: string) => void>();

function Counter(props: { name: string }) {
  renders(props.name);
  const [count, setCount] = useState(0);
  const hidden = useKeptRouteHidden();
  const location = useLocation();
  return (
    <section>
      <h1>{props.name}</h1>
      <button onClick={() => setCount((value) => value + 1)} type="button">
        {`${props.name} count ${count}`}
      </button>
      <p>{`${props.name} hidden ${String(hidden)}`}</p>
      <output aria-label={`${props.name} navigation key`}>
        {location.key}
      </output>
    </section>
  );
}

function LocationKey() {
  const location = useLocation();
  return (
    <output aria-label="Shortlisted navigation key">{location.key}</output>
  );
}

function StaticPane() {
  renders("Shortlisted");
  return (
    <section>
      <LocationKey />
    </section>
  );
}

function Nav() {
  const navigate = useNavigate();
  return (
    <nav>
      <button
        onClick={() => void navigate("/job-finder/discovery?resumeMode=edit")}
        type="button"
      >
        request resume mode
      </button>
      <button
        onClick={() => void navigate("/job-finder/discovery")}
        type="button"
      >
        go find jobs
      </button>
      <button
        onClick={() => void navigate("/job-finder/review-queue")}
        type="button"
      >
        go shortlisted
      </button>
      <button onClick={() => void navigate("/job-finder/home")} type="button">
        go home
      </button>
      <button
        onClick={() => void navigate("/job-finder/applications")}
        type="button"
      >
        go applications
      </button>
      <button
        onClick={() => void navigate("/job-finder/settings")}
        type="button"
      >
        go settings
      </button>
      <button
        onClick={() => void navigate("/job-finder/applications?jobId=42")}
        type="button"
      >
        open application 42
      </button>
      <button
        onClick={() => void navigate("/job-finder/review-queue?tab=approved")}
        type="button"
      >
        open approved tab
      </button>
      <button
        onClick={() => void navigate("/job-finder/discovery?job=42")}
        type="button"
      >
        open find job 42
      </button>
      <button
        onClick={() => void navigate("/job-finder/settings#settings-ai-behavior")}
        type="button"
      >
        open settings ai
      </button>
      <button onClick={() => void navigate(-1)} type="button">
        go back
      </button>
      <button
        onClick={() => void navigate("/job-finder/profile/setup")}
        type="button"
      >
        go setup
      </button>
    </nav>
  );
}

function renderApp() {
  render(
    <MemoryRouter initialEntries={["/job-finder/discovery"]}>
      <Routes>
        <Route
          element={
            <>
              <Nav />
              <JobFinderKeptRoutesOutlet
                context={null}
                fallback={<p>Opening</p>}
                readyMarker={null}
              />
            </>
          }
          path="/job-finder"
        >
          <Route element={<Counter name="Find jobs" />} path="discovery" />
          <Route element={<StaticPane />} path="review-queue" />
          <Route element={<Counter name="Home" />} path="home" />
          <Route element={<Counter name="Applications" />} path="applications" />
          <Route element={<Counter name="Settings" />} path="settings" />
          <Route element={<Counter name="Setup" />} path="profile/setup" />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("JobFinderKeptRoutesOutlet", () => {
  it("passes a new navigation key for a repeated explicit request with an identical URL", () => {
    renderApp();
    fireEvent.click(screen.getByText("request resume mode"));
    const before = screen.getByLabelText(
      "Find jobs navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("request resume mode"));
    expect(
      screen.getByLabelText("Find jobs navigation key").textContent,
    ).not.toBe(before);
  });
  it("does not re-render the kept pane on an ordinary return to the same URL", () => {
    renderApp();
    const originalKey = screen.getByLabelText(
      "Find jobs navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("go home"));
    // Count the cached pane separately from its location observer, which React
    // Router can notify on navigation even when the retained value is unchanged.
    const before = renders.mock.calls.filter(
      ([name]) => name === "Shortlisted",
    ).length;
    fireEvent.click(screen.getByText("go shortlisted"));
    const afterFirst = renders.mock.calls.filter(
      ([name]) => name === "Shortlisted",
    ).length;
    expect(afterFirst).toBeGreaterThan(before);
    const firstKey = screen.getByLabelText(
      "Shortlisted navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("go home"));
    const beforeReturn = renders.mock.calls.filter(
      ([name]) => name === "Shortlisted",
    ).length;
    fireEvent.click(screen.getByText("go shortlisted"));
    expect(
      screen.getByLabelText("Shortlisted navigation key").textContent,
    ).toBe(firstKey);
    expect(
      renders.mock.calls.filter(([name]) => name === "Shortlisted"),
    ).toHaveLength(beforeReturn);
    fireEvent.click(screen.getByText("go find jobs"));
    expect(screen.getByLabelText("Find jobs navigation key").textContent).toBe(
      originalKey,
    );
  });
  it("keeps Find jobs, Home, Applications and Settings mounted while unkept Setup remounts fresh", () => {
    renderApp();
    fireEvent.click(screen.getByText("Find jobs count 0"));
    expect(screen.getByText("Find jobs count 1")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByText("go home"));
    });
    expect(screen.getByText("Find jobs hidden true")).toBeTruthy();
    const frame = screen
      .getByText("Find jobs count 1")
      .closest("[data-kept-route]");
    expect(frame?.getAttribute("data-kept-route")).toBe("hidden");
    expect(frame?.hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByText("Home count 0"));
    expect(screen.getByText("Home count 1")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByText("go applications"));
    });
    expect(screen.getByText("Home hidden true")).toBeTruthy();
    fireEvent.click(screen.getByText("Applications count 0"));
    expect(screen.getByText("Applications count 1")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByText("go settings"));
    });
    expect(screen.getByText("Applications hidden true")).toBeTruthy();
    fireEvent.click(screen.getByText("Settings count 0"));
    expect(screen.getByText("Settings count 1")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByText("go setup"));
    });
    expect(screen.getByText("Settings hidden true")).toBeTruthy();
    fireEvent.click(screen.getByText("Setup count 0"));
    expect(screen.getByText("Setup count 1")).toBeTruthy();

    act(() => {
      fireEvent.click(screen.getByText("go find jobs"));
    });
    // Kept routes keep their state; Setup, not kept, is gone.
    expect(screen.getByText("Find jobs count 1")).toBeTruthy();
    expect(screen.getByText("Find jobs hidden false")).toBeTruthy();
    expect(screen.getByText("Home count 1")).toBeTruthy();
    expect(screen.getByText("Applications count 1")).toBeTruthy();
    expect(screen.getByText("Settings count 1")).toBeTruthy();
    expect(screen.queryByText(/^Setup count/)).toBeNull();

    act(() => {
      fireEvent.click(screen.getByText("go setup"));
    });
    // Setup mounts fresh per visit.
    expect(screen.getByText("Setup count 0")).toBeTruthy();
  });

  it("keeps a hidden screen in the box it was shown in, so showing it moves nothing", () => {
    // jsdom lays nothing out: give the shown frame a place and a size.
    const box = {
      offsetTop: 54,
      offsetLeft: 16,
      offsetWidth: 1192,
      offsetHeight: 729,
    };
    const spies = Object.entries(box).map(([key, value]) =>
      vi
        .spyOn(HTMLElement.prototype, key as keyof typeof box, "get")
        .mockReturnValue(value),
    );
    try {
      renderApp();
      act(() => {
        fireEvent.click(screen.getByText("go home"));
      });
      const frame = screen
        .getByText("Find jobs count 0")
        .closest<HTMLElement>("[data-kept-route]");
      expect(frame?.dataset.keptRoute).toBe("hidden");
      // Not pinned to the corner of the scroll area: where it was shown.
      expect(frame?.style.position).toBe("absolute");
      expect(frame?.style.top).toBe("54px");
      expect(frame?.style.left).toBe("16px");
      expect(frame?.style.width).toBe("1192px");
      expect(frame?.style.height).toBe("729px");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("passes a new navigation key for repeated query and hash targets while browser Back keeps the same key", () => {
    renderApp();

    // Repeated ?jobId=42 on Applications
    fireEvent.click(screen.getByText("open application 42"));
    const appKey1 = screen.getByLabelText(
      "Applications navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("go home"));
    fireEvent.click(screen.getByText("go back"));
    expect(
      screen.getByLabelText("Applications navigation key").textContent,
    ).toBe(appKey1);
    fireEvent.click(screen.getByText("go home"));
    fireEvent.click(screen.getByText("open application 42"));
    expect(
      screen.getByLabelText("Applications navigation key").textContent,
    ).not.toBe(appKey1);

    // Repeated ?tab=approved on Shortlisted
    fireEvent.click(screen.getByText("open approved tab"));
    const shortlistKey1 = screen.getByLabelText(
      "Shortlisted navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("go home"));
    fireEvent.click(screen.getByText("open approved tab"));
    expect(
      screen.getByLabelText("Shortlisted navigation key").textContent,
    ).not.toBe(shortlistKey1);

    // Repeated ?job=42 on Find jobs
    fireEvent.click(screen.getByText("open find job 42"));
    const findKey1 = screen.getByLabelText(
      "Find jobs navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("go home"));
    fireEvent.click(screen.getByText("open find job 42"));
    expect(
      screen.getByLabelText("Find jobs navigation key").textContent,
    ).not.toBe(findKey1);

    // Repeated #settings-ai-behavior on Settings
    fireEvent.click(screen.getByText("open settings ai"));
    const settingsKey1 = screen.getByLabelText(
      "Settings navigation key",
    ).textContent;
    fireEvent.click(screen.getByText("go home"));
    fireEvent.click(screen.getByText("open settings ai"));
    expect(
      screen.getByLabelText("Settings navigation key").textContent,
    ).not.toBe(settingsKey1);
  });

  it("keeps detail region ids unique across Applications -> Find jobs -> Shortlisted -> Needs you and resolves visible aria-controls to the visible panel", () => {
    const previousObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;

    function DetailBox(props: { screenName: string; activeId: number }) {
      const detailId = useListDetailRegionId();
      return (
        <section
          aria-label={`${props.screenName} details`}
          data-screen-detail={props.screenName}
          id={detailId}
        >
          {`${props.screenName} row ${props.activeId}`}
        </section>
      );
    }

    function ListRoute(props: {
      screenName: string;
      detailId?: string;
    }) {
      const [activeId, setActiveId] = useState(1);
      const rows = [
        { id: 1, title: `${props.screenName} item 1` },
        { id: 2, title: `${props.screenName} item 2` },
      ];
      return (
        <ListDetailLayout
          {...(props.detailId ? { detailId: props.detailId } : {})}
          detail={<DetailBox activeId={activeId} screenName={props.screenName} />}
          list={
            <ListPane
              activeId={activeId}
              empty={<p>Empty</p>}
              hasMore={false}
              label={`${props.screenName} list`}
              loading={false}
              onLoadMore={() => undefined}
              onSelectionChange={() => undefined}
              renderRow={(row, state) => (
                <ListRowFrame
                  {...state}
                  id={row.id}
                  meta="Acme"
                  onActivate={setActiveId}
                  onToggle={() => undefined}
                  title={row.title}
                />
              )}
              rows={rows}
              selectedCount={0}
              selection={NO_SELECTION}
              total={rows.length}
              totalCapped={false}
            />
          }
        />
      );
    }

    function RouteNav() {
      const navigate = useNavigate();
      return (
        <nav>
          <button
            onClick={() => void navigate("/job-finder/applications")}
            type="button"
          >
            nav applications
          </button>
          <button
            onClick={() => void navigate("/job-finder/discovery")}
            type="button"
          >
            nav find
          </button>
          <button
            onClick={() => void navigate("/job-finder/review-queue")}
            type="button"
          >
            nav shortlisted
          </button>
          <button
            onClick={() => void navigate("/job-finder/actions")}
            type="button"
          >
            nav needs-you
          </button>
        </nav>
      );
    }

    function assertUniqueVisibleControl(expectedScreen: string, expectedId?: string) {
      const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
      const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
      expect(duplicates).toEqual([]);

      const visibleSelectedRows = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-list-row-id] [aria-controls][aria-current="true"]',
        ),
      ].filter((el) => !el.closest('[data-kept-route="hidden"]'));
      expect(visibleSelectedRows).toHaveLength(1);
      const controlId = visibleSelectedRows[0]!.getAttribute("aria-controls");
      expect(controlId).toBeTruthy();
      if (expectedId) expect(controlId).toBe(expectedId);
      const target = document.getElementById(controlId!);
      expect(target).not.toBeNull();
      expect(target?.closest('[data-kept-route="hidden"]')).toBeNull();
      expect(target?.getAttribute("data-screen-detail")).toBe(expectedScreen);
    }

    try {
      render(
        <MemoryRouter initialEntries={["/job-finder/applications"]}>
          <Routes>
            <Route
              element={
                <>
                  <RouteNav />
                  <JobFinderKeptRoutesOutlet
                    context={null}
                    fallback={<p>Opening</p>}
                    readyMarker={null}
                  />
                </>
              }
              path="/job-finder"
            >
              <Route
                element={
                  <ListRoute
                    detailId="applications-list-detail"
                    screenName="Applications"
                  />
                }
                path="applications"
              />
              <Route
                element={
                  <ListRoute
                    detailId="find-jobs-list-detail"
                    screenName="Find jobs"
                  />
                }
                path="discovery"
              />
              <Route
                element={
                  <ListRoute
                    detailId="shortlisted-list-detail"
                    screenName="Shortlisted"
                  />
                }
                path="review-queue"
              />
              <Route
                element={
                  <ListRoute
                    detailId={LIST_DETAIL_REGION_ID}
                    screenName="Needs you"
                  />
                }
                path="actions"
              />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      assertUniqueVisibleControl("Applications", "applications-list-detail");

      act(() => {
        fireEvent.click(screen.getByText("nav find"));
      });
      assertUniqueVisibleControl("Find jobs", "find-jobs-list-detail");

      act(() => {
        fireEvent.click(screen.getByText("nav shortlisted"));
      });
      assertUniqueVisibleControl("Shortlisted", "shortlisted-list-detail");

      act(() => {
        fireEvent.click(screen.getByText("nav needs-you"));
      });
      // Needs you keeps id="list-detail" while all three kept routes remain mounted behind it.
      assertUniqueVisibleControl("Needs you", LIST_DETAIL_REGION_ID);
    } finally {
      globalThis.IntersectionObserver = previousObserver;
    }
  });

  it("defers useJobDetail and useStoredSettings refreshes while hidden and refreshes immediately on return", async () => {
    const listeners = new Set<(change: JobChange) => void>();
    let jobTitle = "Initial Role";
    let theme: JobFinderSettings["appearanceTheme"] = "light";
    const getJobCalls = vi.fn(({ id }: { id: number }) =>
      Promise.resolve({
        id,
        title: jobTitle,
        company: "Acme",
        location: "Remote",
        stage: "found",
      } as unknown as JobDetail),
    );
    const getSettingsCalls = vi.fn(() =>
      Promise.resolve({
        appearanceTheme: theme,
      } as unknown as JobFinderSettings),
    );

    const previousNestor = window.nestor;
    Object.assign(window, {
      nestor: {
        jobs: {
          run: (name: string, input: { id?: number }) => {
            if (name === "get_job") return getJobCalls({ id: input.id! });
            if (name === "get_settings") return getSettingsCalls();
            return Promise.resolve(null);
          },
          onChange: (listener: (change: JobChange) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
    });

    function DetailRoute() {
      const { job } = useJobDetail(7);
      return <output aria-label="Job detail title">{job?.title ?? ""}</output>;
    }

    function SettingsRoute() {
      const { settings } = useStoredSettings();
      return (
        <output aria-label="Settings theme">
          {settings?.appearanceTheme ?? ""}
        </output>
      );
    }

    try {
      render(
        <MemoryRouter initialEntries={["/job-finder/discovery"]}>
          <Routes>
            <Route
              element={
                <>
                  <Nav />
                  <JobFinderKeptRoutesOutlet
                    context={null}
                    fallback={<p>Opening</p>}
                    readyMarker={null}
                  />
                </>
              }
              path="/job-finder"
            >
              <Route element={<DetailRoute />} path="discovery" />
              <Route element={<SettingsRoute />} path="settings" />
              <Route element={<Counter name="Home" />} path="home" />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      await waitFor(() =>
        expect(screen.getByLabelText("Job detail title").textContent).toBe(
          "Initial Role",
        ),
      );
      expect(getJobCalls).toHaveBeenCalledTimes(1);

      act(() => {
        fireEvent.click(screen.getByText("go settings"));
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Settings theme").textContent).toBe(
          "light",
        ),
      );
      expect(getSettingsCalls).toHaveBeenCalledTimes(1);

      // Hide both Discovery and Settings by visiting Home.
      act(() => {
        fireEvent.click(screen.getByText("go home"));
      });

      // Emit changes while hidden: zero IPC calls off-screen.
      jobTitle = "Updated Role";
      theme = "dark";
      act(() => {
        for (const listener of listeners) {
          listener({
            cause: "settings",
            ids: null,
            searchId: null,
            stages: ["found"],
          });
        }
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(getJobCalls).toHaveBeenCalledTimes(1);
      expect(getSettingsCalls).toHaveBeenCalledTimes(1);

      // Returning to Find jobs refreshes immediately.
      act(() => {
        fireEvent.click(screen.getByText("go find jobs"));
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Job detail title").textContent).toBe(
          "Updated Role",
        ),
      );
      expect(getJobCalls).toHaveBeenCalledTimes(2);
      // Settings is still hidden, so still zero extra get_settings calls.
      expect(getSettingsCalls).toHaveBeenCalledTimes(1);

      // Returning to Settings refreshes immediately.
      act(() => {
        fireEvent.click(screen.getByText("go settings"));
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Settings theme").textContent).toBe(
          "dark",
        ),
      );
      expect(getSettingsCalls).toHaveBeenCalledTimes(2);
    } finally {
      Object.assign(window, { nestor: previousNestor });
    }
  });

  it("resets kept Settings drafts when leaving without saving and never blocks other routes while hidden", async () => {
    function DraftSettings() {
      const [draft, setDraft] = useState("saved");
      const dirty = draft !== "saved";
      return (
        <section>
          <SettingsLeaveGuard
            dirtySections={
              dirty
                ? [
                    {
                      anchorId: "settings-ai-behavior",
                      label: "AI",
                      order: 0,
                      isSaving: false,
                      isSaveDisabled: false,
                      save: () => Promise.resolve(true),
                      saveLabel: "Save AI",
                    },
                  ]
                : []
            }
          />
          <input
            aria-label="Settings draft"
            onChange={(event) => setDraft(event.target.value)}
            value={draft}
          />
        </section>
      );
    }

    function Shell() {
      return (
        <>
          <Nav />
          <JobFinderKeptRoutesOutlet
            context={null}
            fallback={<p>Opening</p>}
            readyMarker={null}
          />
        </>
      );
    }

    const router = createMemoryRouter(
      [
        {
          path: "/job-finder",
          element: <Shell />,
          children: [
            { path: "settings", element: <DraftSettings /> },
            { path: "discovery", element: <Counter name="Find jobs" /> },
            { path: "home", element: <Counter name="Home" /> },
          ],
        },
      ],
      { initialEntries: ["/job-finder/settings"] },
    );

    render(<RouterProvider router={router} />);
    const input = screen.getByLabelText<HTMLInputElement>("Settings draft");
    fireEvent.change(input, { target: { value: "unsaved edit" } });
    expect(input.value).toBe("unsaved edit");

    // Attempting to leave opens the confirmation dialog.
    fireEvent.click(screen.getByText("go find jobs"));
    const discard = await screen.findByRole("button", {
      name: "Discard and leave",
    });
    fireEvent.click(discard);

    await waitFor(() =>
      expect(screen.getByText("Find jobs hidden false")).toBeTruthy(),
    );

    // Navigating between other routes works cleanly while Settings is kept hidden.
    fireEvent.click(screen.getByText("go home"));
    await waitFor(() =>
      expect(screen.getByText("Home hidden false")).toBeTruthy(),
    );

    // Returning to Settings shows a clean form with no stale unsaved draft.
    fireEvent.click(screen.getByText("go settings"));
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>("Settings draft").value,
      ).toBe("saved"),
    );
  });
});
