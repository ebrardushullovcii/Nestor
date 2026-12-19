import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  buildInstallPlan,
  findDogfoodVerdict,
  findRunningMacAppPids,
  findRunningWindowsPids,
  formatDryRunPlan,
  parseHdiutilMountPoint,
  parseInstallArgs,
  parseWindowsUninstallInstallLocation,
  prepareExecutablePnpmShim,
  resolveSigningEnv,
  selectInstallerArtifact,
  verifyDogfoodGate,
} from "./install-desktop.mjs";

test("parseInstallArgs parses supported flags and rejects invalid combinations", () => {
  assert.deepEqual(parseInstallArgs([]), {
    dryRun: false,
    skipBuild: false,
    silent: false,
    noSign: false,
    sign: false,
    installDir: null,
    withoutDogfood: false,
    help: false,
  });

  assert.deepEqual(
    parseInstallArgs([
      "--",
      "--dry-run",
      "--skip-build",
      "--silent",
      "--no-sign",
      "--without-dogfood",
      "--install-dir",
      "/tmp/custom",
    ]),
    {
      dryRun: true,
      skipBuild: true,
      silent: true,
      noSign: true,
      sign: false,
      installDir: "/tmp/custom",
      withoutDogfood: true,
      help: false,
    },
  );

  assert.equal(
    parseInstallArgs(["--install-dir=C:\\Apps\\Nestor"]).installDir,
    "C:\\Apps\\Nestor",
  );
  assert.equal(parseInstallArgs(["-h"]).help, true);

  assert.throws(
    () => parseInstallArgs(["--sign", "--no-sign"]),
    /Cannot combine/,
  );
  assert.throws(() => parseInstallArgs(["--install-dir"]), /requires/);
  assert.throws(() => parseInstallArgs(["--bogus"]), /Unknown option/);
});

test("resolveSigningEnv defaults to unsigned local builds unless CSC_LINK is set", () => {
  const defaultUnsigned = resolveSigningEnv({}, {});
  assert.equal(defaultUnsigned.signingDisabled, true);
  assert.equal(defaultUnsigned.env.CSC_IDENTITY_AUTO_DISCOVERY, "false");

  const withCert = resolveSigningEnv({}, { CSC_LINK: "file:///cert.p12" });
  assert.equal(withCert.signingDisabled, false);
  assert.equal(withCert.env.CSC_IDENTITY_AUTO_DISCOVERY, undefined);

  const forcedNoSign = resolveSigningEnv(
    { noSign: true },
    { CSC_LINK: "file:///cert.p12" },
  );
  assert.equal(forcedNoSign.signingDisabled, true);
  assert.equal(forcedNoSign.env.CSC_IDENTITY_AUTO_DISCOVERY, "false");

  const forcedSign = resolveSigningEnv({ sign: true }, {});
  assert.equal(forcedSign.signingDisabled, false);
});

test("selectInstallerArtifact picks NSIS .exe over portable on Windows and .dmg on macOS", () => {
  const mixedRelease = [
    { name: "Nestor-0.1.0-x64-portable.exe", mtimeMs: 300, isFile: true },
    { name: "Nestor-0.1.0-x64.exe", mtimeMs: 200, isFile: true },
    { name: "Nestor-0.1.0-x64.exe.blockmap", mtimeMs: 400, isFile: true },
    { name: "Nestor-0.1.0-arm64.dmg", mtimeMs: 100, isFile: true },
    { name: "Nestor-0.1.0-arm64.dmg.blockmap", mtimeMs: 500, isFile: true },
    { name: "win-unpacked", mtimeMs: 600, isFile: false },
  ];

  assert.equal(
    selectInstallerArtifact(mixedRelease, {
      platform: "win32",
      arch: "x64",
      version: "0.1.0",
    }),
    "Nestor-0.1.0-x64.exe",
  );

  assert.equal(
    selectInstallerArtifact(mixedRelease, {
      platform: "darwin",
      arch: "arm64",
      version: "0.1.0",
    }),
    "Nestor-0.1.0-arm64.dmg",
  );

  assert.equal(
    selectInstallerArtifact(
      ["Nestor-0.1.0-x64-portable.exe", "Uninstall Nestor.exe"],
      { platform: "win32", arch: "x64", version: "0.1.0" },
    ),
    null,
  );

  assert.equal(
    selectInstallerArtifact(
      [
        { name: "Nestor-0.1.0-x64.exe", mtimeMs: 100, isFile: true },
        { name: "Nestor-0.2.0-x64.exe", mtimeMs: 200, isFile: true },
      ],
      { platform: "win32", arch: "x64", version: "0.2.0" },
    ),
    "Nestor-0.2.0-x64.exe",
  );
});

