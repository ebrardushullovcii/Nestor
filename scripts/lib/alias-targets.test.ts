import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import desktop from "../../apps/desktop/electron.vite.config";
import vitest from "../../vitest.config";
import base from "../../tsconfig.base.json";
import app from "../../apps/desktop/tsconfig.json";

test("workspace aliases in TypeScript, Vitest and every desktop bundle resolve on disk", () => {
  const missing: string[] = [];
  function check(name: string, target: string) {
    if (!existsSync(target.replace(/\/\*$/, "")))
      missing.push(`${name} → ${target}`);
  }
  for (const [dir, config] of [
    [".", base],
    ["apps/desktop", app],
  ] as const) {
    for (const [name, targets] of Object.entries(
      config.compilerOptions.paths,
    )) {
      for (const target of targets) check(name, path.resolve(dir, target));
    }
  }
  const bundles = desktop({ command: "build", mode: "production" });
  for (const config of [
    vitest,
    bundles.main,
    bundles.preload,
    bundles.renderer,
  ]) {
    if (!config || !("resolve" in config))
      throw new Error("Missing bundle resolution config");
    const aliases = config.resolve?.alias;
    if (!aliases || Array.isArray(aliases))
      throw new Error("Expected an alias map");
    for (const [name, target] of Object.entries(aliases)) {
      if (typeof target !== "string")
        throw new Error(`Invalid alias target for ${name}`);
      check(name, target);
    }
  }
  expect(missing).toEqual([]);
});
