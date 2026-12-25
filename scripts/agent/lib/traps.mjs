// Environment traps that coding agents hit repeatedly in this repo, each with
// the output that identifies it and the fix that works here. The patterns
// match a failed command's output; ordinary red tests, type errors and lint
// errors must match none of them. `scripts/agent-evals` replays real outputs
// against this list.

// Binaries the workspace installs. A missing one means there is no install;
// tools the repo never depends on (tsx, vite-node) are deliberately absent.
const installed = "(?:vitest|tsc|eslint|electron-vite|turbo|prettier|knip)";

export const traps = [
  {
    id: "deps-missing",
    title: "Dependencies are not installed in this checkout",
    pattern: new RegExp(
      [
        "node_modules missing, did you mean to install",
        "ls: (?:\\S*/)?node_modules(?:/\\S*)?: No such file",
        `(?:sh|zsh|bash): (?:line \\d+: )?${installed}: command not found`,
        `command not found: ${installed}\\b`,
        `Command "${installed}" not found`,
      ].join("|"),
      "u",
    ),
    fix: "New worktrees start without node_modules. From the repo root run `pnpm install --frozen-lockfile --prefer-offline`, then retry. Do not symlink node_modules from another checkout and do not use npx.",
  },
  {
    id: "pnpm-native-launcher",
    title: "The launcher could not resolve pnpm",
    pattern: /no shell-free pnpm (?:JavaScript )?entry point/u,
    fix: "Check that pnpm --version matches packageManager in package.json and inspect PATH with node scripts/agent/doctor.mjs. Older launchers may not recognize native pnpm. With the pinned version active, try `pnpm exec turbo <task>` or `pnpm --filter <package> <task>`.",
  },
  {
    id: "media-tooling-missing",
    title: "PIL, numpy and ImageMagick are not installed here",
    pattern:
      /No module named '(?:PIL|numpy|cv2)'|\b(?:magick|convert|montage)(?: not found|: command not found)|command not found: (?:magick|convert|montage)\b/u,
    fix: "Do not install them. `node scripts/agent/img.mjs` reads a PNG's size and pixel colours, crops and enlarges a region, measures contrast and diffs two screenshots (`--help` lists the commands). For a video frame: `ffmpeg -ss <seconds> -i <clip> -frames:v 1 frame.png`.",
  },
  {
    id: "sqlite-schema-guess",
    title: "A guessed column or table name",
    pattern: /no such (?:column|table): /u,
    fix: "Read the schema before the query: `node scripts/agent/db.mjs <database> --schema [table]`. Queries run through it are read-only, and a wrong name answers with the real ones.",
  },
  {
    id: "zsh-unquoted-glob",
    title: "An unquoted glob that matched nothing in zsh",
    pattern: /no matches found: /u,
    fix: "zsh stops the whole command when an unquoted glob matches nothing. Quote the pattern (`--include='*.ts'`, `rg -g '*.ts'`), and list files with `rg --files -g '<glob>'` instead of `ls <glob>`.",
  },
  {
    id: "desktop-not-built",
    title: "The desktop app is not built in this checkout",
    pattern:
      /apps\/desktop\/out(?:\/[\w./-]*)?: No such file|Cannot find module '[^']*apps\/desktop\/out\//u,
    fix: "Build it once per batch, and only when you will run the built app: `node scripts/agent/heavy.mjs -- pnpm --filter @nestor/desktop build`.",
  },
  {
    id: "removed-skill-path",
    title: "A path inside the removed verify-nestor skill",
    pattern:
      /\.(?:claude|agents)\/skills\/verify-nestor[^\n]*(?:No such file|Cannot find module|not found)/u,
    fix: "That skill was removed. Its driver is `node packages/ai-evals/scripts/isolated-app/cli.mjs` (up, doctor, drive, db, down, build); docs/AGENT_QA.md describes it.",
  },
  {
    id: "heavy-wrapper-missing",
    title: "The old `heavy` wrapper from the campaign folder",
    pattern:
      /no such file or directory: [^\n]*nestor-agent-work\/bin\/heavy|nestor-agent-work\/bin\/heavy: (?:No such file|command not found)|nestor-heavy-\d+\.lock(?:\/owner)?: No such file/u,
    fix: "That wrapper lived outside the repo. Use `node scripts/agent/heavy.mjs -- <command>`; its slot is `nestor-heavy/slot.lock` in the temp folder.",
  },
  {
    id: "vitest-no-test-files",
    title: "vitest found no test file at that path",
    pattern: /No test files found/u,
    fix: "vitest only collects `*.test.ts` and `*.test.tsx` files inside the folder it runs in. Check the path with `ls`. Under `pnpm --filter <package> exec vitest run`, give the path relative to that package. A scratch test has to sit inside the checkout to be collected.",
  },
];

/** The traps whose pattern appears in a failed command's output. */
export function explain(output) {
  return traps
    .filter((trap) => trap.pattern.test(output))
    .map(({ id, title, fix }) => ({ id, title, fix }));
}
