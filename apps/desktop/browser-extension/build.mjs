#!/usr/bin/env node
// Builds Nestor Browser Companion into ./dist with the esbuild the monorepo already installs (no extra dependency):
//   node apps/desktop/browser-extension/build.mjs [--watch]
// background.js is an ES module service worker; content.js is a classic script (content scripts can't import);
// the pages load onboarding.js and settings.js as modules. Static files are copied as they are.

import console from "node:console"
import { cp, mkdir, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import process from "node:process"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, "dist")
const watch = process.argv.includes("--watch")

/**
 * esbuild is a dependency of vite and electron-vite, not of this folder, and pnpm does not hoist it. Resolve it the
 * way those packages do, so the same install works offline on every platform.
 */
async function loadEsbuild() {
  const anchors = [
    path.join(root, "package.json"),
    path.join(root, "..", "package.json"),
    path.join(root, "..", "..", "..", "package.json"),
  ]
  for (const anchor of anchors) {
    const require = createRequire(anchor)
    for (const via of [null, "vite", "electron-vite"]) {
      try {
        const resolved = via === null
          ? require.resolve("esbuild")
          : createRequire(require.resolve(`${via}/package.json`)).resolve("esbuild")
        return await import(pathToFileURL(resolved).href)
      } catch {
        // Try the next anchor.
      }
    }
  }
  throw new Error("esbuild was not found. Run `pnpm install` at the repository root first.")
}

const esbuild = await loadEsbuild()
const target = ["chrome125"]
const common = {
  bundle: true,
  target,
  platform: "browser",
  legalComments: "none",
  sourcemap: false,
  minify: false,
  logLevel: "info",
  charset: "utf8",
}

const builds = [
  { entryPoints: { "meeting-watch": "src/meeting/watch.mjs" }, format: "iife" },
  { entryPoints: { background: "src/background/index.ts" }, format: "esm" },
  { entryPoints: { content: "src/content/page-status.ts" }, format: "iife" },
  { entryPoints: { onboarding: "src/pages/onboarding.ts", settings: "src/pages/settings.ts" }, format: "esm" },
].map((build) => ({ ...common, ...build, absWorkingDir: root, outdir: dist }))

const STATIC = ["manifest.json", "onboarding.html", "settings.html", "pages.css", "icons", "LICENSE"]

async function copyStatic() {
  for (const file of ["offscreen.html", "offscreen.mjs", "tab-audio.mjs", "pcm-worklet.mjs"])
    await cp(path.join(root, "src/meeting", file), path.join(dist, file))
  for (const entry of STATIC) await cp(path.join(root, entry), path.join(dist, entry), { recursive: true })
}

await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })
await copyStatic()

if (watch) {
  const contexts = await Promise.all(builds.map((options) => esbuild.context(options)))
  await Promise.all(contexts.map((context) => context.watch()))
  console.log("Watching for changes; static files were copied once (re-run to copy them again).")
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)))
  console.log(`Nestor Browser Companion built into ${path.relative(process.cwd(), dist) || "."}`)
}
