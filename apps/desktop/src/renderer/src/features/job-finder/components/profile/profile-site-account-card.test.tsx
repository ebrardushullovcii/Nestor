// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { JobSiteProfileState } from "@nestor/contracts";
import {
  describeSiteProfile,
  ProfileSiteAccountCard,
  siteSignedOutAt,
} from "./profile-site-account-card";

const site = {
  id: 7,
  label: "Example Jobs",
  url: "https://jobs.example.test/",
};
const follows = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const report = {
  account: "created",
  profile: "partial",
  resume: "uploaded",
  summary: "Created the account and filled most of the candidate profile.",
  updatedFields: ["Name", "Email", "Work history"],
  remaining: ["Salary expectation", "Notice period"],
  profileUrl: "https://jobs.example.test/me",
} satisfies JobSiteProfileState["report"];
const finished: JobSiteProfileState = {
  status: "finished",
  startedAt: "2026-12-14T09:00:00.000Z",
  reportedAt: "2026-12-14T09:05:00.000Z",
  reviewedAt: null,
  originalFileName: "Resume 2026.pdf",
  report,
  error: null,
};

let run: ReturnType<typeof vi.fn>;
let browserCommand: ReturnType<typeof vi.fn>;
beforeEach(() => {
  run = vi.fn();
  browserCommand = vi.fn(() => Promise.resolve());
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: { run, onChange: () => () => undefined },
      browser: { command: browserCommand },
    },
  });
});
afterEach(cleanup);

test("first use offers AI setup and a manual sign-in, says it never applies, and starts in the background", async () => {
  const running: JobSiteProfileState = {
    ...finished,
    status: "running",
    reportedAt: null,
    report: null,
  };
  run.mockResolvedValueOnce(running);
  render(<ProfileSiteAccountCard site={site} />);
  const card = screen.getByRole("region", {
    name: "Account and profile on this site",
  });
  expect(card.textContent).toContain("Not set up");
  expect(card.textContent).toMatch(
    /create an account or sign in with your saved\s+logins/u,
  );
  expect(card.textContent).toContain("sign in yourself first");
  expect(card.textContent).toContain("original resume");
  expect(card.textContent).toContain("never applies to a job");
  for (const button of within(card).getAllByRole("button"))
    expect(button.getAttribute("type")).toBe("button");
  expect(
    within(card).getByRole("button", { name: "Sign in yourself" }),
  ).toBeTruthy();

  fireEvent.click(within(card).getByRole("button", { name: "Set up with AI" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("setup_site_profile", { id: 7 }),
  );
  await within(card).findByRole("button", { name: "Stop" });
  expect(card.textContent).toContain("Setting up…");
  expect(within(card).getByRole("status").textContent).toContain(
    "Working in the browser since",
  );
  expect(
    within(card).getByRole("button", { name: "Watch in browser" }),
  ).toBeTruthy();
});

test("a surrounding form is never submitted by the card's controls", () => {
  const onSubmit = vi.fn((event: { preventDefault: () => void }) =>
    event.preventDefault(),
  );
  run.mockImplementation((name: string) =>
    Promise.resolve(name === "setup_site_profile" ? finished : true),
  );
  render(
    <form onSubmit={onSubmit}>
      <ProfileSiteAccountCard site={{ ...site, siteProfile: finished }} />
    </form>,
  );
  for (const name of ["Update with AI", "Open site profile", "Mark reviewed"])
    fireEvent.click(screen.getByRole("button", { name }));
  expect(onSubmit).not.toHaveBeenCalled();
});

test("running work can be stopped and a stopped run offers a retry", async () => {
  run.mockResolvedValueOnce(true);
  const { rerender } = render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: { ...finished, status: "running", report: null },
      }}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "Setting up…" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("stop_site_profile", { id: 7 }),
  );
  rerender(
    <ProfileSiteAccountCard
      site={{ ...site, siteProfile: { ...finished, status: "stopped" } }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain(
    "The site keeps any changes it already saved.",
  );
});

test("a failed run shows its error and a retry", () => {
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          status: "failed",
          report: null,
          reportedAt: null,
          error: "The site's sign-up page did not load.",
        },
      }}
    />,
  );
  expect(screen.getByText("Setup failed")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe(
    "The site's sign-up page did not load.",
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("the report puts what remains and the review first, then account, profile and resume, and marks only that report reviewed", async () => {
  run.mockResolvedValueOnce(true);
  render(
    <ProfileSiteAccountCard
      accountEmail="person@example.test"
      site={{ ...site, siteProfile: finished }}
    />,
  );
  const card = screen.getByTestId("site-account-card");
  const reportEl = screen.getByTestId("site-account-report");
  expect(reportEl.textContent).toContain("Account created");
  expect(reportEl.textContent).toContain("Incomplete");
  expect(reportEl.textContent).toContain("Original uploaded (Resume 2026.pdf)");
  expect(screen.getByText("Profile incomplete")).toBeTruthy();
  const missing = screen.getByRole("list", {
    name: "Still missing on the site",
  });
  expect(
    within(missing)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["Salary expectation", "Notice period"]);
  // Gaps and the review come before the actions and the report details.
  const markReviewed = screen.getByRole("button", { name: "Mark reviewed" });
  const update = screen.getByRole("button", { name: "Update with AI" });
  expect(follows(missing, markReviewed)).toBe(true);
  expect(follows(markReviewed, update)).toBe(true);
  expect(follows(update, reportEl)).toBe(true);
  // The email is the one setup is meant to use, not a confirmed identity.
  expect(within(reportEl).getByText("Intended email")).toBeTruthy();
  expect(within(reportEl).getByText("person@example.test")).toBeTruthy();
  expect(card.textContent).not.toMatch(/verified/iu);
  expect(card.textContent).not.toContain("Nestor can sign in");
  // The account row no longer borrows the report time as a creation time.
  expect(reportEl.textContent).not.toContain("Account created ·");
  // The saved list is the model's report, not a measured count.
  expect(reportEl.textContent).toContain("Fields reported as saved");
  expect(reportEl.textContent).not.toMatch(/saved \(\d+\)/u);
  expect(card.textContent).not.toMatch(/Still missing \(\d+\)/u);
  // One way to the site profile: the primary action.
  expect(
    screen.queryByRole("button", { name: "View profile on the site" }),
  ).toBeNull();
  expect(screen.getAllByRole("button", { name: /profile/u })).toHaveLength(1);

  fireEvent.click(markReviewed);
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("review_site_profile", {
      id: 7,
      reportedAt: "2026-12-14T09:05:00.000Z",
    }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull(),
  );
  expect(card.textContent).toContain("Reviewed");
});

test("without a saved profile link, the button promises only to open the job site", async () => {
  run.mockResolvedValueOnce(true);
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          reportedDuring: "application",
          report: { ...report, profileUrl: null },
        },
      }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Open site profile" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open job site" }));
  await waitFor(() => expect(run).toHaveBeenCalledWith("open_site_profile", { id: site.id }));
});

