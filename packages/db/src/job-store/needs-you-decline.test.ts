import type { FoundJob, RequestNeedsYouInput } from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  createProfileStore,
  openJobStore,
  type JobStore,
} from "./job-store";
import { DECLINED_FACT_PREFIX } from "./needs-you-bulk";

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
});

function open() {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  return { jobs, applications: createApplicationStore(jobs) };
}

/** One running application per company, in order. */
function running(
  { jobs, applications }: ReturnType<typeof open>,
  companies: readonly string[],
) {
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: companies.map(
      (company, i): FoundJob => ({
        title: `Engineer ${i}`,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `https://${company.toLowerCase()}.example.test/jobs/${i}`,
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
  return added.map(() => applications.claimNext()!);
}

function ask(
  applications: ReturnType<typeof open>["applications"],
  app: { id: number; attempt: number },
  overrides: Partial<RequestNeedsYouInput> = {},
) {
  const result = applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: overrides.key ?? "notice",
    kind: "question",
    key: "notice",
    scope: {},
    prompt: "What is your notice period?",
    input: "text",
    options: [],
    ...overrides,
  });
  if (result.status !== "needs_you") throw new Error(result.status);
  return result.task;
}

const standingFacts = (jobs: JobStore) =>
  createProfileStore(jobs).read().applicationFacts?.standingFacts ?? [];

it("keeps 'don't ask again' in Profile, closes the question and its linked same-fact questions, and continues the forms", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const memory = applications.needsYou;
  const asked = ask(applications, acme!, {
    key: "retention",
    prompt: "Do you consent to 720-day data retention? (c3)",
    input: "boolean",
    options: ["Yes", "No"],
    factKey: "data_retention_consent",
  });
  const linked = ask(applications, globex!, {
    key: "retention-globex",
    prompt: "Can we keep your data for two years?",
    input: "boolean",
    options: ["Yes", "No"],
    factKey: "data_retention_consent",
  });
  expect(linked.id).not.toBe(asked.id);

  const result = memory.decline({ taskIds: [asked.id] });
  expect(result.declined).toBe(2);
  expect(result.queued).toBe(2);
  expect(result.undoId).toBeGreaterThan(0);
  expect(applications.getApplication(acme!.id)?.state).toBe("queued");
  expect(applications.getApplication(globex!.id)?.state).toBe("queued");
  expect(memory.triage().total).toBe(0);
  // Nothing was saved as an answer: the person declined.
  expect(memory.counts().saved).toBe(0);
  const facts = standingFacts(jobs).filter((line) =>
    line.startsWith(DECLINED_FACT_PREFIX),
  );
  expect(facts).toHaveLength(2);
  expect(facts.join("\n")).toContain("720-day data retention");
  expect(facts.join("\n")).toContain("Don't ask me again");

  // One Undo restores the questions, the forms and the Profile.
  memory.undoBulk({ undoId: result.undoId! });
  expect(standingFacts(jobs)).toEqual([]);
  expect(applications.getApplication(acme!.id)?.state).toBe("needs_you");
  expect(applications.getApplication(globex!.id)?.state).toBe("needs_you");
  expect(memory.triage().total).toBe(2);

  // Declining again (here from the other form) replaces each question's
  // line instead of adding a duplicate.
  createProfileStore(jobs).patch({
    lists: {
      "applicationFacts.standingFacts": [
        `${DECLINED_FACT_PREFIX} "Can we keep your data for two years?". Older wording.`,
      ],
    },
  });
  memory.decline({ taskIds: [linked.id] });
  const again = standingFacts(jobs);
  expect(again).toHaveLength(2);
  expect(again.join("\n")).not.toContain("Older wording");
  expect(memory.triage().total).toBe(0);
});

it("only declines questions: page steps, uploads and closed items are refused", () => {
  const store = open();
  const { applications } = store;
  const [acme] = running(store, ["Acme"]);
  const upload = ask(applications, acme!, {
    key: "portfolio",
    prompt: "Upload a portfolio",
    input: "file",
  });
  expect(() =>
    applications.needsYou.decline({ taskIds: [upload.id] }),
  ).toThrow(/already answered or closed/u);
  expect(applications.getApplication(acme!.id)?.state).toBe("needs_you");
});

