import { afterEach, beforeEach, expect, test } from "vitest";

import { createNeedsYouStore } from "../needs-you";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";

let store: JobStore;
beforeEach(() => {
  store = openJobStore(":memory:");
});
afterEach(() => store.close());

function review(
  id: number,
  answers: unknown,
  updated = id,
  submitted: number | null = null,
) {
  store
    .sql(
      `INSERT INTO jobs
    (id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
    VALUES (?,'found',1,?,'Acme','Remote',1,1,'Source','https://example.org')`,
    )
    .run(id, `Role ${id}`);
  store
    .sql(
      `INSERT INTO applications(id,job_id,mode,state,queued_at,updated_at,submitted_at)
    VALUES (?,?,'confirm_before_submit',?,1,?,?)`,
    )
    .run(
      id,
      id,
      submitted === null ? "ready" : "submitted",
      updated,
      submitted,
    );
  store
    .sql(
      `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest,review_json)
    VALUES (?,1,'{}','digest',?)`,
    )
    .run(id, answers === null ? null : JSON.stringify({ answers }));
}

function link(taskId: number, applicationId: number) {
  store
    .sql(
      `INSERT INTO needs_you
    (id,kind,answer_key,country,site_origin,prompt,input,options_json,opened_at,resolved_at,answer,answer_scope)
    VALUES (?,'question','key','US','https://example.org','Available?','text','[]',1,2,'Yes','employer')`,
    )
    .run(taskId);
  store
    .sql(
      `INSERT INTO application_needs_you(application_id,attempt,field_key,task_id)
    VALUES (?,1,'field',?)`,
    )
    .run(applicationId, taskId);
}

function answers() {
  return createNeedsYouStore(store, () => {}).employerAnswers({
    text: "",
    employer: "",
  }).rows;
}

test("keeps whole source IDs, first original answer and last later answer in chronological order", () => {
  const sourceId = "employerAnswer.1";
  review(1, [
    { sourceId: "answerLibrary.1_field", answer: "Original" },
    { sourceId, answer: "Another field" },
  ]);
  link(1, 1);
  review(2, [{ sourceId, answer: "Second" }], 30);
  review(
    3,
    [
      {
        sourceId: "chosen.c1",
        groundedIn: [sourceId, sourceId],
        answer: "First",
      },
    ],
    99,
    10,
  );
  review(
    4,
    [
      { sourceId, answer: "Earlier" },
      { sourceId, answer: "Last" },
    ],
    30,
  );
  review(5, [{ sourceId: "employerAnswer.10", answer: "Other task" }]);
  review(6, [{ groundedIn: ["answerLibrary.6_field"], answer: "Linked" }]);
  link(10, 6);
  const rows = answers();
  expect(rows.map((row) => row.taskId)).toEqual([10, 1]);
  expect(rows[0]).toMatchObject({
    roles: [{ applicationId: 6, recordedAnswer: "Linked" }],
    laterRoles: [{ applicationId: 5, answer: "Other task" }],
  });
  expect(rows[1]).toMatchObject({
    roles: [{ applicationId: 1, recordedAnswer: "Original" }],
    laterRoles: [
      { applicationId: 3, answer: "First", sentAt: new Date(10).toISOString() },
      { applicationId: 2, answer: "Second", sentAt: null },
      { applicationId: 4, answer: "Last", sentAt: null },
    ],
  });
});

test("empty reviews and malformed citations do not invent links", () => {
  expect(answers()).toEqual([]);
  review(1, null);
  link(1, 1);
  review(2, []);
  review(3, undefined);
  review(4, [
    { groundedIn: "employerAnswer.1" },
    { groundedIn: [1, null, {}, "employerAnswer.1.extra"] },
    { sourceId: "employerAnswer.1 suffix" },
    { sourceId: null },
  ]);
  expect(answers()).toMatchObject([
    { roles: [{ recordedAnswer: null }], laterRoles: [] },
  ]);
  // As before, malformed JSON containing a candidate citation is a read error.
  store
    .sql("UPDATE application_details SET review_json=? WHERE application_id=4")
    .run('{"answers":[{"sourceId":"employerAnswer.1"');
  expect(answers).toThrow(/malformed JSON/i);
});
