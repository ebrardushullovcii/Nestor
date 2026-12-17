import { describe, expect, it } from "vitest";
import type { Task } from "./needs-you";
import { groupAnswerCards } from "./needs-you-answer-cards";

function makeTask(
  id: number,
  overrides: Partial<Task> = {},
): Task {
  return {
    id,
    kind: "question",
    answer_key: `key_${id}`,
    country: "",
    site_origin: `https://site-${id}.example.test`,
    prompt: `Question ${id}?`,
    prompt_key: `question_${id}`,
    reuse_prompt: 1,
    input: "text",
    options_json: "[]",
    opened_at: id * 1000,
    resolved_at: null,
    answer: null,
    ...overrides,
  };
}

function keyFor(
  task: Task,
  namedEmployers: readonly string[] = [],
): string {
  const identity = task.fact_key
    ? ["fact", task.fact_key]
    : ["prompt", task.prompt_key];
  return JSON.stringify([
    task.country,
    [...namedEmployers].sort(),
    task.input,
    identity,
  ]);
}

describe("groupAnswerCards", () => {
  it("joins explicit same_as_task_id links even when fact_key spellings differ, while keeping unlinked differing fact_keys apart", () => {
    const lead = makeTask(1, { fact_key: "python_experience" });
    const linkedDifferentKey = makeTask(2, {
      fact_key: "years_python_professional",
      same_as_task_id: lead.id,
    });
    const linkedDifferentFormat = makeTask(3, {
      input: "choice",
      fact_key: null,
      same_as_task_id: lead.id,
    });
    const unlinkedDifferentKey = makeTask(4, {
      fact_key: "salary_expectation_eur",
    });

    const { open, cards } = groupAnswerCards(
      [lead, linkedDifferentKey, linkedDifferentFormat, unlinkedDifferentKey],
      () => false,
      (task) => keyFor(task),
    );

    expect(open).toEqual(new Set([1, 2, 3, 4]));
    expect(cards.map((card) => card.map((task) => task.id))).toEqual([
      [1, 2, 3],
      [4],
    ]);
  });

  it("never joins same_as_task_id across country or employer-prompt scopes, and keeps independent drafts separate", () => {
    const deTask = makeTask(10, {
      country: "DE",
      fact_key: "work_authorization",
    });
    const gbLinked = makeTask(11, {
      country: "GB",
      fact_key: "uk_work_authorization",
      same_as_task_id: deTask.id,
    });
    const namedEmployer = makeTask(12, { fact_key: "python_years" });
    const genericLinked = makeTask(13, {
      fact_key: "python_years_alt",
      same_as_task_id: namedEmployer.id,
    });
    const draftedA = makeTask(20, { fact_key: "notice_period" });
    const draftedB = makeTask(21, {
      fact_key: "notice_duration",
      same_as_task_id: draftedA.id,
    });

    const { cards } = groupAnswerCards(
      [deTask, gbLinked, namedEmployer, genericLinked, draftedA, draftedB],
      (id) => id === draftedA.id || id === draftedB.id,
      (task) =>
        keyFor(
          task,
          task.id === namedEmployer.id ? ["be associates"] : [],
        ),
    );

    expect(cards.map((card) => card.map((task) => task.id))).toEqual([
      [10],
      [11],
      [12],
      [13],
      [20],
      [21],
    ]);
  });
});
