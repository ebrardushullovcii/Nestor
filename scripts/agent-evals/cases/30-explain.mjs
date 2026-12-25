// Corpus replay: every row of corpus/failures.jsonl is the output of a
// command that failed in a real agent session (paths shortened, nothing
// personal). Piping that output to the doctor must name the right trap and a
// fix the agent can run; ordinary red tests and lint errors must stay quiet.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const corpus = fs
  .readFileSync(
    path.join(import.meta.dirname, "..", "corpus", "failures.jsonl"),
    "utf8",
  )
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line));

// What the advice must contain for each trap to count as actionable.
const expectedFix = {
  "deps-missing": /pnpm install --frozen-lockfile/u,
  "pnpm-native-launcher": /pnpm exec turbo/u,
  "media-tooling-missing": /scripts\/agent\/img\.mjs/u,
  "sqlite-schema-guess": /scripts\/agent\/db\.mjs/u,
  "zsh-unquoted-glob": /quote/iu,
  "desktop-not-built": /pnpm --filter @nestor\/desktop build/u,
  "removed-skill-path": /packages\/ai-evals\/scripts\/isolated-app\/cli\.mjs/u,
  "heavy-wrapper-missing": /scripts\/agent\/heavy\.mjs/u,
  "vitest-no-test-files": /inside/iu,
};

function explain(context, text) {
  const doctor = context.tool("scripts/agent/doctor.mjs");
  const result = context.run(context.node, [doctor, "explain", "--json"], {
    input: text,
  });
  assert.equal(result.status, 0, result.output.trim().slice(0, 200));
  return JSON.parse(result.stdout).matches;
}

const traps = [...new Set(corpus.map((row) => row.expect).filter(Boolean))];

export default [
  ...traps.map((trap) => ({
    id: `explain.${trap}`,
    mode: trap,
    title: `real "${trap}" failures get the fix that works here`,
    async run(context) {
      const rows = corpus.filter((row) => row.expect === trap);
      for (const row of rows) {
        const matches = explain(context, row.output);
        const match = matches.find((entry) => entry.id === trap);
        assert.ok(
          match,
          `${row.id}: no "${trap}" advice for: ${row.output.slice(0, 90)}`,
        );
        assert.match(
          match.fix,
          expectedFix[trap],
          `${row.id}: advice is not actionable`,
        );
      }
    },
  })),
  {
    id: "explain.quiet-on-ordinary-failures",
    mode: "explain-precision",
    kind: "guard",
    title: "red tests, type errors and lint errors get no environment advice",
    async run(context) {
      for (const row of corpus.filter((entry) => entry.expect === null)) {
        const matches = explain(context, row.output);
        assert.deepEqual(
          matches.map((entry) => entry.id),
          [],
          `${row.id}: unexpected advice`,
        );
      }
    },
  },
];
