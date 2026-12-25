// A private monorepo still has entry exports used outside Knip's graph.
// Match existing findings by file, kind and symbol, never by a count. Files,
// imports and dependencies are checked in full, including on the first run.
// Run pnpm exec knip to see the full inventory without this preprocessor.
import { readFileSync } from "node:fs";
import path from "node:path";

export default function baseline(result) {
  const known = JSON.parse(
    readFileSync(new URL("./knip-baseline.json", import.meta.url), "utf8"),
  );
  for (const kind of ["exports", "types", "duplicates"]) {
    for (const group of Object.values(result.issues[kind])) {
      for (const [key, issue] of Object.entries(group)) {
        const file = path
          .relative(result.cwd, issue.filePath)
          .split(path.sep)
          .join("/");
        const name =
          issue.symbols
            ?.map((s) => s.symbol)
            .sort()
            .join("+") ?? issue.symbol;
        if (known[file]?.[kind]?.includes(name)) {
          delete group[key];
          result.counters[kind]--;
        }
      }
    }
  }
  return result;
}
