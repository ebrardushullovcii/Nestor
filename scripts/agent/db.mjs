#!/usr/bin/env node
// Read a SQLite database (a Job Finder profile, an eval's job store) without
// being able to change it, and without guessing its schema: a wrong column or
// table name answers with the names that do exist.

import fs from "node:fs";

const usage = `Usage: node scripts/agent/db.mjs <database.sqlite> --schema [table]
       node scripts/agent/db.mjs <database.sqlite> "<sql>" [--json] [--limit N]

  --schema            list the tables and views
  --schema <table>    list that table's columns and indexes
  "<sql>"             run one or more statements; rows print as tab-separated
                      text with a header, or as JSON with --json
  --limit N           print at most N rows per statement (default 200, 0 = all)

Requires Node 24.10+ for SQLite authorization. Only read queries and schema
inspection are allowed. Use a disposable snapshot for sensitive data.

Read the schema before the first query on a table. Job Finder names are not
the usual guesses: jobs has stage, found_at and posted_at, not status or
created_at.
`;

function fail(message, code = 1) {
  console.error(`db: ${message}`);
  process.exit(code);
}

/** Splits SQL text into statements, ignoring semicolons in strings and comments. */
function splitStatements(sql) {
  const statements = [];
  let current = "";
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];
    if (character === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end;
      current += "\n";
    } else if (character === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      index = end === -1 ? sql.length : end + 1;
      current += " ";
    } else if (
      character === "'" ||
      character === '"' ||
      character === "`" ||
      character === "["
    ) {
      const close = character === "[" ? "]" : character;
      let end = index + 1;
      while (end < sql.length) {
        if (sql[end] === close) {
          if (close !== "]" && sql[end + 1] === close) end += 2;
          else break;
        } else end += 1;
      }
      current += sql.slice(index, end + 1);
      index = end;
    } else if (character === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
    } else current += character;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const kept = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = kept;
    }
  }
  return row[b.length];
}

