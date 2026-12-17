import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { COMPANION_CAPABILITIES, computeCompanionBuildInfo } from "../build.mjs"
import { createHandshake } from "../src/shared/handshake"
import {
  currentExtensionBuildId,
  decodeFrame,
  helloMessage,
} from "../src/shared/protocol"

const tempDirs: string[] = []

async function createTempExtensionRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-ext-build-info-"))
  tempDirs.push(dir)
  await mkdir(path.join(dir, "src", "background"), { recursive: true })
  await writeFile(
    path.join(dir, "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "Nestor", version: "0.3.0" }, null, 2),
    "utf8",
  )
  await writeFile(
    path.join(dir, "src", "background", "index.ts"),
    "export const ready = true\n",
    "utf8",
  )
  return dir
}

afterEach(async () => {
  vi.unstubAllGlobals()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe("companion build-info and handshake metadata", () => {
  it("computes a deterministic 16-hex content buildId that tracks source and manifest changes", async () => {
    const dir = await createTempExtensionRoot()

    const first = await computeCompanionBuildInfo(dir)
    const second = await computeCompanionBuildInfo(dir)
    expect(first).toEqual(second)
    expect(first.buildId).toMatch(/^[0-9a-f]{16}$/u)
    expect(first.extensionVersion).toBe("0.3.0")
    expect(first.capabilities).toEqual([...COMPANION_CAPABILITIES])
    expect(first.capabilities).toContain("personSend.watch")

    // Test-only files do not alter the bundled extension build ID.
    await writeFile(
      path.join(dir, "src", "background", "index.test.ts"),
      "export const ignored = 1\n",
      "utf8",
    )
    const afterTestFile = await computeCompanionBuildInfo(dir)
    expect(afterTestFile.buildId).toBe(first.buildId)

    // CRLF vs LF produces the same deterministic build ID.
    await writeFile(
      path.join(dir, "src", "background", "index.ts"),
      "export const ready = true\r\n",
      "utf8",
    )
    const afterCrlf = await computeCompanionBuildInfo(dir)
    expect(afterCrlf.buildId).toBe(first.buildId)

    // Source code edits change buildId.
    await writeFile(
      path.join(dir, "src", "background", "index.ts"),
      "export const ready = false\n",
      "utf8",
    )
    const afterSourceEdit = await computeCompanionBuildInfo(dir)
    expect(afterSourceEdit.buildId).not.toBe(first.buildId)

    // Manifest edits change buildId and update extensionVersion.
    await writeFile(
      path.join(dir, "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "Nestor", version: "0.3.1" }, null, 2),
      "utf8",
    )
    const afterManifestEdit = await computeCompanionBuildInfo(dir)
    expect(afterManifestEdit.buildId).not.toBe(afterSourceEdit.buildId)
    expect(afterManifestEdit.extensionVersion).toBe("0.3.1")
  })

  it("reads __NESTOR_COMPANION_BUILD_ID__ safely and sends extensionBuildId and capabilities in hello", async () => {
    expect(currentExtensionBuildId()).toBeUndefined()

    const helloWithoutBuildId = decodeFrame(
      await createHandshake({
        port: 19978,
        credential: { kind: "token", browserId: "browser-1", token: "a".repeat(43) },
        extensionVersion: "0.3.0",
        identity: { browserName: "Google Chrome", browserFamily: "chrome" },
      }).start(),
    )
    expect(helloWithoutBuildId).toMatchObject({
      type: "hello",
      extensionVersion: "0.3.0",
      capabilities: ["personSend.watch"],
    })
    expect(helloWithoutBuildId?.extensionBuildId).toBeUndefined()

    vi.stubGlobal("__NESTOR_COMPANION_BUILD_ID__", "0123456789abcdef")
    expect(currentExtensionBuildId()).toBe("0123456789abcdef")

    const helloWithGlobalBuildId = decodeFrame(
      await createHandshake({
        port: 19978,
        credential: { kind: "pair", code: "0112ABCD" },
        extensionVersion: "0.3.0",
        identity: { browserName: "Google Chrome", browserFamily: "chrome" },
      }).start(),
    )
    expect(helloWithGlobalBuildId).toMatchObject({
      type: "hello",
      extensionVersion: "0.3.0",
      extensionBuildId: "0123456789abcdef",
      capabilities: ["personSend.watch"],
    })

    const explicit = helloMessage(
      "0.3.0",
      { browserName: "Chrome" },
      { mode: "token", browserId: "b", extensionNonce: "n" },
      { extensionBuildId: "fedcba9876543210", capabilities: ["personSend.watch"] },
    )
    expect(explicit).toMatchObject({
      extensionBuildId: "fedcba9876543210",
      capabilities: ["personSend.watch"],
    })
  })
})
