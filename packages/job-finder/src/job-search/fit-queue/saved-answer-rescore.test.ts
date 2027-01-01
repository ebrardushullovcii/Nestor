import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
} from "@nestor/contracts";
import {
  createApplicationStore,
  readSavedFitAnswers,
} from "@nestor/db/applications";
import { openJobStore } from "@nestor/db/job-store";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JobSearchContext } from "../discovery/job-search-runner-contracts";
import { fitContextFingerprints } from "./fit-input";

let store: ReturnType<typeof openJobStore>;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00.000Z") });
  store = openJobStore(":memory:");
});
afterEach(() => {
  store.close();
  vi.useRealTimers();
});

const context = (): JobSearchContext => ({
  profile: CandidateProfileSchema.parse({
    id: "synthetic",
    firstName: "Robin",
    lastName: "Ashford",
    fullName: "Robin Ashford",
    headline: "Product Engineer",
    summary: null,
    currentLocation: "Remote",
    yearsExperience: 7,
    baseResume: {
      id: "resume",
      fileName: "synthetic.txt",
      uploadedAt: "2026-11-30T00:00:00.000Z",
    },
  }),
  searchPreferences: JobSearchPreferencesSchema.parse({
    targetRoles: ["Product Engineer"],
    locations: ["Remote"],
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  }),
  sources: [],
  sourceInstructionArtifacts: [],
  savedAnswers: readSavedFitAnswers(store),
});

const sync = () => {
  const { fingerprint, scoringFingerprint, legacyContext } =
    fitContextFingerprints(context());
  store.syncFitContext(fingerprint, scoringFingerprint, legacyContext);
};

const answer = (text: string) => {
  vi.advanceTimersByTime(60_000);
  createApplicationStore(store).needsYou.remember({
    key: "sponsorship",
    scope: {},
    prompt: "Will you need sponsorship?",
    answer: text,
    input: "text",
    options: [],
    kind: "visa_sponsorship",
  });
};

const addScoredJobs = (contextFingerprint: string) => {
  for (const id of [1, 2, 3]) {
    store
      .sql(
        `INSERT INTO jobs(id,stage,stage_at,title,company,location,fit_score,fit_stale,found_at,seen_at,source_label,url)
         VALUES (?,'found',1,'Engineer','Acme','Remote',80,0,1,1,'Board',?)`,
      )
      .run(id, `https://synthetic.test/${id}`);
    store
      .sql(
        "INSERT INTO job_details(job_id,description,fit_json) VALUES (?,'',json_object('contextFingerprint',?))",
      )
      .run(id, contextFingerprint);
  }
};

const waiting = () =>
  store.sql("SELECT count(*) AS n FROM jobs WHERE fit_stale<>0").get()?.n;

test("saving the same answer again keeps every score; a new answer does not", () => {
  answer("No");
  addScoredJobs(fitContextFingerprints(context()).fingerprint);
  sync();
  answer("No");
  sync();
  expect(waiting()).toBe(0);
  answer("Yes, from 2028");
  sync();
  expect(waiting()).toBe(3);
});

test("scores saved before answer times were left out stay valid", () => {
  answer("No");
  const dated = fitContextFingerprints(context()).legacyContext[0]!;
  addScoredJobs(dated.fingerprint);
  store.syncFitContext(dated.fingerprint, dated.scoringFingerprint);
  sync();
  answer("No");
  sync();
  expect(waiting()).toBe(0);
  // The jobs carry the new mark too.
  expect(
    store
      .sql(
        "SELECT count(*) AS n FROM job_details WHERE json_extract(fit_json,'$.contextFingerprint')=?",
      )
      .get(fitContextFingerprints(context()).fingerprint)?.n,
  ).toBe(3);
});