test("Open site profile asks the app, which reuses a parked tab", async () => {
  run.mockResolvedValueOnce(true);
  render(<ProfileSiteAccountCard site={{ ...site, siteProfile: finished }} />);
  fireEvent.click(screen.getByRole("button", { name: "Open site profile" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("open_site_profile", { id: 7 }),
  );
  expect(browserCommand).not.toHaveBeenCalled();
});

test("an earlier account creation is told apart from this report's time", () => {
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          reportedDuring: "application",
          creationReportedAt: "2026-12-10T08:00:00.000Z",
          report: { ...report, account: "signed_in", remaining: [] },
        },
      }}
    />,
  );
  const card = screen.getByTestId("site-account-card");
  expect(card.textContent).toContain("Reported during Apply");
  expect(screen.getByTestId("site-account-report").textContent).toContain(
    "Account creation reported",
  );
});

test("changing the current email never rewrites the address intended for the saved report", () => {
  render(
    <ProfileSiteAccountCard
      accountEmail="new@example.test"
      site={{ ...site, siteProfile: { ...finished, intendedEmail: "at-setup@example.test" } }}
    />,
  );
  expect(screen.getByText("Intended email").nextElementSibling?.textContent).toBe("at-setup@example.test");
  expect(screen.getByText("Selected now").nextElementSibling?.textContent).toBe("new@example.test");
});

test("the intended email stays visible while setup runs without repeating the intro", () => {
  render(
    <ProfileSiteAccountCard
      accountEmail="person@example.test"
      site={{
        ...site,
        siteProfile: { ...finished, status: "running", report: null },
      }}
    />,
  );
  const card = screen.getByTestId("site-account-card");
  expect(card.textContent).not.toContain("Nestor can sign in");
  expect(within(card).getByText("Intended email")).toBeTruthy();
  expect(within(card).getByText("person@example.test")).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(
    within(card).getByRole("button", { name: "Watch in browser" }),
  ).toBeTruthy();
});

