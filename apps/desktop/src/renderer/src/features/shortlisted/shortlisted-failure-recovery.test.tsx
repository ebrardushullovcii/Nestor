// @vitest-environment jsdom

import {
  ResumeDraftSchema,
  type FoundJob,
  type JobListQueryInput,
  type ResumeCommandInput,
  type ResumeCommandName,
} from "@nestor/contracts";
import {
  createPreferencesStore,
  createResumeStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createResumeCommandReads } from "@nestor/job-finder/resumes";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";
import { ShortlistedScreen } from "./shortlisted-screen";

let store: JobStore;
let runMock: ReturnType<typeof vi.fn>;

function job(n: number): FoundJob {
  return {
    title: `Staff Engineer ${n}`,
    company: `Northstar ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Lead platform architecture for Northstar ${n}.`,
  };
}

function makeDraft(jobId: number, label: string) {
  return ResumeDraftSchema.parse({
    id: `draft-${jobId}-${label}`,
    jobId: String(jobId),
    status: "draft",
    templateId: "classic_ats",
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="route-path">{location.pathname}</output>;
}

beforeEach(() => {
  store = openJobStore(":memory:");
  const preferences = createPreferencesStore(store);
  const resumes = createResumeStore(store);
  const reads = createResumeCommandReads(store, () => []);
  runMock = vi.fn(
    <K extends ResumeCommandName>(name: K, input: ResumeCommandInput<K>) => {
      if (name === "list_shortlisted")
        return Promise.resolve(reads.list(input as JobListQueryInput));
      if (name === "get_resume")
        return Promise.resolve(reads.get((input as { jobId: number }).jobId));
      if (name === "undo_resume_level") {
        const { jobId, changeId } = input as {
          jobId: number;
          changeId?: string;
        };
        return Promise.resolve(resumes.undoLevel(jobId, changeId));
      }
      if (name === "rewrite_resume") {
        const { jobId } = input as { jobId: number };
        return Promise.resolve(resumes.get(jobId));
      }
      return Promise.resolve(null);
    },
  );
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
        run: (name: string, input?: { id?: number }) => {
          if (name === "get_job")
            return Promise.resolve(store.getJob(input!.id!));
          if (name === "get_settings")
            return Promise.resolve(preferences.settings.read());
          if (name === "get_profile_goals")
            return Promise.resolve({ tailoringMode: "balanced" });
          if (name === "count_jobs")
            return Promise.resolve({
              total: store.countJobs(
                input as Parameters<JobStore["countJobs"]>[0],
              ),
            });
          return Promise.resolve(null);
        },
      },
      resumes: {
        run: runMock,
        preview: () =>
          Promise.resolve({ html: "<div>Resume preview</div>", pageCount: 1 }),
        exportPdf: () => Promise.resolve({ outputPath: null }),
        exportDocx: () => Promise.resolve({ outputPath: null }),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  store.close();
});

it("shows honest separated status counts, structured access/AI/cooldown/generation descriptions, and restores a survived prior resume", async () => {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 7 }, (_, i) => job(i + 1)),
  });
  store.setStage(added, "shortlisted");
  const resumes = createResumeStore(store);

  const [
    placeId,
    cooldownId,
    siteBlockedId,
    aggressiveBlockedId,
    aiFundingId,
    aiRouteId,
    genFailedWithPriorId,
  ] = added as [number, number, number, number, number, number, number];

  // 1. Geographic exclusion
  resumes.failWriting(
    placeId,
    "The posting is region-ineligible: Must reside in Canada.",
    resumes.startWritingLease(placeId, "tailored")!,
    { postingResult: { category: "place", reason: "Must reside in Canada." } },
  );

  // 2. Cooldown exclusion with structured exclusionKind
  resumes.failWriting(
    cooldownId,
    "The posting is excluded for this candidate: 6-month cooldown active.",
    resumes.startWritingLease(cooldownId, "tailored")!,
    {
      postingResult: {
        category: "person_exclusion",
        reason: "6-month cooldown active.",
        exclusionKind: "cooldown",
      },
    },
  );

  // 3. Site security blocker (non-Aggressive -> appliable)
  resumes.failWriting(
    siteBlockedId,
    "Cloudflare Turnstile blocked automated reading.",
    resumes.startWritingLease(siteBlockedId, "tailored")!,
    {
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    },
  );

  // 4. Site auth blocker on Aggressive (MUST NOT be appliable without review)
  resumes.failWriting(
    aggressiveBlockedId,
    "Sign-in required to view the posting.",
    resumes.startWritingLease(aggressiveBlockedId, "aggressive")!,
    {
      recoverableRead: true,
      failure: { stage: "verify", kind: "auth_required" },
    },
  );

  // 5. AI access funding failure during Stage 1
  resumes.failWriting(
    aiFundingId,
    "Your AI account has run out of credit, so the AI could not do this and nothing was changed. Top it up from Needs you. Nestor picks this up again by itself once the AI answers.",
    resumes.startWritingLease(aiFundingId, "tailored")!,
    {
      failure: { stage: "verify", kind: "ai_access", accessReason: "funding" },
    },
  );

  // 6. AI route 404 failure during Stage 2 (listing already verified)
  const routeLease = resumes.startWritingLease(aiRouteId, "tailored")!;
  resumes.markListingVerified(aiRouteId, routeLease);
  resumes.failWriting(
    aiRouteId,
    "The AI service no longer serves the selected model or route (HTTP 404), so the AI could not do this and nothing was changed. Choose an available model in Settings > AI, such as muse-ember-1.1 or deepseek-v4.1-flash. Nestor picks this up again by itself once the AI answers.",
    routeLease,
    {
      failure: {
        stage: "write",
        kind: "ai_access",
        accessReason: "route",
        verifiedListing: true,
      },
    },
  );

  // 7. Job with a prior ready Tailored draft -> switched to Light -> Stage 2 generation fails
  const priorLease = resumes.startWritingLease(genFailedWithPriorId, "tailored")!;
  resumes.finishWriting(
    genFailedWithPriorId,
    makeDraft(genFailedWithPriorId, "Surviving Tailored Draft"),
    priorLease,
  );
  resumes.setLevel(genFailedWithPriorId, "light");
  const lightLease = resumes.startWritingLease(genFailedWithPriorId, "light")!;
  resumes.markListingVerified(genFailedWithPriorId, lightLease);
  resumes.failWriting(
    genFailedWithPriorId,
    "The resume could not be written: Writer returned invalid JSON.",
    lightLease,
    {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    },
  );

  render(
    <MemoryRouter initialEntries={["/job-finder/shortlisted"]}>
      <ToastProvider>
        <LocationProbe />
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );

  // Status filter separates AI access paused (2), Writing failed (1), Posting unverified (2), Location restriction (1), Eligibility restriction (1).
  const statusSelect = await screen.findByLabelText("Filter by status");
  expect(statusSelect.textContent).toContain("AI access paused (2)");
  expect(statusSelect.textContent).toContain("Writing failed (1)");
  expect(statusSelect.textContent).toContain("Posting unverified (2)");
  expect(statusSelect.textContent).toContain("Location restriction (1)");
  expect(statusSelect.textContent).toContain("Eligibility restriction (1)");

  // Cooldown job shows structured category + exclusionKind.
  fireEvent.click(
    await screen.findByRole("button", {
      name: /^Staff Engineer 2,.*Eligibility restriction$/,
    }),
  );
  expect(
    await screen.findByRole("heading", {
      name: "Eligibility restriction · Employer cooldown",
    }),
  ).toBeTruthy();

  // Site security blocker shows honest structured heading + Apply enabled for non-Aggressive.
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Staff Engineer 3,.*Posting unverified$/,
    }),
  );
  expect(
    await screen.findByText("Site security check blocked verification"),
  ).toBeTruthy();
  expect(screen.getByText(/Apply can try again/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();

  // Aggressive auth blocker shows honest heading and NEVER offers Apply bypass!
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Staff Engineer 4,.*Posting unverified$/,
    }),
  );
  expect(
    await screen.findByText("Sign-in required to verify posting"),
  ).toBeTruthy();
  expect(screen.queryByText(/Apply can try again/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();

  // AI funding failure shows AI access paused + Needs you button + Try again (never "Not written").
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Staff Engineer 5,.*AI access paused$/,
    }),
  );
  expect(await screen.findByRole("button", { name: "Open Needs you" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  // AI route failure shows Selected AI model unavailable + Settings > AI button + verified-listing note.
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Staff Engineer 6,.*AI access paused$/,
    }),
  );
  expect(
    await screen.findByText("Selected AI model unavailable"),
  ).toBeTruthy();
  expect(
    screen.getByText(/posting is already verified, so retrying resumes writing directly/i),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open Settings > AI" }));
  expect(screen.getByTestId("route-path").textContent).toBe(
    "/job-finder/settings",
  );

  // Stage 2 generation failure shows honest heading, verified-listing note, AND restores survived prior Tailored draft!
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Staff Engineer 7,.*Not written$/,
    }),
  );
  expect(await screen.findByText("Resume generation failed")).toBeTruthy();
  expect(
    screen.getByText(/Write again retries writing directly/i),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Restore Tailored resume" }),
  );
  await waitFor(() =>
    expect(resumes.get(genFailedWithPriorId)).toMatchObject({
      state: "ready",
      level: "tailored",
    }),
  );
  expect(resumes.get(genFailedWithPriorId)?.draft?.id).toBe(
    `draft-${genFailedWithPriorId}-Surviving Tailored Draft`,
  );
});
