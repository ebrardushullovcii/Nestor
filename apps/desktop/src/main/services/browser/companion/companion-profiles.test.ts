import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type * as ChildProcess from "node:child_process";
import { spawn } from "node:child_process";
import {
  detectBrowserProfiles,
  launchBrowserProfile,
} from "./companion-profiles";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => child.emit("spawn"));
    return child;
  }),
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "nestor-profiles-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  vi.clearAllMocks();
});
async function cache(root: string) {
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "Local State"),
    JSON.stringify({
      profile: {
        info_cache: {
          Default: { name: "Personal" },
          "Profile 2": { name: "Nordry" },
          "../invalid": { name: "Invalid" },
          "C:\\private": { name: "Invalid" },
        },
      },
    }),
  );
}

describe("Installed browser profiles", () => {
  it("detects all seven macOS families, keeping profile keys distinct and binary paths private", async () => {
    for (const folder of [
      "Google/Chrome",
      "Microsoft Edge",
      "BraveSoftware/Brave-Browser",
      "net.imput.helium",
      "Arc/User Data",
      "Vivaldi",
      "Chromium",
    ])
      await cache(join(home, "Library/Application Support", folder));
    const profiles = (
      await detectBrowserProfiles({
        platform: "darwin",
        home,
        env: {},
        defaultId: "net.imput.helium",
      })
    ).map((item) => item.profile);
    expect(new Set(profiles.map((item) => item.family)).size).toBe(7);
    expect(new Set(profiles.map((item) => item.key)).size).toBe(14);
    expect(
      profiles
        .filter((item) => item.isDefaultSystemBrowser)
        .map((item) => item.family),
    ).toEqual(["helium", "helium"]);
    expect(profiles[0]).toMatchObject({
      family: "helium",
      profileDirectory: "Default",
      profileLabel: "Personal",
    });
    expect(JSON.stringify(profiles)).not.toContain(home);
    expect(JSON.stringify(profiles)).not.toContain("/Applications/");
  });
  it("selects the exact Helium binary and directory from Windows Local State and UserChoice", async () => {
    const dir = join(home, "imput/Helium");
    await cache(join(dir, "User Data"));
    await mkdir(join(dir, "Application"));
    const binary = join(dir, "Application/helium.exe");
    await writeFile(binary, "");
    const profiles = await detectBrowserProfiles({
      platform: "win32",
      home,
      env: { LOCALAPPDATA: home },
      defaultId: "HeliumHTML",
    });
    const nordry = profiles.find(
      (item) => item.profile.profileLabel === "Nordry",
    )!;
    expect(nordry.profile).toMatchObject({
      launchSupported: true,
      isDefaultSystemBrowser: true,
    });
    expect(
      (await launchBrowserProfile(nordry, { openExtensionsPage: true }))
        .launched,
    ).toBe(true);
    expect(spawn).toHaveBeenCalledWith(
      binary,
      ["--profile-directory=Profile 2", "chrome://extensions/"],
      expect.objectContaining({ shell: false }),
    );
    expect(
      (await launchBrowserProfile({ ...nordry, executable: null })).launched,
    ).toBe(false);
    expect(spawn).toHaveBeenCalledOnce();
  });
  it("detects and launches Windows Helium installed as chrome.exe when helium.exe is absent", async () => {
    const dir = join(home, "imput/Helium");
    await cache(join(dir, "User Data"));
    await mkdir(join(dir, "Application"));
    const binary = join(dir, "Application/chrome.exe");
    await writeFile(binary, "");
    const profiles = await detectBrowserProfiles({
      platform: "win32",
      home,
      env: { LOCALAPPDATA: home },
      defaultId: "HeliumHTML",
    });
    const nordry = profiles.find(
      (item) =>
        item.profile.family === "helium" &&
        item.profile.profileLabel === "Nordry",
    )!;
    expect(nordry.executable).toBe(binary);
    expect(nordry.profile).toMatchObject({
      family: "helium",
      isDefaultSystemBrowser: true,
      launchSupported: true,
      profileDirectory: "Profile 2",
    });
    expect((await launchBrowserProfile(nordry)).launched).toBe(true);
    expect(spawn).toHaveBeenCalledWith(
      binary,
      ["--profile-directory=Profile 2"],
      expect.objectContaining({ shell: false }),
    );
  });
  it("supports XDG Linux roots and directory fallback after a damaged cache", async () => {
    const root = join(home, "config/chromium");
    await mkdir(join(root, "Profile 3"), { recursive: true });
    await writeFile(join(root, "Local State"), "{");
    const profiles = await detectBrowserProfiles({
      platform: "linux",
      home,
      env: { XDG_CONFIG_HOME: join(home, "config") },
      defaultId: "chromium.desktop",
    });
    expect(
      profiles.find((item) => item.profile.family === "chromium")?.profile,
    ).toMatchObject({
      profileDirectory: "Profile 3",
      isDefaultSystemBrowser: true,
    });
  });
  it("uses macOS open -g for background automation launches and direct foreground launch for Settings", async () => {
    const chromeDescriptor = {
      executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      profile: {
        key: "chrome-default",
        family: "chrome" as const,
        browserLabel: "Google Chrome",
        profileDirectory: "Default",
        profileLabel: "Personal",
        isDefaultSystemBrowser: false,
        launchSupported: true,
      },
    };
    expect(
      (
        await launchBrowserProfile(chromeDescriptor, {
          background: true,
          platform: "darwin",
        })
      ).launched,
    ).toBe(true);
    expect(spawn).toHaveBeenLastCalledWith(
      "/usr/bin/open",
      [
        "-g",
        "-n",
        "-a",
        "/Applications/Google Chrome.app",
        "--args",
        "--profile-directory=Default",
      ],
      expect.objectContaining({ detached: true, stdio: "ignore", shell: false }),
    );
    expect(
      (
        await launchBrowserProfile(chromeDescriptor, {
          background: false,
          platform: "darwin",
        })
      ).launched,
    ).toBe(true);
    expect(spawn).toHaveBeenLastCalledWith(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      ["--profile-directory=Default"],
      expect.objectContaining({ detached: true, stdio: "ignore", shell: false }),
    );
  });
});
