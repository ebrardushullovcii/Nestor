import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const read = (context, file) => fs.readFileSync(context.tool(file), "utf8");

export default [
  {
    id: "lint.ai-evals-globals",
    mode: "eslint-no-undef",
    kind: "guard",
    title: "AI eval scripts have Node and browser globals for no-undef",
    async run(context) {
      // Keep the pre-install replay dependency-free. Inspect the actual matching
      // config block, then exercise no-undef with ESLint when installed.
      const config = read(context, "eslint.config.mjs");
      const block = config.match(
        /files:\s*\[[^\]]*['"]packages\/ai-evals\/scripts\/\*\*(?:\/\*\.mjs)?['"][^\]]*\],\s*languageOptions:\s*\{\s*globals:\s*\{([^}]+)\}/u,
      )?.[1];
      assert.match(block ?? "", /\.\.\.globals\.node\b/u);
      assert.match(block ?? "", /\.\.\.globals\.browser\b/u);
      if (!fs.existsSync(path.join(context.repoRoot, "node_modules/eslint")))
        return;
      const { ESLint } = await import("eslint");
      const lint = new ESLint({ cwd: context.repoRoot });
      for (const filePath of [
        "packages/ai-evals/scripts/run.mjs",
        "packages/ai-evals/scripts/isolated-app/dogfood.mjs",
      ]) {
        const [result] = await lint.lintText(
          "console.log(process.pid, Buffer, window, document, unknownSentinel);",
          { filePath },
        );
        const errors = result.messages.filter(
          (msg) => msg.ruleId === "no-undef",
        );
        assert.equal(errors.length, 1, filePath);
        assert.match(errors[0].message, /unknownSentinel/u);
      }
    },
  },
  {
    id: "docs.dogfood-areas",
    mode: "dogfood-area-drift",
    title:
      "both guides count all 13 areas and Testing lists the registry including schedule",
    async run(context) {
      const registry = context.tool(
        "packages/ai-evals/scripts/isolated-app/dogfood-areas.mjs",
      );
      const { DOGFOOD_AREA_IDS: ids } = await import(
        pathToFileURL(registry).href
      );
      assert.equal(ids.length, 13);
      assert.ok(ids.includes("schedule"));
      for (const file of ["AGENTS.md", "docs/TESTING.md"]) {
        const lines = read(context, file)
          .split("\n")
          .filter(
            (line) =>
              line.includes("canonical areas") && line.includes("--list-areas"),
          );
        assert.ok(lines.length, file);
        for (const line of lines) {
          assert.match(line, /\b13 canonical areas\b/u, file);
          if (file === "docs/TESTING.md") {
            const names = [...line.matchAll(/`([a-z-]+)`/gu)].map(
              (match) => match[1],
            );
            assert.deepEqual(
              names.filter((name) => name !== "fresh-start").sort(),
              [...ids].sort(),
            );
          }
        }
      }
    },
  },
  {
    id: "docs.video-sampling",
    mode: "video-sampling-limit",
    title:
      "review guidance distinguishes 30fps capture from the 24fps read_file limit",
    run(context) {
      assert.match(
        read(context, "docs/TESTING.md"),
        /30\s*fps[^\n]*read_file[^\n]*VideoOptions\.FPS`?\s*(?:<=|≤)\s*24\b/iu,
      );
    },
  },
];
