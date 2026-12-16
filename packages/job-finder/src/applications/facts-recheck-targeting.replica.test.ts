/**
 * Seven synthetic employers (the browser keeps at most seven application
 * tabs) wait on one question each. The person answers
 * three of them in Needs you with the default (that employer only). After
 * each answer the scripted model reviews the other waiting forms once and
 * names the ones the new fact helps; only those reopen. Counts every page
 * load, Apply model turn, review call, reopened attempt and send.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, test, vi } from "vitest";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import { createApplyPageHands } from "@nestor/browser-agent";
import {
  createBrowserAgentRuntime,
  createPlaywrightApplyPageMechanics,
} from "@nestor/browser-runtime";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createProfileStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createSeed } from "../test-fixtures";
import { createApplicationService } from "./application-service";

const FORMS = [
  ["river-a", "River A", "Have you previously worked at this company?"],
  ["river-b", "River B", "Have you previously worked at this company?"],
  [
    "spruce-a",
    "Spruce A",
    "Can you work at the Lisbon office three days each week?",
  ],
  [
    "spruce-b",
    "Spruce B",
    "Are you able to come to the Lisbon office 3 days a week?",
  ],
  ["spruce-c", "Spruce C", "Are you willing to relocate to Chicago?"],
  [
    "grove-a",
    "Grove A",
    "How many employers have you worked for since graduating?",
  ],
  [
    "grove-b",
    "Grove B",
    "How many employers have you worked for since graduating?",
  ],
] as const;
type Slug = (typeof FORMS)[number][0];

// What the person answers, and which other forms the same fact helps: the
// scripted stand-in for the model's judgement (Ember cases test the real one).
const ANSWERS: Partial<Record<Slug, { answer: string; helps: Slug[] }>> = {
  "river-a": { answer: "Yes, from 2019 to 2021", helps: [] },
  "spruce-a": { answer: "Yes, three office days work", helps: ["spruce-b"] },
  "grove-a": { answer: "3 employers", helps: ["grove-b"] },
};

test("after each answer only the forms the model names reopen; the rest stay parked untouched", async () => {
  const loads = new Map<string, number>();
  let sends = 0;
  const replica = createServer((request, response) => {
    if (request.method === "POST") sends++;
    const slug = /^\/apply\/([a-z-]+)$/u.exec(request.url ?? "")?.[1];
    const form = FORMS.find(([key]) => key === slug);
    if (slug) loads.set(slug, (loads.get(slug) ?? 0) + 1);
    response.writeHead(form ? 200 : 404, { "content-type": "text/html" });
    response.end(
      form
        ? `<!doctype html><h1>Apply for Engineer at ${form[1]}</h1>
      <form method="post"><label>${form[2]} <input name="q" required></label>
      <button>Send application</button></form>`
        : "",
    );
  });
  const directory = await mkdtemp(join(tmpdir(), "nestor-targeting-replica-"));
  const jobs = openJobStore(":memory:");
  const profile = createProfileStore(jobs);
  const applications = createApplicationStore(jobs);
  const seed = createSeed();
  const clock = vi.spyOn(Date, "now");
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let service: ReturnType<typeof createApplicationService> | undefined;
  try {
    await new Promise<void>((resolve) =>
      replica.listen(0, "127.0.0.1", resolve),
    );
    const address = replica.address();
    if (!address || typeof address === "string")
      throw new Error("Replica needs a port");
    const base = `http://127.0.0.1:${address.port}`;
    const fileName = "synthetic-resume.pdf";
    const filePath = join(directory, fileName);
    const resume = "%PDF-1.4 Synthetic resume for this replica.";
    await writeFile(filePath, resume);
    seed.profile.baseResume.fileName = fileName;
    seed.profile.baseResume.storagePath = filePath;
    seed.profile.baseResume.sha256 = createHash("sha256")
      .update(resume)
      .digest("hex");
    profile.replace(seed.profile);
    const ids = jobs.saveFoundJobs({
      searchId: null,
      jobs: FORMS.map(([slug, company]) => ({
        title: `Engineer ${slug}`,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `${base}/apply/${slug}`,
        applyUrl: `${base}/apply/${slug}`,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: slug,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic posting",
      })),
    }).added;
    approveOriginalResumesForTests(jobs, ids);
    const chromiumBrowser = await chromium.launch({ headless: true });
    browser = chromiumBrowser;
    const context = await browser.newContext();
    const runtime = createBrowserAgentRuntime({
      userDataDir: directory,
      browserHost: {
        connect: () => Promise.resolve(chromiumBrowser),
        getOpenBrowser: () => Promise.resolve(chromiumBrowser),
        close: () => chromiumBrowser.close(),
        assertAutomationSafe: () => undefined,
      },
    });
    const onError = vi.fn();
    const turns = new Map<Slug, number>();
    const reviews: { waiting: string[]; reopen: string[] }[] = [];
    const slugOf = (applicationId: number) =>
      FORMS[ids.indexOf(applications.getApplication(applicationId)!.jobId)]![0];
    const idOf = (slug: Slug) =>
      applications.forJobs([ids[FORMS.findIndex(([key]) => key === slug)]!])[0]!
        .id;
    service = createApplicationService({
      jobs,
      applications,
      browser: runtime,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: async (messages, _tools, options) => {
          if (options?.conversationKey?.startsWith("facts-recheck:")) {
            const review = JSON.parse(String(messages[1]!.content)) as {
              changes: Record<string, unknown>;
              waitingApplications: {
                applicationId: number;
                employer: string;
              }[];
            };
            const changed = JSON.stringify(review.changes);
            const helped = new Set(
              Object.values(ANSWERS)
                .filter((entry) => changed.includes(entry.answer))
                .flatMap((entry) => entry.helps),
            );
            const reopen = review.waitingApplications.filter(
              ({ applicationId }) => helped.has(slugOf(applicationId)),
            );
            reviews.push({
              waiting: review.waitingApplications.map((form) => form.employer),
              reopen: reopen.map((form) => form.employer),
            });
            return {
              content: JSON.stringify({
                reopen: reopen.map(({ applicationId }) => ({
                  applicationId,
                  why: "The new fact is about the person and answers it.",
                })),
              }),
            };
          }
          const facts = JSON.stringify(messages);
          // The run names its own form ("The form is open at <url>." or, on a
          // kept page, the page it observes).
          const slug = FORMS.find(
            ([key]) =>
              facts.includes(`The form is open at ${base}/apply/${key}.`) ||
              facts.includes(`Page: ${base}/apply/${key}\\n`),
          )?.[0];
          if (!slug) throw new Error("No replica form in the run's facts");
          const turn = (turns.get(slug) ?? 0) + 1;
          turns.set(slug, turn);
          const page = context
            .pages()
            .find((candidate) => candidate.url().endsWith(`/apply/${slug}`))!;
          const observation = await createApplyPageHands(
            createPlaywrightApplyPageMechanics(page),
          ).observe();
          const ref = observation.controls.find((control) =>
            control.label?.includes("?"),
          )!.ref;
          const call = (name: string, args: object) => ({
            toolCalls: [
              {
                id: `decision_${slug}_${turn}`,
                type: "function" as const,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
          const own = Object.entries(ANSWERS).find(
            ([key, entry]) =>
              (key === slug || entry.helps.includes(slug)) &&
              facts.includes(entry.answer),
          )?.[1];
          const typed = await page.locator("[name=q]").inputValue();
          if (own && !typed) return call("type", { ref, text: own.answer });
          if (typed) {
            const pending = applications.needsYou
              .openFactQuestions(idOf(slug))
              .map((question) => question.task.id);
            return call("finish", {
              reason: "The form is ready for review.",
              settledQuestionIds: pending,
            });
          }
          return call("finish", {
            reason: "Only the person can answer this.",
            forPerson: [ref],
          });
        },
      },
      documentManager: {
        listResumeTemplates: () => [],
        renderResumePreview: () =>
          Promise.reject(Error("Original resume needs no preview")),
        renderResumeArtifact: () =>
          Promise.reject(Error("Original resume needs no rendering")),
      },
      authorityRepository: createSendGuards(jobs),
      readInputs: () =>
        Promise.resolve({
          profile: profile.read(),
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      onError,
    });
    await service.start();
    applications.applyJobs({ selection: { ids } }, "confirm_before_submit");
    const bySlug = (slug: Slug) => applications.getApplication(idOf(slug))!;
    await vi.waitFor(
      () => {
        for (const [slug] of FORMS) {
          expect(bySlug(slug).error, slug).toBeNull();
          expect(bySlug(slug).state, slug).toBe("needs_you");
        }
      },
      { timeout: 60_000 },
    );
    expect(reviews).toEqual([]);
    const first = Object.fromEntries(
      FORMS.map(([slug]) => [slug, bySlug(slug).attempt]),
    );

    // The person answers with the default: that employer only.
    for (const [index, slug] of (
      ["river-a", "spruce-a", "grove-a"] as const
    ).entries()) {
      const row = bySlug(slug);
      const [question] = applications.needsYou.openFactQuestions(row.id);
      // A lone free-text question for one employer is a Write card; the
      // same words from several employers share an Answer once card.
      const triage = applications.needsYou.triage();
      const card = triage.answerOnce.find((group) =>
        group.taskIds.includes(question!.task.id),
      );
      if (card) expect(card.suggestedScope).toBe("employer");
      else
        expect(
          triage.writeUpload.some((item) => item.task.id === question!.task.id),
        ).toBe(true);
      const at = Date.now();
      clock.mockReturnValue(at);
      applications.needsYou.answerGroup({
        taskIds: card?.taskIds ?? [question!.task.id],
        answer: ANSWERS[slug]!.answer,
        answerScope: "employer",
        applicationIds: [row.id],
      });
      clock.mockReturnValue(at + 10_000);
      const helped = ANSWERS[slug]!.helps;
      await vi.waitFor(
        () => {
          for (const done of [slug, ...helped])
            expect(bySlug(done).state, `${done} ${bySlug(done).error}`).toBe(
              "ready",
            );
          // Its review ran once the edit settled.
          expect(reviews).toHaveLength(index + 1);
        },
        { timeout: 30_000 },
      );
    }
    // One review per answer; each saw only forms still waiting, and named
    // only the ones the fact helps.
    expect(reviews).toEqual([
      {
        waiting: [
          "River B",
          "Spruce A",
          "Spruce B",
          "Spruce C",
          "Grove A",
          "Grove B",
        ],
        reopen: [],
      },
      {
        waiting: ["River B", "Spruce B", "Spruce C", "Grove A", "Grove B"],
        reopen: ["Spruce B"],
      },
      {
        waiting: ["River B", "Spruce C", "Grove B"],
        reopen: ["Grove B"],
      },
    ]);
    // Forms the facts do not help were never woken, read or answered.
    for (const slug of ["river-b", "spruce-c"] as const) {
      expect(bySlug(slug)).toMatchObject({
        state: "needs_you",
        attempt: first[slug],
      });
      expect(turns.get(slug)).toBe(1);
      expect(
        applications.needsYou.openFactQuestions(bySlug(slug).id),
      ).toHaveLength(1);
    }
    // Each answered or helped form ran exactly once more.
    for (const slug of [
      "river-a",
      "spruce-a",
      "spruce-b",
      "grove-a",
      "grove-b",
    ] as const)
      expect(bySlug(slug).attempt).toBe(first[slug]! + 1);
    expect(Object.fromEntries(turns)).toEqual({
      "river-a": 3,
      "river-b": 1,
      "spruce-a": 3,
      "spruce-b": 3,
      "spruce-c": 1,
      "grove-a": 3,
      "grove-b": 3,
    });
    expect(reviews).toHaveLength(3);
    expect(Object.fromEntries(loads)).toEqual(
      Object.fromEntries(FORMS.map(([slug]) => [slug, 1])),
    );
    expect(sends).toBe(0);
    expect(
      createProfileStore(jobs).read().applicationFacts?.standingFacts,
    ).toEqual([
      expect.stringMatching(
        /^Asked by River A for Engineer river-a: "Have you previously worked at this company\?.* — answered: Yes, from 2019 to 2021$/u,
      ),
      expect.stringContaining("Asked by Spruce A"),
      expect.stringContaining("Asked by Grove A"),
    ]);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    service?.stop();
    await browser?.close();
    await new Promise<void>((resolve) => replica.close(() => resolve()));
    jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 180_000);