test("buildInstallPlan and formatDryRunPlan produce complete plans for macOS and Windows", () => {
  const macPlan = buildInstallPlan({
    platform: "darwin",
    arch: "arm64",
    version: "0.1.0",
    repoRoot: "/repo",
    desktopDir: "/repo/apps/desktop",
    env: {},
    options: { dryRun: true },
  });

  assert.equal(macPlan.packageScript, "package:mac");
  assert.equal(macPlan.signingDisabled, true);
  assert.equal(
    macPlan.artifactPath,
    "/repo/apps/desktop/release/Nestor-0.1.0-arm64.dmg",
  );
  assert.equal(macPlan.installTarget, "/Applications/Nestor.app");
  assert.deepEqual(macPlan.verifyPaths, [
    "/Applications/Nestor.app/Contents/Resources/browser-extension/build-info.json",
  ]);
  const macDryRun = formatDryRunPlan(macPlan);
  assert.match(macDryRun, /darwin\/arm64/);
  assert.match(macDryRun, /package:mac/);
  assert.match(macDryRun, /hdiutil attach -nobrowse -readonly/);
  assert.match(
    macDryRun,
    /\/Applications\/Nestor\.app\/Contents\/Resources\/browser-extension\/build-info\.json/,
  );

  const winPlan = buildInstallPlan({
    platform: "win32",
    arch: "x64",
    version: "0.1.0",
    repoRoot: "C:\\repo",
    desktopDir: "C:\\repo\\apps\\desktop",
    env: { LOCALAPPDATA: "C:\\Users\\example\\AppData\\Local" },
    options: { dryRun: true, silent: true },
  });

  assert.equal(winPlan.packageScript, "package:win");
  assert.equal(winPlan.signingDisabled, true);
  assert.equal(
    winPlan.artifactPath,
    "C:\\repo\\apps\\desktop\\release\\Nestor-0.1.0-x64.exe",
  );
  assert.equal(
    winPlan.installTarget,
    "C:\\Users\\example\\AppData\\Local\\Programs\\Nestor",
  );
  assert.deepEqual(winPlan.installerArgs, ["/S"]);
  assert.deepEqual(winPlan.verifyPaths, [
    "C:\\Users\\example\\AppData\\Local\\Programs\\Nestor\\Nestor.exe",
    "C:\\Users\\example\\AppData\\Local\\Programs\\Nestor\\resources\\browser-extension\\build-info.json",
  ]);
  const winDryRun = formatDryRunPlan(winPlan);
  assert.match(winDryRun, /win32\/x64/);
  assert.match(winDryRun, /package:win/);
  assert.match(winDryRun, /\/S/);
  assert.match(winDryRun, /resources\\browser-extension\\build-info\.json/);
});

test("process and platform output parsers handle macOS and Windows formats", () => {
  const psOutput = [
    "  101 /Applications/Nestor.app/Contents/MacOS/Nestor",
    "  102 /Applications/Nestor.app/Contents/Frameworks/Nestor Helper.app/Contents/MacOS/Nestor Helper",
    "  205 /repo/node_modules/.pnpm/electron/dist/Electron.app/Contents/MacOS/Electron",
  ].join("\n");
  assert.deepEqual(findRunningMacAppPids(psOutput, "/Applications/Nestor.app"), [
    101, 102,
  ]);

  const tasklistRunning = [
    '"Nestor.exe","4120","Console","1","140,200 K"',
    '"Nestor.exe","4188","Console","1","42,100 K"',
  ].join("\r\n");
  assert.deepEqual(findRunningWindowsPids(tasklistRunning), [4120, 4188]);
  assert.deepEqual(
    findRunningWindowsPids(
      "INFO: No tasks are running which match the specified criteria.",
    ),
    [],
  );

  const plist = `
    <plist version="1.0"><dict><key>system-entities</key><array>
      <dict><key>dev-entry</key><string>/dev/disk4s1</string></dict>
      <dict><key>dev-entry</key><string>/dev/disk4s2</string><key>mount-point</key><string>/Volumes/Nestor 1</string></dict>
    </array></dict></plist>
  `;
  assert.equal(parseHdiutilMountPoint(plist), "/Volumes/Nestor 1");

  const regOutput = [
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\nestor",
    "    DisplayName    REG_SZ    Nestor 0.1.0",
    "    InstallLocation    REG_SZ    D:\\Apps\\Nestor\\",
  ].join("\r\n");
  assert.equal(
    parseWindowsUninstallInstallLocation(regOutput),
    "D:\\Apps\\Nestor",
  );
});

