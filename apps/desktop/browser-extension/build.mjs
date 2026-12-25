#!/usr/bin/env node
// Builds Nestor Browser Companion into ./dist with the esbuild the monorepo already installs (no extra dependency):
//   node apps/desktop/browser-extension/build.mjs [--watch]
// background.js is an ES module service worker; content.js is a classic script (content scripts can't import);
// the pages load onboarding.js and settings.js as modules. Static files are copied as they are.

import console from "node:console"
import { createHash } from "node:crypto"
import { realpathSync } from "node:fs"
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import process from "node:process"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, "dist")

export const COMPANION_CAPABILITIES = ["personSend.watch"]

const STATIC = ["manifest.json", "onboarding.html", "settings.html", "pages.css", "icons", "LICENSE"]
const HASHED_ROOT_FILES = ["manifest.json", "onboarding.html", "settings.html", "pages.css"]
const TEXT_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".html", ".css"])
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[^.]+$/iu

async function listSourceFiles(dir, baseDir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(full, baseDir)))
    } else if (entry.isFile() && !TEST_FILE_PATTERN.test(entry.name)) {
      const rel = path.relative(baseDir, full).split(path.sep).join("/")
      files.push({ full, rel })
    }
  }
  return files
}

/**
 * Computes a deterministic content-based build ID across extension sources and manifest.json,
 * independent of OS path separators or CRLF/LF checkout endings.
 */
export async function computeCompanionBuildInfo(extensionRoot = root) {
  const manifestPath = path.join(extensionRoot, "manifest.json")
  const manifestRaw = await readFile(manifestPath, "utf8")
  const manifest = JSON.parse(manifestRaw)
  const extensionVersion = typeof manifest.version === "string" ? manifest.version : "0.0.0"

  const rootFiles = (
    await Promise.all(
      HASHED_ROOT_FILES.map(async (name) => {
        const full = path.join(extensionRoot, name)
        try {
          await readFile(full)
          return { full, rel: name }
        } catch {
          return null
        }
      }),
    )
  ).filter(Boolean)

  const inputs = [...rootFiles, ...(await listSourceFiles(path.join(extensionRoot, "src"), extensionRoot))]
  inputs.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0))

  const hash = createHash("sha256")
  for (const file of inputs) {
    hash.update(file.rel)
    hash.update("\0")
    if (TEXT_EXTENSIONS.has(path.extname(file.rel).toLowerCase())) {
      const text = await readFile(file.full, "utf8")
      hash.update(text.replace(/\r\n/g, "\n"), "utf8")
    } else {
      hash.update(await readFile(file.full))
    }
    hash.update("\0")
  }

  return {
    buildId: hash.digest("hex").slice(0, 16),
    extensionVersion,
    capabilities: [...COMPANION_CAPABILITIES],
  }
}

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

async function copyStatic() {
  await cp(path.join(root, "src/meeting/offscreen.html"), path.join(dist, "offscreen.html"))
  for (const entry of STATIC) await cp(path.join(root, entry), path.join(dist, entry), { recursive: true })
}

// Keep the local cache key separate from the public extension build ID.
// Include every emitted file so an interrupted copy or a watch build cannot
// leave missing or stale bundles behind a matching build-info.json.
const stamp = path.join(root, "../node_modules/.cache/browser-extension.sha256")

async function companionFingerprint(buildInfo, esbuildVersion, inputs) {
  const hash = createHash("sha256").update(JSON.stringify([buildInfo, esbuildVersion]))
  const files = [
    "build.mjs", "tsconfig.json", "LICENSE",
    ...inputs,
    ...(await listSourceFiles(path.join(root, "icons"), root)).map((file) => file.rel),
    ...(await listSourceFiles(dist, root)).map((file) => file.rel),
  ]
  for (const file of files.sort()) {
    hash.update(file).update("\0").update(await readFile(path.join(root, file))).update("\0")
  }
  return hash.digest("hex")
}

async function isCompanionCurrent(buildInfo, esbuildVersion) {
  try {
    const { hash, inputs } = JSON.parse(await readFile(stamp, "utf8"))
    if (!Array.isArray(inputs) || !inputs.length || typeof hash !== "string") return false
    return hash === await companionFingerprint(buildInfo, esbuildVersion, inputs)
  } catch {
    // An old or incomplete stamp, or a removed import, needs a fresh bundle.
    return false
  }
}

async function runBuild() {
  const watch = process.argv.includes("--watch")
  const esbuild = await loadEsbuild()
  const buildInfo = await computeCompanionBuildInfo(root)
  if (!watch && !process.env.CI && !process.argv.includes("--force")) {
    if (await isCompanionCurrent(buildInfo, esbuild.version)) {
      console.log(
        `Nestor Browser Companion already up to date in ${path.relative(process.cwd(), dist) || "."} (buildId ${buildInfo.buildId})`,
      )
      return
    }
  }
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
    define: {
      __NESTOR_COMPANION_BUILD_ID__: JSON.stringify(buildInfo.buildId),
    },
  }

  const builds = [
    { entryPoints: { "meeting-watch": "src/meeting/watch.ts" }, format: "iife" },
    { entryPoints: { offscreen: "src/meeting/offscreen.ts", "pcm-worklet": "src/meeting/pcm-worklet.ts", "frame-worker": "src/meeting/frame-worker.ts" }, format: "esm" },
    { entryPoints: { background: "src/background/index.ts" }, format: "esm" },
    { entryPoints: { content: "src/content/page-status.ts" }, format: "iife" },
    { entryPoints: { onboarding: "src/pages/onboarding.ts", settings: "src/pages/settings.ts" }, format: "esm" },
  ].map((build) => ({ ...common, ...build, absWorkingDir: root, outdir: dist }))

  await rm(dist, { recursive: true, force: true })
  await mkdir(dist, { recursive: true })
  await copyStatic()
  await writeFile(path.join(dist, "build-info.json"), `${JSON.stringify(buildInfo, null, 2)}\n`, "utf8")

  if (watch) {
    const contexts = await Promise.all(builds.map((options) => esbuild.context(options)))
    await Promise.all(contexts.map((context) => context.watch()))
    console.log(
      `Watching for changes (buildId ${buildInfo.buildId}); static files and build-info.json were written once (re-run to refresh them).`,
    )
  } else {
    const results = await Promise.all(builds.map((options) => esbuild.build({ ...options, metafile: true })))
    if (!process.env.CI) {
      // esbuild reports inputs relative to absWorkingDir (root), including imports outside src/.
      const inputs = [...new Set(results.flatMap(({ metafile }) => Object.keys(metafile.inputs)))].sort()
      const hash = await companionFingerprint(buildInfo, esbuild.version, inputs)
      await mkdir(path.dirname(stamp), { recursive: true })
      await writeFile(stamp, JSON.stringify({ hash, inputs }))
    }
    console.log(
      `Nestor Browser Companion built into ${path.relative(process.cwd(), dist) || "."} (buildId ${buildInfo.buildId})`,
    )
  }
}

function safeRealPath(value) {
  try {
    return realpathSync(value)
  } catch {
    return null
  }
}

const invokedDirectly = (() => {
  const entryPath = process.argv[1]
  if (!entryPath) return false
  const modulePath = safeRealPath(fileURLToPath(import.meta.url))
  return modulePath !== null && modulePath === safeRealPath(entryPath)
})()

if (invokedDirectly) {
  await runBuild()
}
