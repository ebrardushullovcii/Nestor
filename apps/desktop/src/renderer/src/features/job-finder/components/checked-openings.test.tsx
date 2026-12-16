// @vitest-environment jsdom
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JobCommandOutput } from "@nestor/contracts";
import { CheckedOpenings } from "./checked-openings";
import { useOpeningActions } from "./source-openings";

type Preview = JobCommandOutput<"preview_source_lead">;
type Check = Preview | "checking" | "failed";
const site = (label: string) => ({
  label,
  url: `https://boards.test/${label}`,
});
const oak = site("Oak");
const ash = site("Ash");
const elm = site("Elm");
const role = (
  title: string,
  url: string | null,
  savedJobId: number | null = null,
) => ({
  title,
  location: "Vienna",
  url,
  savedJobId,
  postedAt: null,
});
const preview = (...openings: Preview["openings"]): Preview => ({
  checkedAt: "2026-12-12T09:00:00Z",
  count: openings.length,
  warning: null,
  evidence: "feed",
  openings,
});
const shared = "https://jobs.test/1";
const oakJobs = preview(
  role("Analyst", shared),
  role("Analyst", shared),
  role("Designer", oak.url + "/2", 52),
  role("Writer", null),
  role("Director", oak.url + "/4"),
  role("Researcher", oak.url + "/5"),
  role("Tester", oak.url + "/6"),
);
const results = new Map<string, Check>([
  [oak.url, oakJobs],
  [ash.url, preview({ ...role("Analyst", shared), location: "Berlin" })],
  [elm.url, preview(role("Engineer", elm.url + "/1"))],
  ["https://boards.test/other", preview(role("Not selected", shared))],
]);

function setup(checks = results, sites = [oak, ash, elm]) {
  const run = vi.fn();
  const visit = vi.fn();
  const open = vi.fn();
  Object.assign(window, { nestor: { jobs: { run } } });
  function Harness({ visible }: { visible: boolean }) {
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    async function perform(_action: string, operation: () => Promise<void>) {
      setBusy(true);
      setNotice("");
      try {
        await operation();
      } finally {
        setBusy(false);
      }
    }
    const opening = useOpeningActions(perform, setNotice, open);
    return visible ? (
      <>
        <p>{notice}</p>
        <CheckedOpenings
          sites={sites}
          results={checks}
          opening={opening}
          perform={perform}
          setNotice={setNotice}
          busy={busy}
          visit={visit}
        />
      </>
    ) : null;
  }
  const { rerender } = render(<Harness visible />);
  return {
    run,
    visit,
    open,
    reopen: () => {
      rerender(<Harness visible={false} />);
      rerender(<Harness visible />);
    },
  };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "nestor");
});
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const box = (name: string) =>
  screen.getByRole("checkbox", { name: "Select " + name });
const filter = (value: string) =>
  fireEvent.change(screen.getByRole("searchbox"), { target: { value } });

it("compares repeated titles by site without combining distinct openings or losing selections", async () => {
  const first = oak.url + "/senior/1";
  const second = oak.url + "/senior/2";
  const other = ash.url + "/senior";
  const checks = new Map<string, Check>([
    [
      oak.url,
      preview(
        { ...role("Engineer", first), postedAt: "2026-12-12T08:00:00Z" },
        {
          ...role("Engineer", second),
          location: "Oslo",
          postedAt: "2026-12-05T08:00:00Z",
        },
      ),
    ],
    [ash.url, preview(role("Engineer", other))],
  ]);
  const { run } = setup(checks, [oak, ash]);
  expect(screen.getByText(/2 titles · 3 postings/)).toBeDefined();
  expect(box("Engineer at Ash")).toBeDefined();
  click("See 2 postings for Engineer at Oak");
  expect(screen.queryByText(/at Ash/)).toBeNull();
  fireEvent.click(box("Engineer at Oak, Oslo"));
  click("All titles");
  expect(screen.getByText("2 postings · 1 selected")).toBeDefined();
  filter("Vienna Oak");
  expect(box("Engineer at Oak").getAttribute("aria-checked")).toBe("false");
  expect(run).not.toHaveBeenCalled();
  click("Selected (1)");
  expect(screen.getByText(/Oak · Oslo/)).toBeDefined();
  run.mockResolvedValue({
    saved: [{ url: second, id: 544, added: true }],
    missing: [],
  });
  click("Save 1 to Found");
  await screen.findByText("1 saved to Found.");
  expect(run.mock.calls).toEqual([
    ["save_source_openings", { url: oak.url, openingUrls: [second] }],
  ]);
});