test("prepareExecutablePnpmShim wraps shebang-less pnpm shims on POSIX and leaves shebang/native binaries untouched", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "install-desktop-test-"));
  try {
    const shebanglessDir = path.join(tempRoot, "shebangless");
    const shebangDir = path.join(tempRoot, "shebang");
    const binaryDir = path.join(tempRoot, "binary");
    mkdirSync(shebanglessDir);
    mkdirSync(shebangDir);
    mkdirSync(binaryDir);

    const shebanglessPnpm = path.join(shebanglessDir, "pnpm");
    writeFileSync(shebanglessPnpm, "# comment\necho ok\n", "utf8");
    chmodSync(shebanglessPnpm, 0o755);

    const shebangPnpm = path.join(shebangDir, "pnpm");
    writeFileSync(shebangPnpm, "#!/bin/sh\necho ok\n", "utf8");
    chmodSync(shebangPnpm, 0o755);

    const binaryPnpm = path.join(binaryDir, "pnpm");
    writeFileSync(binaryPnpm, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00]));
    chmodSync(binaryPnpm, 0o755);

    const wrapped = prepareExecutablePnpmShim(
      { PATH: shebanglessDir },
      { platform: "darwin" },
    );
    try {
      assert.equal(wrapped.shimmed, true);
      assert.ok(wrapped.shimPath && existsSync(wrapped.shimPath));
      assert.match(readFileSync(wrapped.shimPath, "utf8"), /^#!\/bin\/sh\n/);
      assert.ok(wrapped.env.PATH.startsWith(path.dirname(wrapped.shimPath)));
    } finally {
      wrapped.cleanup();
    }
    assert.equal(existsSync(wrapped.shimPath), false);

    const alreadyShebang = prepareExecutablePnpmShim(
      { PATH: shebangDir },
      { platform: "darwin" },
    );
    assert.equal(alreadyShebang.shimmed, false);

    const nativeBinary = prepareExecutablePnpmShim(
      { PATH: binaryDir },
      { platform: "darwin" },
    );
    assert.equal(nativeBinary.shimmed, false);

    const winNoop = prepareExecutablePnpmShim(
      { PATH: shebanglessDir },
      { platform: "win32" },
    );
    assert.equal(winNoop.shimmed, false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("verifyDogfoodGate enforces latest clean full passing verdict.json receipts and supports --without-dogfood override", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "install-dogfood-test-"));
  try {
    const dogfoodDir = path.join(tempRoot, "dogfood");
    const runPassDir = path.join(dogfoodDir, "dogfood-pass");
    const runFailDir = path.join(dogfoodDir, "dogfood-fail");
    const runQuickDir = path.join(dogfoodDir, "dogfood-quick");
    const runDirtyDir = path.join(dogfoodDir, "dogfood-dirty");
    mkdirSync(runPassDir, { recursive: true });
    mkdirSync(runFailDir, { recursive: true });
    mkdirSync(runQuickDir, { recursive: true });
    mkdirSync(runDirtyDir, { recursive: true });

    const headSha = "abcdef1234567890abcdef1234567890abcdef12";

    // 1) Missing receipt fails loudly with exact dogfood command
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [dogfoodDir],
        }),
      /pnpm dogfood --full/,
    );

    // 2) Mode "quick" PASS receipt is rejected for installs requiring "full"
    const quickPath = path.join(runQuickDir, "verdict.json");
    writeFileSync(
      quickPath,
      JSON.stringify({
        sha: headSha,
        platform: "darwin",
        mode: "quick",
        dirty: false,
        passed: true,
        finishedAt: "2026-12-18T11:30:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [dogfoodDir],
        }),
      /No "full" verdict\.json found/,
    );

    // 3) Matching clean "full" PASS receipt succeeds
    const passPath = path.join(runPassDir, "verdict.json");
    writeFileSync(
      passPath,
      JSON.stringify({
        sha: headSha,
        platform: "darwin",
        mode: "full",
        dirty: false,
        passed: true,
        finishedAt: "2026-12-18T12:00:00.000Z",
      }),
      "utf8",
    );
    const verified = verifyDogfoodGate({
      options: { withoutDogfood: false },
      headSha,
      isDirty: false,
      platform: "darwin",
      env: {},
      searchDirs: [dogfoodDir],
    });
    assert.equal(verified.bypassed, false);
    assert.equal(verified.verdictPath, passPath);

    // 4) Dirty working tree blocks install even with matching HEAD full PASS receipt
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: true,
          platform: "darwin",
          env: {},
          searchDirs: [dogfoodDir],
        }),
      /uncommitted changes/,
    );

    // 5) Newer FAIL overrides older PASS (NEVER accept an older PASS!)
    const failPath = path.join(runFailDir, "verdict.json");
    writeFileSync(
      failPath,
      JSON.stringify({
        sha: headSha,
        platform: "darwin",
        mode: "full",
        dirty: false,
        passed: false,
        finishedAt: "2026-12-18T13:00:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [dogfoodDir],
        }),
      /Latest matching verdict FAILED/,
    );

    // 6) Even newer dirty PASS verdict is rejected
    const dirtyPath = path.join(runDirtyDir, "verdict.json");
    writeFileSync(
      dirtyPath,
      JSON.stringify({
        sha: headSha,
        platform: "darwin",
        mode: "full",
        dirty: true,
        passed: true,
        finishedAt: "2026-12-18T14:00:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [dogfoodDir],
        }),
      /dirty worktree/,
    );

    // Wrong platform still fails
    const wrongPlatform = findDogfoodVerdict({
      headSha,
      platform: "win32",
      env: {},
      searchDirs: [dogfoodDir],
    });
    assert.equal(wrongPlatform.ok, false);

    // Explicit NESTOR_DOGFOOD_VERDICT env var pointing to clean full PASS succeeds
    const viaEnv = verifyDogfoodGate({
      options: { withoutDogfood: false },
      headSha,
      isDirty: false,
      platform: "darwin",
      env: { NESTOR_DOGFOOD_VERDICT: passPath },
    });
    assert.equal(viaEnv.bypassed, false);
    assert.equal(viaEnv.verdictPath, passPath);

    // 7) --without-dogfood override prints a loud warning banner and proceeds
    let warned = "";
    const bypassed = verifyDogfoodGate({
      options: { withoutDogfood: true },
      headSha,
      isDirty: true,
      platform: "win32",
      env: {},
      searchDirs: [dogfoodDir],
      stderr: {
        write(chunk) {
          warned += String(chunk);
        },
      },
    });
    assert.equal(bypassed.bypassed, true);
    assert.match(warned, /WARNING: Installing Nestor WITHOUT a passing pnpm dogfood verdict/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("verifyDogfoodGate v3 rejects targeted PASS, --full --no-video PASS, incomplete areas, and lets newer targeted FAIL override older full PASS", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "install-dogfood-v3-test-"));
  try {
    const headSha = "1234567890abcdef1234567890abcdef12345678";

    // (a) Targeted `--area` PASS is rejected even when passed=true and dirty=false
    const targetedOnlyDir = path.join(tempRoot, "case-targeted-only");
    mkdirSync(path.join(targetedOnlyDir, "run-1"), { recursive: true });
    writeFileSync(
      path.join(targetedOnlyDir, "run-1", "verdict.json"),
      JSON.stringify({
        schemaVersion: 3,
        sha: headSha,
        platform: "darwin",
        mode: "targeted",
        scope: "targeted",
        areas: ["shortlisted"],
        allAreasCovered: false,
        videoIncluded: true,
        installEligible: false,
        dirty: false,
        passed: true,
        finishedAt: "2026-12-19T10:00:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [targetedOnlyDir],
        }),
      /Targeted --area runs.*never install-eligible/,
    );

    // (b) `--full --no-video` PASS (`videoIncluded: false`) is rejected
    const noVideoDir = path.join(tempRoot, "case-no-video");
    mkdirSync(path.join(noVideoDir, "run-1"), { recursive: true });
    writeFileSync(
      path.join(noVideoDir, "run-1", "verdict.json"),
      JSON.stringify({
        schemaVersion: 3,
        sha: headSha,
        platform: "darwin",
        mode: "full",
        scope: "full",
        areas: ["shell", "home", "find-jobs"],
        allAreasCovered: true,
        videoIncluded: false,
        installEligible: false,
        dirty: false,
        passed: true,
        finishedAt: "2026-12-19T10:10:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [noVideoDir],
        }),
      /videoIncluded=false|--no-video/,
    );

    // (c) `--full` PASS with `allAreasCovered: false` is rejected
    const partialAreasDir = path.join(tempRoot, "case-partial-areas");
    mkdirSync(path.join(partialAreasDir, "run-1"), { recursive: true });
    writeFileSync(
      path.join(partialAreasDir, "run-1", "verdict.json"),
      JSON.stringify({
        schemaVersion: 3,
        sha: headSha,
        platform: "darwin",
        mode: "full",
        scope: "full",
        areas: ["shortlisted"],
        allAreasCovered: false,
        videoIncluded: true,
        installEligible: false,
        dirty: false,
        passed: true,
        finishedAt: "2026-12-19T10:20:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [partialAreasDir],
        }),
      /allAreasCovered=false/,
    );

    // (d) Clean v3 full PASS succeeds, AND a newer targeted `--area` FAIL on the exact same HEAD blocks install!
    const overrideDir = path.join(tempRoot, "case-override");
    mkdirSync(path.join(overrideDir, "run-full-pass"), { recursive: true });
    const fullPassPath = path.join(overrideDir, "run-full-pass", "verdict.json");
    writeFileSync(
      fullPassPath,
      JSON.stringify({
        schemaVersion: 3,
        sha: headSha,
        platform: "darwin",
        mode: "full",
        scope: "full",
        areas: ["shell", "home", "find-jobs", "shortlisted"],
        allAreasCovered: true,
        videoIncluded: true,
        installEligible: true,
        dirty: false,
        passed: true,
        finishedAt: "2026-12-19T11:00:00.000Z",
      }),
      "utf8",
    );

    const verifiedFull = verifyDogfoodGate({
      options: { withoutDogfood: false },
      headSha,
      isDirty: false,
      platform: "darwin",
      env: {},
      searchDirs: [overrideDir],
    });
    assert.equal(verifiedFull.bypassed, false);
    assert.equal(verifiedFull.verdictPath, fullPassPath);

    // Now write a newer targeted `--area shortlisted` FAIL for the exact same HEAD SHA
    mkdirSync(path.join(overrideDir, "run-targeted-fail"), { recursive: true });
    writeFileSync(
      path.join(overrideDir, "run-targeted-fail", "verdict.json"),
      JSON.stringify({
        schemaVersion: 3,
        sha: headSha,
        platform: "darwin",
        mode: "targeted",
        scope: "targeted",
        areas: ["shortlisted"],
        allAreasCovered: false,
        videoIncluded: true,
        installEligible: false,
        dirty: false,
        passed: false,
        summary: { PASS: 15, FAIL: 1, UNEXERCISED: 1, INCONCLUSIVE: 0, HARNESS_ERROR: 0 },
        finishedAt: "2026-12-19T11:30:00.000Z",
      }),
      "utf8",
    );
    assert.throws(
      () =>
        verifyDogfoodGate({
          options: { withoutDogfood: false },
          headSha,
          isDirty: false,
          platform: "darwin",
          env: {},
          searchDirs: [overrideDir],
        }),
      /Latest matching verdict FAILED.*scope="targeted".*shortlisted/,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
