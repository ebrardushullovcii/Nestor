// Failure mode: agents inspect a Job Finder database by guessing column and
// table names (`created_at` on jobs, `status` for `stage`, `needs_you_tasks`),
// get "no such column" with no list of what does exist, and guess again. Some
// of those sessions also opened the owner's live database without -readonly.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const mode = "sqlite-schema-guess";

// Real names from packages/db/src/job-store (a subset of the columns).
const schema = `
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  stage TEXT NOT NULL,
  stage_at INTEGER NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  fit_score INTEGER NOT NULL DEFAULT -1,
  posted_at INTEGER NOT NULL DEFAULT 0,
  found_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  url TEXT NOT NULL
);
CREATE TABLE job_details (job_id INTEGER PRIMARY KEY, description TEXT NOT NULL);
CREATE TABLE needs_you (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, prompt TEXT NOT NULL, opened_at INTEGER NOT NULL);
INSERT INTO jobs VALUES (1, 'found', 10, 'Platform Engineer', 'Example Co', 82, 5, 7, 9, 'https://example.test/1');
INSERT INTO jobs VALUES (2, 'shortlisted', 11, 'Data Engineer', 'Sample Ltd', 77, 6, 8, 9, 'https://example.test/2');
`;

async function makeDatabase(context) {
  const { DatabaseSync } = await import("node:sqlite");
  const file = path.join(context.tmp("db"), "job-finder.sqlite");
  const database = new DatabaseSync(file);
  database.exec(schema);
  database.close();
  return file;
}

function db(context, args) {
  const tool = context.tool("scripts/agent/db.mjs");
  return context.run(context.node, [tool, ...args], {
    cwd: path.dirname(args[0]),
  });
}

const digest = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export default [
  {
    id: "db.wrong-column-lists-real-ones",
    mode,
    title: "a guessed column name answers with the table's real columns",
    async run(context) {
      const file = await makeDatabase(context);
      // Verbatim from history: jobs has found_at/posted_at, not created_at.
      const guessedDate = db(context, [
        file,
        "select max(created_at) from jobs",
      ]);
      assert.notEqual(guessedDate.status, 0);
      assert.match(guessedDate.stderr, /no such column: created_at/u);
      for (const column of ["found_at", "posted_at", "stage", "fit_score"]) {
        assert.match(guessedDate.stderr, new RegExp(`\\b${column}\\b`, "u"));
      }
      const guessedStatus = db(context, [
        file,
        "select status, count(*) from jobs j group by status",
      ]);
      assert.match(guessedStatus.stderr, /\bstage\b/u);
    },
  },
  {
    id: "db.wrong-table-suggests-real-one",
    mode,
    title: "a guessed table name answers with the closest real tables",
    async run(context) {
      const file = await makeDatabase(context);
      const singular = db(context, [file, "select count(*) from job_detail"]);
      assert.notEqual(singular.status, 0);
      assert.match(singular.stderr, /\bjob_details\b/u);
      const suffixed = db(context, [
        file,
        "select count(*) from needs_you_tasks",
      ]);
      assert.match(suffixed.stderr, /\bneeds_you\b/u);
    },
  },
  {
    id: "db.schema-first",
    mode,
    title: "one command lists the tables, another the columns of a table",
    async run(context) {
      const file = await makeDatabase(context);
      const tables = db(context, [file, "--schema"]);
      assert.equal(tables.status, 0, tables.output.trim().slice(0, 200));
      for (const table of ["jobs", "job_details", "needs_you"]) {
        assert.match(tables.stdout, new RegExp(`\\b${table}\\b`, "u"));
      }
      const columns = db(context, [file, "--schema", "jobs"]);
      assert.match(columns.stdout, /\bfound_at\b[^\n]*INTEGER/u);
      const rows = db(context, [
        file,
        "select id, stage from jobs order by id",
        "--json",
      ]);
      assert.deepEqual(JSON.parse(rows.stdout), [
        { id: 1, stage: "found" },
        { id: 2, stage: "shortlisted" },
      ]);
    },
  },
  {
    id: "db.never-writes",
    mode,
    title: "the query tool cannot change the database it reads",
    async run(context) {
      const file = await makeDatabase(context);
      const original = digest(file);
      for (const statement of [
        "update jobs set stage = 'hidden'",
        "delete from jobs",
        "drop table needs_you",
        "select 1; delete from jobs",
        "attach database 'other.db' as other",
        "vacuum into 'copy.db'",
        "pragma query_only = off",
      ]) {
        const result = db(context, [file, statement]);
        assert.notEqual(result.status, 0, `"${statement}" must be refused`);
        assert.match(result.stderr, /read-only/iu);
      }
      assert.equal(digest(file), original, "database file changed");
      assert.deepEqual(
        fs.readdirSync(path.dirname(file)),
        ["job-finder.sqlite"],
        "no journal or side files may be left beside the database",
      );
    },
  },
];
