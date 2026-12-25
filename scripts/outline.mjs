// pnpm outline <file...> [--depth <n>] [--match <regex>]
//
// Prints the declarations in a source file with their line ranges, so a large
// file can be opened at the right lines instead of paged through from the top.
// It parses with the TypeScript compiler and does not typecheck, so it answers
// in well under a second for the largest files in the repo.

import fs from "node:fs";
import ts from "typescript";
import path from "node:path";

const HELP = `pnpm outline <file...> [options]

Lists the declarations in each file as "start-end  kind  name".

  --depth <n>      how deep to list nested declarations (default 1: top level;
                   2 adds class members and functions declared inside, without
                   their local constants)
  --match <regex>  list only names matching <regex>, at any depth
                   (case-insensitive)
`;

function parseArgs(argv) {
  const options = { files: [], depth: 1, match: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (arg === "--depth" && argv[i + 1]) {
      options.depth = Number(argv[(i += 1)]);
    } else if (arg === "--match" && argv[i + 1]) {
      try {
        options.match = new RegExp(argv[(i += 1)], "i");
      } catch (error) {
        console.error(error.message);
        process.exit(2);
      }
    } else if (arg.startsWith("--")) {
      console.error(`Unknown option: ${arg}\n\n${HELP}`);
      process.exit(2);
    } else {
      options.files.push(arg);
    }
  }
  if (options.files.length === 0) {
    process.stderr.write(HELP);
    process.exit(2);
  }
  if (!Number.isInteger(options.depth) || options.depth < 1) {
    console.error("--depth needs a whole number of 1 or more.");
    process.exit(2);
  }
  return options;
}

function scriptKind(file) {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isFunctionLike(node) {
  return (
    node !== undefined &&
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
  );
}

// The declarations a node introduces: one for most statements, several for
// `const a = ..., b = ...`.
function declarationsOf(node) {
  if (ts.isFunctionDeclaration(node) && node.name) {
    return [{ kind: "function", name: node.name.text, node }];
  }
  if (ts.isClassDeclaration(node) && node.name) {
    return [{ kind: "class", name: node.name.text, node }];
  }
  if (ts.isInterfaceDeclaration(node)) {
    return [{ kind: "interface", name: node.name.text, node }];
  }
  if (ts.isTypeAliasDeclaration(node)) {
    return [{ kind: "type", name: node.name.text, node }];
  }
  if (ts.isEnumDeclaration(node)) {
    return [{ kind: "enum", name: node.name.text, node }];
  }
  if (ts.isVariableStatement(node)) {
    const single = node.declarationList.declarations.length === 1;
    const flags = node.declarationList.flags;
    const binding =
      flags & ts.NodeFlags.Const
        ? "const"
        : flags & ts.NodeFlags.Let
          ? "let"
          : "var";
    return node.declarationList.declarations
      .filter((declaration) => ts.isIdentifier(declaration.name))
      .map((declaration) => ({
        kind: isFunctionLike(declaration.initializer) ? "function" : binding,
        name: declaration.name.text,
        // A lone declaration takes the statement's range, so the lines include
        // `export const` and any leading decorators.
        node: single ? node : declaration,
        body: declaration.initializer,
      }));
  }
  if (
    (ts.isMethodDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    node.name &&
    (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name))
  ) {
    return [
      {
        kind: ts.isPropertyDeclaration(node) ? "property" : "method",
        name: node.name.text,
        node,
      },
    ];
  }
  if (ts.isConstructorDeclaration(node)) {
    return [{ kind: "method", name: "constructor", node }];
  }
  return [];
}

function outline(sourceFile, options) {
  const lines = [];
  const lineOf = (position) =>
    sourceFile.getLineAndCharacterOfPosition(position).line + 1;

  function visit(node, depth) {
    for (const entry of declarationsOf(node)) {
      const wanted = options.match
        ? options.match.test(entry.name)
        : // Below the top level, local constants are noise; functions,
          // classes and members are what a reader navigates by.
          depth <= options.depth &&
          (depth === 1 || !["const", "let", "var"].includes(entry.kind));
      if (wanted) {
        const start = lineOf(entry.node.getStart(sourceFile));
        const end = lineOf(entry.node.getEnd());
        lines.push(
          `${`${start}-${end}`.padEnd(13)} ${"  ".repeat(depth - 1)}${entry.kind} ${entry.name}`,
        );
      }
      // With --match every depth is searched; otherwise stop at --depth.
      if (options.match || depth < options.depth) {
        ts.forEachChild(entry.body ?? entry.node, (child) =>
          descend(child, depth + 1),
        );
      }
    }
  }

  // Walks through blocks, call arguments and the like without counting them as
  // a level, so a function nested in `describe(() => { ... })` is still found.
  function descend(node, depth) {
    if (declarationsOf(node).length > 0) {
      visit(node, depth);
      return;
    }
    ts.forEachChild(node, (child) => descend(child, depth));
  }

  for (const statement of sourceFile.statements) {
    if (declarationsOf(statement).length > 0) {
      visit(statement, 1);
    } else if (options.match || options.depth > 1) {
      // Declarations inside a top-level call or block sit one level down.
      ts.forEachChild(statement, (child) => descend(child, 2));
    }
  }
  return lines;
}

const options = parseArgs(process.argv.slice(2));
let failed = false;
for (const file of options.files) {
  const absolute = path.resolve(process.env.INIT_CWD ?? process.cwd(), file);
  let text;
  try {
    text = fs.readFileSync(absolute, "utf8");
  } catch (error) {
    console.error(
      `${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
    failed = true;
    continue;
  }
  const sourceFile = ts.createSourceFile(
    absolute,
    text,
    ts.ScriptTarget.Latest,
    false,
    scriptKind(absolute),
  );
  const lines = outline(sourceFile, options);
  const total =
    text.length === 0
      ? 0
      : sourceFile.getLineAndCharacterOfPosition(text.length - 1).line + 1;
  console.log(`${file} (${total} lines)`);
  for (const line of lines) console.log(line);
}
if (failed) process.exitCode = 1;