/** The candidates most like `name`: same words, one inside the other, or a near spelling. */
function closest(name, candidates) {
  const target = name.toLowerCase();
  const words = new Set(target.split("_").filter((word) => word.length > 1));
  return candidates
    .map((candidate) => {
      const lower = candidate.toLowerCase();
      let score = 0;
      if (lower.includes(target) || target.includes(lower)) score += 6;
      for (const word of lower.split("_")) if (words.has(word)) score += 3;
      const distance = editDistance(target, lower);
      if (distance <= Math.max(2, Math.floor(target.length / 2)))
        score += 4 - Math.min(distance, 3);
      return { candidate, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.candidate.localeCompare(b.candidate))
    .slice(0, 6)
    .map((entry) => entry.candidate);
}

const quoted = (name) => `"${name.replaceAll('"', '""')}"`;

function tableNames(database) {
  return database
    .prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
}

function columnsOf(database, table) {
  return database.prepare(`PRAGMA table_info(${quoted(table)})`).all();
}

function showSchema(database, table) {
  const tables = tableNames(database);
  if (!table) {
    for (const entry of tables) {
      const count = columnsOf(database, entry.name).length;
      console.log(
        `${entry.name}${entry.type === "view" ? " (view)" : ""}\t${count} columns`,
      );
    }
    return;
  }
  const match = tables.find(
    (entry) => entry.name.toLowerCase() === table.toLowerCase(),
  );
  if (!match) {
    const near = closest(
      table,
      tables.map((entry) => entry.name),
    );
    fail(
      `no table or view named ${table}.` +
        (near.length ? ` Closest: ${near.join(", ")}.` : "") +
        " List them all with --schema.",
    );
  }
  for (const column of columnsOf(database, match.name)) {
    const parts = [column.name, column.type || "ANY"];
    if (column.pk) parts.push("PRIMARY KEY");
    if (column.notnull) parts.push("NOT NULL");
    if (column.dflt_value !== null) parts.push(`DEFAULT ${column.dflt_value}`);
    console.log(parts.join("\t"));
  }
  const indexes = database
    .prepare(`PRAGMA index_list(${quoted(match.name)})`)
    .all();
  if (indexes.length > 0) {
    console.log(`\nindexes: ${indexes.map((index) => index.name).join(", ")}`);
  }
}

/** Extra lines for a "no such column/table" error: what does exist. */
function schemaHint(database, statement, message) {
  const tables = tableNames(database).map((entry) => entry.name);
  const missingTable = /no such table: ([\w.]+)/u.exec(message)?.[1];
  if (missingTable) {
    const name = missingTable.split(".").at(-1);
    const near = closest(name, tables);
    return [
      near.length
        ? `Closest tables: ${near.join(", ")}`
        : `Tables: ${tables.join(", ")}`,
      "List them all: node scripts/agent/db.mjs <database> --schema",
    ];
  }
  const missingColumn = /no such column: ([\w.]+)/u.exec(message)?.[1];
  if (!missingColumn) return [];
  const name = missingColumn.split(".").at(-1);
  const byLowerName = new Map(
    tables.map((table) => [table.toLowerCase(), table]),
  );
  const referenced = [
    ...new Set(
      [...statement.matchAll(/\b(?:from|join|update|into)\s+["`[]?(\w+)/giu)]
        .map((match) => byLowerName.get(match[1].toLowerCase()))
        .filter(Boolean),
    ),
  ];
  if (referenced.length === 0) {
    return [`Tables: ${tables.join(", ")}`, "Columns of one: --schema <table>"];
  }
  const lines = [];
  for (const table of referenced) {
    const columns = columnsOf(database, table).map((column) => column.name);
    lines.push(`Columns of ${table}: ${columns.join(", ")}`);
    const near = closest(name, columns);
    if (near.length)
      lines.push(`Closest to ${name} in ${table}: ${near.join(", ")}`);
  }
  return lines;
}

function printable(value) {
  if (value === null) return "NULL";
  if (value instanceof Uint8Array) return `<blob ${value.length} bytes>`;
  return String(value).replaceAll("\t", " ").replaceAll("\n", "\\n");
}

// Reserve explicit aliases first so a duplicate "id" never takes an "id_2"
// belonging to a later column.
function jsonKeys(header) {
  const reserved = new Set(header);
  const counts = new Map();
  return header.map((name) => {
    let count = counts.get(name) ?? 0;
    let key = name;
    if (count) {
      do {
        key = `${name}_${++count}`;
      } while (reserved.has(key));
      reserved.add(key);
      console.error(
        `db: duplicate column "${name}" returned as "${key}" in JSON.`,
      );
    }
    counts.set(name, count || 1);
    return key;
  });
}

function jsonSafe(row, keys) {
  return Object.fromEntries(
    row.map((value, index) => [
      keys[index],
      typeof value === "bigint"
        ? value.toString()
        : value instanceof Uint8Array
          ? `<blob ${value.length} bytes>`
          : value,
    ]),
  );
}

const positional = [];
const flags = { json: false, schema: false, limit: 200 };
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  if (argument === "--help" || argument === "-h") {
    console.log(usage);
    process.exit(0);
  } else if (argument === "--json") flags.json = true;
  else if (argument === "--schema") flags.schema = true;
  else if (argument === "--limit") {
    flags.limit = Number(argv[(index += 1)]);
    if (!Number.isInteger(flags.limit) || flags.limit < 0)
      fail("--limit takes a whole number.", 2);
  } else if (argument.startsWith("--"))
    fail(`unknown option ${argument}. Run with --help.`, 2);
  else positional.push(argument);
}

const [file, second] = positional;
if (!file) {
  console.error(usage);
  process.exit(2);
}
if (!fs.existsSync(file)) fail(`no database at ${file}.`, 2);

const { DatabaseSync, constants } = await import("node:sqlite");
if (!DatabaseSync.prototype.setAuthorizer) {
  fail(
    `this needs Node 24.10+ for SQLite authorization (running ${process.version}).`,
    2,
  );
}

let database;
try {
  database = new DatabaseSync(file, { readOnly: true });
  // readOnly alone permits ATTACH and VACUUM INTO. Allow just the two
  // introspection pragmas used by --schema and the spelling hints.
  const reads = new Set([
    constants.SQLITE_READ,
    constants.SQLITE_SELECT,
    constants.SQLITE_FUNCTION,
    constants.SQLITE_RECURSIVE,
  ]);
  database.setAuthorizer((action, name) =>
    reads.has(action) ||
    (action === constants.SQLITE_PRAGMA &&
      (name === "table_info" || name === "index_list"))
      ? constants.SQLITE_OK
      : constants.SQLITE_DENY,
  );
} catch (error) {
  fail(`cannot open ${file} (${error.message}).`);
}

try {
  // sqlite3 shell habits: `.tables` and `.schema <table>` mean --schema here.
  const dotCommand = /^\.(tables|schema)\b\s*(\S*)/u.exec(second ?? "");
  if (flags.schema || dotCommand) {
    showSchema(database, flags.schema ? second : dotCommand[2] || undefined);
  } else if (!second) {
    fail("give a query in quotes, or --schema. Run with --help.", 2);
  } else if (second.trimStart().startsWith(".")) {
    fail(
      "dot commands belong to the sqlite3 shell. Use --schema [table] here.",
      2,
    );
  } else {
    const results = [];
    for (const statement of splitStatements(second)) {
      let prepared;
      const rows = [];
      let more = false;
      try {
        prepared = database.prepare(statement);
        prepared.setReturnArrays(true);
        for (const row of prepared.iterate()) {
          if (flags.limit !== 0 && rows.length >= flags.limit) {
            more = true;
            break;
          }
          rows.push(row);
        }
      } catch (error) {
        const message = error.message ?? String(error);
        // SQLite's primary result code is the low byte of an extended code.
        const primary = error.errcode & 0xff;
        if (
          primary === 23 /* SQLITE_AUTH */ ||
          primary === 8 /* SQLITE_READONLY */
        ) {
          fail("refused: this tool is read-only. Use SELECT or --schema.");
        }
        console.error(`db: ${message}`);
        for (const line of schemaHint(database, statement, message))
          console.error(line);
        process.exit(1);
      }
      const header = prepared.columns().map((column) => column.name);
      if (flags.json) {
        const keys = jsonKeys(header);
        results.push(rows.map((row) => jsonSafe(row, keys)));
      } else {
        if (header.length > 0) console.log(header.join("\t"));
        for (const row of rows) console.log(row.map(printable).join("\t"));
      }
      if (more)
        console.error(
          `... more rows; raise --limit (now ${flags.limit}) or narrow the query.`,
        );
    }
    if (flags.json) {
      console.log(
        JSON.stringify(results.length === 1 ? results[0] : results, null, 2),
      );
    }
  }
} finally {
  database.close();
}