test("a report reviewed before a newer run is shown as unreviewed", () => {
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          reviewedAt: "2026-12-13T09:00:00.000Z",
          report: {
            ...report,
            account: "signed_in",
            profile: "saved",
            remaining: [],
          },
        },
      }}
    />,
  );
  expect(screen.getByText("Ready to review")).toBeTruthy();
  expect(screen.getByText("Signed in")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Mark reviewed" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Update with AI" })).toBeTruthy();
});

test("open asks the app first and falls back to the site when nothing opened", async () => {
  run.mockResolvedValueOnce(false);
  render(<ProfileSiteAccountCard site={site} />);
  fireEvent.click(screen.getByRole("button", { name: "Sign in yourself" }));
  await waitFor(() =>
    expect(browserCommand).toHaveBeenCalledWith({
      type: "open",
      url: "https://jobs.example.test/",
    }),
  );
  expect(run).toHaveBeenCalledWith("open_site_profile", { id: 7 });
});

test("a stale review and a refused start explain themselves", async () => {
  run
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("Turn on browser use in Settings first."));
  render(<ProfileSiteAccountCard site={{ ...site, siteProfile: finished }} />);
  fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "A newer report arrived",
  );
  fireEvent.click(screen.getByRole("button", { name: "Update with AI" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "Turn on browser use in Settings first.",
    ),
  );
});

test("list status words stay honest about each state", () => {
  expect(describeSiteProfile(undefined).label).toBe("Not set up");
  expect(describeSiteProfile({ ...finished, status: "running" }).label).toBe(
    "Setting up…",
  );
  expect(
    describeSiteProfile({
      ...finished,
      report: { ...report, account: "sign_in_needed" },
    }).label,
  ).toBe("Sign-in needed");
  expect(describeSiteProfile(finished).label).toBe("Profile incomplete");
  expect(
    describeSiteProfile({
      ...finished,
      status: "stopped",
      report: null,
    }).label,
  ).toBe("Stopped");
  // An interrupted update (or a restart) keeps describing the last report.
  expect(
    describeSiteProfile({
      ...finished,
      status: "stopped",
      reviewedAt: finished.reportedAt,
      report: { ...report, profile: "saved", remaining: [] },
    }).label,
  ).toBe("Profile ready");
  expect(
    describeSiteProfile({
      ...finished,
      report: {
        ...report,
        profile: "saved",
        remaining: ["Optional portfolio URL"],
      },
    }).label,
  ).toBe("To review");
  expect(
    describeSiteProfile({
      ...finished,
      report: { ...report, profile: "unchanged", remaining: [] },
    }),
  ).toEqual({ label: "Ready to review", tone: "positive" });
  expect(
    describeSiteProfile({
      ...finished,
      reviewedAt: "2026-12-14T09:06:00.000Z",
      report: { ...report, profile: "unchanged", remaining: [] },
    }),
  ).toEqual({ label: "Profile ready", tone: "positive" });
  expect(
    describeSiteProfile({
      ...finished,
      report: { ...report, personStep: "Enter the emailed code on the open page." },
    }).label,
  ).toBe("Your step needed");
});

test("a setup step left for the person shows first and says Mark reviewed clears its Needs you reminder", async () => {
  run.mockResolvedValueOnce(true);
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          reportedDuring: "setup",
          report: {
            ...report,
            account: "sign_in_needed",
            personStep: "Confirm the code the site emailed you.",
          },
        },
      }}
    />,
  );
  const card = screen.getByRole("region", {
    name: "Account and profile on this site",
  });
  expect(card.id).toBe("site-7-account");
  expect(
    screen.getByTestId("site-account-person-step").textContent,
  ).toContain("Confirm the code the site emailed you.");
  expect(screen.getByTestId("site-account-reminder").textContent).toMatch(
    /Mark reviewed clears this reminder from Needs you/u,
  );
  const gaps = within(card).getByRole("list", { name: "Still missing on the site" });
  expect(follows(screen.getByTestId("site-account-person-step"), gaps)).toBe(true);
  expect(follows(gaps, within(card).getByRole("button", { name: "Mark reviewed" }))).toBe(true);
  expect(
    within(card).getByRole("button", { name: "Sign in yourself" }),
  ).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Mark reviewed" }));
  await waitFor(() =>
    expect(screen.queryByTestId("site-account-reminder")).toBeNull(),
  );
  expect(run).toHaveBeenCalledWith("review_site_profile", {
    id: 7,
    reportedAt: finished.reportedAt,
  });
  // The step stays readable after review, no longer as a warning.
  expect(screen.getByTestId("site-account-person-step")).toBeTruthy();
});

