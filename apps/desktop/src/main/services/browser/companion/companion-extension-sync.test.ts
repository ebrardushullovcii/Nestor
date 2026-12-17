import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readCompanionBuildInfo } from "./companion-build-info";
import { syncStableExtensionFolder } from "./companion-extension-sync";

let rootDir: string;
let sourceDir: string;
let userDataDir: string;

async function writeBundle(
  directory: string,
  buildId: string,
  files: Record<string, string>,
): Promise<void> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const allFiles: Record<string, string> = {
    "manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Nestor Companion",
      version: "0.3.0",
    }),
    "build-info.json": JSON.stringify({
      buildId,
      extensionVersion: "0.3.0",
      capabilities: ["personSend.watch"],
    }),
    ...files,
  };
  for (const [relativePath, content] of Object.entries(allFiles)) {
    const fullPath = join(directory, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
  }
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), "nestor-ext-sync-"));
  sourceDir = join(rootDir, "bundled-extension");
  userDataDir = join(rootDir, "user-data");
  await mkdir(userDataDir, { recursive: true });
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

describe("syncStableExtensionFolder", () => {
  it("mirrors bundled extension files and nested directories into <userData>/browser-extension", async () => {
    await writeBundle(sourceDir, "build-001", {
      "background.js": "console.log('v1');",
      "icons/icon-16.png": "png-v1",
    });

    const result = syncStableExtensionFolder(sourceDir, userDataDir);
    const expectedTarget = join(userDataDir, "browser-extension");

    expect(result).toEqual({
      directory: expectedTarget,
      synced: true,
      usedFallback: false,
    });
    expect(await readFile(join(expectedTarget, "background.js"), "utf8")).toBe(
      "console.log('v1');",
    );
    expect(
      await readFile(join(expectedTarget, "icons/icon-16.png"), "utf8"),
    ).toBe("png-v1");
    expect(readCompanionBuildInfo(expectedTarget)?.buildId).toBe("build-001");
  });

  it("skips disk writes when buildId already matches and all expected files exist", async () => {
    await writeBundle(sourceDir, "build-001", {
      "background.js": "console.log('v1');",
      "icons/icon-16.png": "png-v1",
    });

    const initial = syncStableExtensionFolder(sourceDir, userDataDir);
    expect(initial.synced).toBe(true);

    const backgroundPath = join(initial.directory, "background.js");
    const sentinelTime = new Date("2024-01-02T03:04:05.000Z");
    await utimes(backgroundPath, sentinelTime, sentinelTime);
    const mtimeBefore = (await stat(backgroundPath)).mtimeMs;

    const repeat = syncStableExtensionFolder(sourceDir, userDataDir);
    const mtimeAfter = (await stat(backgroundPath)).mtimeMs;

    expect(repeat).toEqual({
      directory: initial.directory,
      synced: false,
      usedFallback: false,
    });
    expect(mtimeAfter).toBe(mtimeBefore);
  });

  it("re-mirrors when buildId matches but an expected file is missing from the target", async () => {
    await writeBundle(sourceDir, "build-001", {
      "background.js": "console.log('v1');",
      "icons/icon-16.png": "png-v1",
    });

    const initial = syncStableExtensionFolder(sourceDir, userDataDir);
    const iconPath = join(initial.directory, "icons/icon-16.png");
    await rm(iconPath);
    expect(existsSync(iconPath)).toBe(false);

    const repaired = syncStableExtensionFolder(sourceDir, userDataDir);
    expect(repaired).toEqual({
      directory: initial.directory,
      synced: true,
      usedFallback: false,
    });
    expect(await readFile(iconPath, "utf8")).toBe("png-v1");
  });

  it("cleanly overwrites updated files and removes stale files and folders when buildId changes", async () => {
    await writeBundle(sourceDir, "build-001", {
      "background.js": "console.log('v1');",
      "stale-root.js": "legacy",
      "stale-dir/old.js": "legacy-nested",
      "icons/icon-16.png": "png-v1",
      "icons/old-icon.png": "old-png",
    });

    const first = syncStableExtensionFolder(sourceDir, userDataDir);
    expect(first.synced).toBe(true);

    await writeBundle(sourceDir, "build-002", {
      "background.js": "console.log('v2');",
      "new-chunk.js": "fresh",
      "icons/icon-16.png": "png-v2",
    });

    const upgraded = syncStableExtensionFolder(sourceDir, userDataDir);
    expect(upgraded).toEqual({
      directory: first.directory,
      synced: true,
      usedFallback: false,
    });
    expect(await readFile(join(upgraded.directory, "background.js"), "utf8")).toBe(
      "console.log('v2');",
    );
    expect(await readFile(join(upgraded.directory, "new-chunk.js"), "utf8")).toBe(
      "fresh",
    );
    expect(
      await readFile(join(upgraded.directory, "icons/icon-16.png"), "utf8"),
    ).toBe("png-v2");
    expect(readCompanionBuildInfo(upgraded.directory)?.buildId).toBe(
      "build-002",
    );
    expect(existsSync(join(upgraded.directory, "stale-root.js"))).toBe(false);
    expect(existsSync(join(upgraded.directory, "stale-dir"))).toBe(false);
    expect(existsSync(join(upgraded.directory, "icons/old-icon.png"))).toBe(
      false,
    );
  });

  it("falls back gracefully to sourceDir when the source folder is absent or incomplete", async () => {
    const missingSource = join(rootDir, "does-not-exist");
    expect(syncStableExtensionFolder(missingSource, userDataDir)).toEqual({
      directory: missingSource,
      synced: false,
      usedFallback: true,
    });
    expect(existsSync(join(userDataDir, "browser-extension"))).toBe(false);

    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, "background.js"), "no manifest", "utf8");
    expect(syncStableExtensionFolder(sourceDir, userDataDir)).toEqual({
      directory: sourceDir,
      synced: false,
      usedFallback: true,
    });
    expect(existsSync(join(userDataDir, "browser-extension"))).toBe(false);
  });

  it("falls back gracefully to sourceDir when mirroring into userData fails", async () => {
    await writeBundle(sourceDir, "build-001", {
      "background.js": "console.log('v1');",
    });
    const blockedUserDataPath = join(rootDir, "not-a-directory");
    await writeFile(blockedUserDataPath, "blocker", "utf8");

    expect(syncStableExtensionFolder(sourceDir, blockedUserDataPath)).toEqual({
      directory: sourceDir,
      synced: false,
      usedFallback: true,
    });
  });
});
