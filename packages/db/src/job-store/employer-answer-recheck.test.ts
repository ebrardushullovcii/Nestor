/**
 * An answer kept to one employer is a fact for that employer's other waiting
 * roles. The review of waiting forms after a change of facts must show it to
 * the model, as Apply already does; otherwise a sibling role that parked on
 * the same question keeps asking until some unrelated fact changes.
 * Synthetic employers only.
 */
import type { FoundJob } from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
});

const ORIGIN = "https://board.example.test";
const TRAVEL =
  "Can you commit to meeting in person 2-4 times a year at company events?";

function setup() {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const applications = createApplicationStore(jobs);
  const roles = [
    ["Orbit Systems", "Software Engineer"],
    ["Orbit Systems", "Frontend Engineer, Console"],
    ["Meadow Labs", "Backend Engineer"],
  ] as const;
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: roles.map(
      ([company, title], i): FoundJob => ({
        title,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `${ORIGIN}/jobs/${i}`,
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: String(i),
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic listing",
      }),
    ),
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  // Every role reads its facts now, before the person answers anything.
  const [orbitA, orbitB, meadow] = added.map(() => applications.claimNext()!);
  applications.factsRecheck.ensureSnapshot();
  const ask = (
    app: { id: number; attempt: number },
    key: string,
    prompt: string,
  ) => {
    const result = applications.needsYou.request({
      applicationId: app.id,
      attempt: app.attempt,
      fieldKey: key,
      kind: "question",
      key,
      scope: { siteOrigin: ORIGIN },
      prompt,
      input: "boolean",
      options: ["Yes", "No"],
      answerScope: "employer",
    });
    if (result.status !== "needs_you") throw new Error(result.status);
    return result.task;
  };
  return {
    jobs,
    applications,
    orbitA: orbitA!,
    orbitB: orbitB!,
    meadow: meadow!,
    ask,
  };
}

const revision = (jobs: JobStore) =>
  (
    jobs
      .sql("SELECT revision FROM application_facts_revision WHERE id=1")
      .get() as { revision: number }
  ).revision;

it("shows the model an answer kept to one employer when it reviews that employer's other waiting roles", () => {
  const { jobs, applications, orbitA, orbitB, meadow, ask } = setup();
  const memory = applications.needsYou;
  const task = ask(orbitA, "travel-a", TRAVEL);
  // Meadow waits on its own question, Orbit's second role on Orbit's
  // events in other words (its own card).
  ask(meadow, "meadow-office", "Can you work from our Porto office?");
  memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "Yes",
  });
  // The second Orbit role was already filling its form; it parks after the
  // answer, on facts read before it.
  ask(
    orbitB,
    "travel-b",
    "Are you able to attend in-person company events a few times a year, with international travel?",
  );

  const review = applications.factsRecheck.review(Date.now() + 60_000);
  expect(review).not.toBeNull();
  expect(review!.considered).toEqual(
    expect.arrayContaining([orbitB.id, meadow.id]),
  );
  const forms = review!.applications.map((form) => form.applicationId);
  expect(forms).toEqual(expect.arrayContaining([orbitB.id, meadow.id]));
  const changes = Object.values(review!.changes).flat();
  expect(changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "savedAnswers",
        added: [
          expect.objectContaining({
            question: TRAVEL,
            answer: "Yes",
            keptToEmployer: "Orbit Systems",
            askedBy: [{ employer: "Orbit Systems", role: "Software Engineer" }],
          }),
        ],
      }),
    ]),
  );
  expect(jobs).toBeDefined();
});

it("records each change to a kept answer as a change of facts, and its undo too", () => {
  const { jobs, applications, orbitA, orbitB, ask } = setup();
  const memory = applications.needsYou;
  const task = ask(orbitA, "travel-a", TRAVEL);
  memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "Yes",
  });
  ask(orbitB, "travel-b", "Will you travel to company events?");
  const settled = () => Date.now() + 60_000;
  /** What the second role, which read its facts before the answer, is shown. */
  const reviewed = () => {
    const review = applications.factsRecheck.review(settled())!;
    expect(review.considered).toEqual([orbitB.id]);
    // The model judged that nothing here helps the second role.
    applications.factsRecheck.record(review.revision, review.considered, []);
    return review.applications.length
      ? Object.values(review.changes).flat()
      : [];
  };
  const kept = (answer: string): unknown[] => [
    expect.objectContaining({
      fact: "savedAnswers",
      added: [
        expect.objectContaining({ answer, keptToEmployer: "Orbit Systems" }),
      ],
    }),
  ];
  expect(reviewed()).toEqual(kept("Yes"));
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // In Profile, the person corrects it for later Orbit forms.
  let before = revision(jobs);
  memory.changeEmployerAnswer({ taskId: task.id, answer: "No" });
  expect(revision(jobs)).toBeGreaterThan(before);
  expect(reviewed()).toEqual(kept("No"));

  // Kept to the role it was given for, the second role has nothing new.
  before = revision(jobs);
  const narrowed = memory.changeEmployerAnswer({
    taskId: task.id,
    use: "role",
  });
  expect(revision(jobs)).toBeGreaterThan(before);
  expect(reviewed()).toEqual([]);

  // Undo still works after the review moved the revision, and is a change.
  before = revision(jobs);
  expect(
    memory.undoEmployerAnswerChange(narrowed.undoId!).changed,
  ).toBeGreaterThan(0);
  expect(revision(jobs)).toBeGreaterThan(before);
  expect(reviewed()).toEqual(kept("No"));
});

it("leaves a stopped Orbit role and one the person set aside as they are", () => {
  const { jobs, applications, orbitA, orbitB, meadow, ask } = setup();
  const memory = applications.needsYou;
  const task = (id: number) =>
    jobs
      .sql("SELECT resolved_at, parked_at FROM needs_you WHERE id=?")
      .get(id) as { resolved_at: number | null; parked_at: number | null };
  const first = ask(orbitA, "travel-a", TRAVEL);
  const stopped = ask(orbitB, "travel-b", "Will you travel to company events?");
  const aside = ask(
    meadow,
    "meadow-office",
    "Can you work from our Porto office?",
  );
  // The person stops the second Orbit role and sets Meadow's question aside.
  expect(applications.stop(orbitB.id)).toBe(true);
  memory.park({ taskIds: [aside.id], parked: true });
  memory.answerGroup({
    taskIds: [first.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "Yes",
  });
  // Nothing for the model to review: neither waits on a fact now.
  expect(applications.factsRecheck.review(Date.now() + 60_000)).toBeNull();
  expect(applications.getApplication(orbitB.id)?.state).toBe("stopped");
  // Stopping closed its question; the queue takes only the answered role.
  expect(task(stopped.id).resolved_at).toEqual(expect.any(Number));
  const settled = { settledBy: Date.now() + 60_000, activeIds: [] };
  expect(applications.claimNext(new Set(), settled)?.id).toBe(orbitA.id);
  expect(applications.claimNext(new Set(), settled)).toBeNull();
  expect(task(aside.id).parked_at).toEqual(expect.any(Number));
  // Bringing Meadow's question back reviews it against what changed then.
  memory.park({ taskIds: [aside.id], parked: false });
  const review = applications.factsRecheck.review(Date.now() + 60_000)!;
  expect(review.considered).toEqual([meadow.id]);
});