test("a sign-in needed counts as a step; reports from Apply, running or failed setups and plain gaps do not", () => {
  const cases: [JobSiteProfileState, boolean][] = [
    [
      {
        ...finished,
        report: { ...report, account: "sign_in_needed" },
      },
      true,
    ],
    [
      {
        ...finished,
        reportedDuring: "application",
        report: { ...report, personStep: "Verify your phone number." },
      },
      false,
    ],
    [
      {
        ...finished,
        status: "failed",
        error: "Stopped",
        report: { ...report, personStep: "Verify your phone number." },
      },
      false,
    ],
    [finished, false],
  ];
  for (const [siteProfile, reminds] of cases) {
    render(<ProfileSiteAccountCard site={{ ...site, siteProfile }} />);
    expect(Boolean(screen.queryByTestId("site-account-reminder"))).toBe(
      reminds,
    );
    cleanup();
  }
});

test("a search that found the site signed out after the report offers sign-in again; an older one does not", async () => {
  const ready: JobSiteProfileState = {
    ...finished,
    reviewedAt: "2026-12-14T09:06:00.000Z",
    report: { ...report, profile: "saved", remaining: [] },
  };
  const signedOut = {
    ...site,
    siteProfile: ready,
    health: "needs_sign_in" as const,
    lastSearchedAt: "2026-12-14T12:00:00.000Z",
  };
  expect(siteSignedOutAt(ready, signedOut)).toBe(signedOut.lastSearchedAt);
  expect(describeSiteProfile(ready, signedOut)).toEqual({
    label: "Signed out",
    tone: "warning",
  });
  // Searched before the account was reported: the report is newer.
  expect(
    describeSiteProfile(ready, {
      ...signedOut,
      lastSearchedAt: "2026-12-14T08:00:00.000Z",
    }).label,
  ).toBe("Profile ready");
  // A healthy search never marks it signed out.
  expect(
    describeSiteProfile(ready, { ...signedOut, health: "healthy" }).label,
  ).toBe("Profile ready");

  run.mockResolvedValueOnce(false);
  render(<ProfileSiteAccountCard site={signedOut} />);
  const card = screen.getByRole("region", {
    name: "Account and profile on this site",
  });
  expect(within(card).getByText("Signed out")).toBeTruthy();
  expect(within(card).getByRole("status").textContent).toContain(
    "found this site signed out",
  );
  expect(
    within(card).getByRole("button", { name: "Sign in again with AI" }),
  ).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Sign in yourself" }));
  await waitFor(() =>
    expect(browserCommand).toHaveBeenCalledWith({
      type: "open",
      url: "https://jobs.example.test/me",
    }),
  );
});

test("a created and saved profile reads Ready to review until the person marks it reviewed", async () => {
  run.mockResolvedValueOnce(true);
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          creationReportedAt: finished.reportedAt,
          report: { ...report, profile: "saved", remaining: [] },
        },
      }}
    />,
  );
  expect(screen.getByText("Ready to review")).toBeTruthy();
  expect(screen.getByText("Account created")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open site profile" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
  await screen.findByText("Profile ready");
  expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
});

test("a verification step after signup reads as unfinished and points to the site and to continuing setup", async () => {
  run.mockResolvedValueOnce(true);
  render(
    <ProfileSiteAccountCard
      site={{
        ...site,
        siteProfile: {
          ...finished,
          reportedDuring: "setup",
          creationReportedAt: finished.reportedAt,
          report: {
            ...report,
            account: "created",
            profile: "unknown",
            resume: "not_uploaded",
            remaining: ["Email verification"],
            personStep: "Enter the code the board emailed you on the open page.",
            profileUrl: null,
          },
        },
      }}
    />,
  );
  const card = screen.getByRole("region", {
    name: "Account and profile on this site",
  });
  expect(within(card).getByText("Your step needed")).toBeTruthy();
  expect(
    within(card).getByRole("list", { name: "Still missing on the site" }).textContent,
  ).toBe("Email verification");
  expect(within(card).getByRole("button", { name: "Continue with AI" })).toBeTruthy();
  expect(
    within(card).getByRole("button", { name: "Open site for your step" }),
  ).toBeTruthy();
  fireEvent.click(within(card).getByRole("button", { name: "Mark reviewed" }));
  // Once the person has taken the step, the report reads as an ordinary one.
  await within(card).findByRole("button", { name: "Update with AI" });
  expect(within(card).getByRole("button", { name: "Open job site" })).toBeTruthy();
  expect(within(card).getByRole("list", { name: "To review on the site" })).toBeTruthy();
});
