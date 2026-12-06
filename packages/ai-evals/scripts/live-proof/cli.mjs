#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { generateProofArtifacts, verifyProofArtifacts } from "./core.mjs";

function usage() {
  return [
    "Usage:",
    "  node cli.mjs generate --db <sqlite> --out-dir <dir> [--audit-json <file>] [--roster-file <file>] [--since-iso <iso>] [--until-iso <iso>] [--git-sha <sha>] [--thresholds-file <file>] [--salt <salt>] [--private-meta-file <file>]",
    "  node cli.mjs verify --out-dir <dir> [--db <sqlite>] [--audit-json <file>] [--roster-file <file>] [--thresholds-file <file>] [--salt <salt>] [--private-meta-file <file>]",
  ].join("\n");
}

function defaultGitSha() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    console.log(usage());
    process.exit(0);
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      db: { type: "string" },
      "audit-json": { type: "string", multiple: true },
      "roster-file": { type: "string" },
      "since-iso": { type: "string" },
      "until-iso": { type: "string" },
      "git-sha": { type: "string" },
      "thresholds-file": { type: "string" },
      "out-dir": { type: "string" },
      salt: { type: "string" },
      "private-meta-file": { type: "string" },
    },
    strict: true,
  });

  if (command === "generate") {
    if (!values.db || !values["out-dir"]) {
      console.error("generate requires --db and --out-dir.\n" + usage());
      process.exit(2);
    }
    const result = generateProofArtifacts({
      dbPath: values.db,
      auditFiles: values["audit-json"] ?? [],
      rosterFile: values["roster-file"] ?? null,
      sinceIso: values["since-iso"] ?? null,
      untilIso: values["until-iso"] ?? null,
      gitSha: values["git-sha"] ?? defaultGitSha(),
      thresholdsFile: values["thresholds-file"] ?? null,
      outDir: values["out-dir"],
      salt: values.salt ?? null,
      privateMetaFile: values["private-meta-file"] ?? null,
    });
    console.log(
      JSON.stringify({
        ok: true,
        overallPass: result.proof.overallPass,
        outDir: values["out-dir"],
        startedApplications: result.proof.cohort.startedApplications,
      }),
    );
    process.exit(0);
  }

  if (command === "verify") {
    if (!values["out-dir"]) {
      console.error("verify requires --out-dir.\n" + usage());
      process.exit(2);
    }
    const result = verifyProofArtifacts({
      outDir: values["out-dir"],
      dbPath: values.db ?? null,
      auditFiles: values["audit-json"] ?? [],
      rosterFile: values["roster-file"] ?? null,
      thresholdsFile: values["thresholds-file"] ?? null,
      salt: values.salt ?? null,
      privateMetaFile: values["private-meta-file"] ?? null,
    });
    console.log(JSON.stringify({ ok: result.ok, errors: result.errors }));
    process.exit(result.ok ? 0 : 1);
  }

  console.error(`Unknown command: ${command}\n` + usage());
  process.exit(2);
}

main();