it("filters locally across selected boards and keeps picks when inspecting a listing", () => {
  const { run, visit, reopen } = setup();
  expect(screen.getByText("1–5 of 8")).toBeDefined();
  expect(screen.getAllByText("Analyst")).toHaveLength(1);
  expect(
    screen.queryByRole("checkbox", { name: /Writer|Designer/ }),
  ).toBeNull();
  click("Unsaved");
  expect(screen.queryByText("Designer")).toBeNull();
  fireEvent.click(box("Analyst at Oak"));
  filter("ash BERLIN analyst");
  expect(screen.queryByText(/Vienna/)).toBeNull();
  expect(box("Analyst at Ash").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(box("Analyst at Ash"));
  filter("Not selected");
  expect(screen.getByText(/No openings match/)).toBeDefined();
  click("Selected (2)");
  expect(screen.getAllByText("Analyst")).toHaveLength(2);
  expect(visit).not.toHaveBeenCalled();
  click("Open Analyst at Ash");
  expect(visit).toHaveBeenCalledWith(shared);
  reopen();
  click("Selected (2)");
  expect(box("Analyst at Oak").getAttribute("aria-checked")).toBe("true");
  click("All");
  click("Open site for Writer at Oak");
  expect(visit).toHaveBeenLastCalledWith(oak.url);
  expect(run).not.toHaveBeenCalled();
});

it("groups exact picks across pages, continues after failure and retries only unconfirmed pairs", async () => {
  const { run, open } = setup();
  const tester = oak.url + "/6";
  const engineer = elm.url + "/1";
  const job = (url: string, id: number, added = true) => ({
    url,
    id,
    added,
    stage: "found",
  });
  run
    .mockResolvedValueOnce({ saved: [job(shared, 7)], missing: [tester] })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ saved: [job(engineer, 41, false)], missing: [] })
    .mockResolvedValueOnce({ saved: [job(tester, 8)], missing: [] })
    .mockResolvedValueOnce({ saved: [job(shared, 9)], missing: [] })
    .mockResolvedValueOnce({ id: 9, stage: "shortlisted" });
  fireEvent.click(box("Analyst at Oak"));
  click("Next openings");
  fireEvent.click(box("Tester at Oak"));
  fireEvent.click(box("Analyst at Ash"));
  fireEvent.click(box("Engineer at Elm"));
  filter("Tester");
  expect(run).not.toHaveBeenCalled();
  click("Save 4 to Found");
  await screen.findByText(
    /1 saved to Found.*1 already saved.*2 couldn’t be saved/,
  );
  expect(screen.getByText(/didn’t return this opening/)).toBeDefined();
  expect(screen.getByText(/Couldn’t save from this site/)).toBeDefined();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(run.mock.calls).toEqual([
    ["save_source_openings", { url: oak.url, openingUrls: [shared, tester] }],
    ["save_source_openings", { url: ash.url, openingUrls: [shared] }],
    ["save_source_openings", { url: elm.url, openingUrls: [engineer] }],
  ]);
  click("Retry 2 selected");
  await screen.findByText("2 saved to Found.");
  expect(run.mock.calls.slice(3)).toEqual([
    ["save_source_openings", { url: oak.url, openingUrls: [tester] }],
    ["save_source_openings", { url: ash.url, openingUrls: [shared] }],
  ]);
  expect(
    screen.getAllByRole("button", { name: /View saved job/ }),
  ).toHaveLength(5);
  expect(
    screen
      .getAllByRole("button", { name: /View saved job/ })[0]
      ?.getAttribute("aria-label"),
  ).toBe("View saved job Analyst at Ash");
  click("View saved job Analyst at Ash");
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("/job-finder/review-queue?jobId=9"),
  );
  expect(run).toHaveBeenLastCalledWith("get_job", { id: 9 });
});