it("re-checks older items with the current saved answers and asks every other waiting form to read its facts again, with one Undo", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const memory = applications.needsYou;
  const notice = ask(applications, acme!);
  const kubernetes = ask(applications, globex!, {
    key: "kubernetes",
    prompt: "Rate your Kubernetes experience",
    input: "choice",
    options: ["None", "Some", "Expert"],
  });
  // An answer saved after the item opened, as on a pre-fix backlog: it did
  // not settle the waiting question when it was written.
  jobs
    .sql(
      `INSERT INTO form_answers(answer_key,country,site_origin,prompt,prompt_key,answer,input,options_json,updated_at,kind,label,role_families_json,proof_entry_ids_json,needs_confirmation)
       VALUES ('notice','','', 'What is your notice period?','what is your notice period','Two weeks','text','[]',?, 'other','','[]','[]',0)`,
    )
    .run(Date.now());

  const result = memory.recheckItems({ taskIds: [notice.id, kubernetes.id] });
  expect(result.resolved).toBe(1);
  expect(result.queued).toBe(1);
  expect(result.rechecking).toBe(1);
  expect(applications.getApplication(acme!.id)?.state).toBe("queued");
  expect(memory.fieldAnswer(acme!.id, "notice")?.answer).toBe("Two weeks");
  const waiting = jobs
    .sql("SELECT answer_recheck_at FROM applications WHERE id=?")
    .get(globex!.id) as { answer_recheck_at: number | null };
  expect(waiting.answer_recheck_at).not.toBeNull();

  memory.undoBulk({ undoId: result.undoId! });
  expect(applications.getApplication(acme!.id)?.state).toBe("needs_you");
  expect(memory.triage().total).toBe(2);
  const restored = jobs
    .sql("SELECT answer_recheck_at FROM applications WHERE id=?")
    .get(globex!.id) as { answer_recheck_at: number | null };
  expect(restored.answer_recheck_at).toBeNull();
});

it("leaves a drafted or parked question for the person when re-checking", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme] = running(store, ["Acme"]);
  const memory = applications.needsYou;
  const notice = ask(applications, acme!);
  memory.saveDraft({ id: notice.id, answer: "Mine", remember: false, revision: 0 });
  jobs
    .sql(
      `INSERT INTO form_answers(answer_key,country,site_origin,prompt,prompt_key,answer,input,options_json,updated_at,kind,label,role_families_json,proof_entry_ids_json,needs_confirmation)
       VALUES ('notice','','', 'What is your notice period?','what is your notice period','Two weeks','text','[]',?, 'other','','[]','[]',0)`,
    )
    .run(Date.now());
  const result = memory.recheckItems({ taskIds: [notice.id] });
  expect(result.resolved).toBe(0);
  expect(result.rechecking).toBe(0);
  expect(result.waiting).toBe(0);
  expect(result.undoId).toBeNull();
  expect(memory.details(notice.id)?.draft?.answer).toBe("Mine");
  expect(applications.getApplication(acme!.id)?.state).toBe("needs_you");
});

it("reports a recheck held by another draft separately from a ready application", () => {
  const store = open();
  const { applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const memory = applications.needsYou;
  const first = ask(applications, acme!);
  const draft = ask(applications, acme!, { key: "note", prompt: "A note to Acme?" });
  const other = ask(applications, globex!, { key: "other", prompt: "Your preferred language?" });
  memory.saveDraft({ id: draft.id, answer: "Mine", remember: false, revision: 0 });
  expect(memory.recheckItems({ taskIds: [first.id, other.id] })).toMatchObject({
    resolved: 0, queued: 0, rechecking: 1, waiting: 1,
  });
  expect(memory.details(draft.id)?.draft?.answer).toBe("Mine");
});

it("marks a shared card's newest member so the Workbench can tell fresh from older backlog", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const first = ask(applications, acme!, { factKey: "notice" });
  ask(applications, globex!, { key: "notice-2", factKey: "notice" });
  const old = Date.now() - 10 * 24 * 60 * 60 * 1000;
  jobs.sql("UPDATE needs_you SET opened_at=? WHERE id=?").run(old, first.id);
  const [card] = applications.needsYou.triage().answerOnce;
  expect(card?.taskIds).toHaveLength(2);
  expect(Date.parse(card!.oldestOpenedAt)).toBe(old);
  expect(Date.parse(card!.newestOpenedAt!)).toBeGreaterThan(old);
});