it("shows unverified cards, keeps unreadable selections on recheck and retries only those URLs", async () => {
  const rows = new Map<string, Check>([
    [
      oak.url,
      {
        ...preview({ ...role("Writer", shared), unverified: true }),
        count: null,
        evidence: "page",
      },
    ],
  ]);
  const { run, reopen } = setup(rows, [oak]);
  expect(screen.getByText(/0 of 1 site verified/)).toBeDefined();
  expect(screen.getByText(/Unverified link/)).toBeDefined();
  fireEvent.click(box("Writer at Oak"));
  run.mockResolvedValueOnce({
    saved: [],
    missing: [],
    failed: [{ url: shared, reason: "Listing read returned HTTP 503." }],
  });
  click("Save 1 to Found");
  await screen.findByText("Listing read returned HTTP 503.");
  rows.set(oak.url, preview());
  reopen();
  click("Selected (1)");
  expect(box("Writer at Oak").getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("Listing read returned HTTP 503.")).toBeDefined();
  run.mockResolvedValueOnce({
    saved: [{ url: shared, id: 8, added: true }],
    missing: [],
  });
  click("Retry 1 selected");
  await screen.findByText("1 saved to Found.");
  expect(run).toHaveBeenLastCalledWith("save_source_openings", {
    url: oak.url,
    openingUrls: [shared],
  });
  expect(
    screen.getByRole("button", { name: "View saved job Writer at Oak" }),
  ).toBeDefined();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("distinguishes boards with the same label and prevents repeat clicks while saving", async () => {
  const { run } = setup(results, [oak, { ...ash, label: oak.label }]);
  filter("analyst");
  fireEvent.click(box("Analyst at Oak · boards.test/Ash"));
  expect(
    box("Analyst at Oak · boards.test/Oak").getAttribute("aria-checked"),
  ).toBe("false");
  let finish!: () => void;
  run.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ saved: [], missing: [shared] });
      }),
  );
  click("Save 1 to Found");
  click("Saving jobs · Site 1 of 1…");
  expect(run.mock.calls).toEqual([
    ["save_source_openings", { url: ash.url, openingUrls: [shared] }],
  ]);
  finish();
  await screen.findByRole("button", { name: "Retry 1 selected" });
  expect(screen.getByText(/1 couldn’t be saved/)).toBeDefined();
});

it("never saves a hidden pick after its board leaves the selection and follows an existing job", async () => {
  const selected = [oak, ash];
  const { run, open, reopen } = setup(results, selected);
  filter("analyst");
  fireEvent.click(box("Analyst at Oak"));
  fireEvent.click(box("Analyst at Ash"));
  selected.pop();
  reopen();
  click("Selected (1)");
  expect(screen.queryByText(/Berlin/)).toBeNull();
  run
    .mockResolvedValueOnce({
      saved: [{ url: shared, added: false, id: 10, stage: "found" }],
      missing: [],
    })
    .mockResolvedValueOnce({ id: 52, stage: "applied" });
  click("Save 1 to Found");
  await screen.findByText(/1 already saved/);
  expect(run.mock.calls).toEqual([
    ["save_source_openings", { url: oak.url, openingUrls: [shared] }],
  ]);
  click("View saved job Designer at Oak");
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("/job-finder/applications?jobId=52"),
  );
});

it("distinguishes unverified, incomplete and pending checks from known empty boards", () => {
  const checks = new Map<string, Check>([
    [oak.url, preview()],
    [ash.url, "failed"],
    [
      elm.url,
      { ...preview(), count: null, warning: "No feed", evidence: null },
    ],
    [site("Yew").url, "checking"],
  ]);
  const { run } = setup(checks, [oak, ash, elm, site("Yew"), site("Birch")]);
  expect(
    screen.getByText(
      /1 of 5 sites verified.*1 with no openings.*2 unverified.*1 checking.*1 unchecked/,
    ),
  ).toBeDefined();
  expect(screen.getByText(/Elm · No feed/)).toBeDefined();
  expect(screen.queryByText(/All selected sites reported/)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("reports an empty list only for confirmed empty sites", () => {
  const { run } = setup(new Map([[oak.url, preview()]]), [oak]);
  expect(
    screen.getByText("All selected sites reported no openings."),
  ).toBeDefined();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("shows the posting addresses when title and location alone cannot identify the job", async () => {
  const one = oak.url + "/one";
  const two = oak.url + "/two";
  const { run } = setup(
    new Map([[oak.url, preview(role("Designer", one), role("Designer", two))]]),
    [oak],
  );
  click("See 2 postings for Designer at Oak");
  expect(screen.getByText(one)).toBeDefined();
  expect(screen.getByText(two)).toBeDefined();
  fireEvent.click(box("Designer at Oak, Vienna · " + two));
  run.mockResolvedValue({
    saved: [{ url: two, id: 82, added: true }],
    missing: [],
  });
  click("Save 1 to Found");
  await screen.findByText("1 saved to Found.");
  expect(run.mock.calls).toEqual([
    ["save_source_openings", { url: oak.url, openingUrls: [two] }],
  ]);
});
