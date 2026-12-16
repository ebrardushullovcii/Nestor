import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  CompanionLaunchResult,
  DetectedExternalBrowserProfile,
  ExternalBrowserFamily,
} from "@nestor/contracts";

interface Browser {
  family: ExternalBrowserFamily;
  label: string;
  bundle: string;
  macData: string;
  windows: string;
  winBinaries: string[];
  linux: string;
  linuxBinaries: string[];
  defaultId: RegExp;
}

const browsers: Browser[] = [
  {
    family: "chrome",
    label: "Google Chrome",
    bundle: "com.google.chrome",
    macData: "Google/Chrome",
    windows: "Google/Chrome",
    winBinaries: ["chrome.exe"],
    linux: "google-chrome",
    linuxBinaries: ["google-chrome", "google-chrome-stable"],
    defaultId: /^(ChromeHTML|google-chrome)/i,
  },
  {
    family: "edge",
    label: "Microsoft Edge",
    bundle: "com.microsoft.edgemac",
    macData: "Microsoft Edge",
    windows: "Microsoft/Edge",
    winBinaries: ["msedge.exe"],
    linux: "microsoft-edge",
    linuxBinaries: ["microsoft-edge", "microsoft-edge-stable"],
    defaultId: /^(MSEdgeHTM|microsoft-edge)/i,
  },
  {
    family: "brave",
    label: "Brave Browser",
    bundle: "com.brave.browser",
    macData: "BraveSoftware/Brave-Browser",
    windows: "BraveSoftware/Brave-Browser",
    winBinaries: ["brave.exe"],
    linux: "BraveSoftware/Brave-Browser",
    linuxBinaries: ["brave-browser", "brave-browser-stable"],
    defaultId: /^brave/i,
  },
  {
    family: "helium",
    label: "Helium",
    bundle: "net.imput.helium",
    macData: "net.imput.helium",
    windows: "imput/Helium",
    winBinaries: ["helium.exe", "chrome.exe"],
    linux: "net.imput.helium",
    linuxBinaries: ["helium", "helium-browser"],
    defaultId: /^(imput[.-]?)?helium/i,
  },
  {
    family: "arc",
    label: "Arc",
    bundle: "company.thebrowser.browser",
    macData: "Arc/User Data",
    windows: "Arc",
    winBinaries: ["Arc.exe"],
    linux: "Arc",
    linuxBinaries: ["arc"],
    defaultId: /^Arc(HTML|URL|\.)/i,
  },
  {
    family: "vivaldi",
    label: "Vivaldi",
    bundle: "com.vivaldi.vivaldi",
    macData: "Vivaldi",
    windows: "Vivaldi",
    winBinaries: ["vivaldi.exe"],
    linux: "vivaldi",
    linuxBinaries: ["vivaldi", "vivaldi-stable"],
    defaultId: /^vivaldi/i,
  },
  {
    family: "chromium",
    label: "Chromium",
    bundle: "org.chromium.chromium",
    macData: "Chromium",
    windows: "Chromium",
    winBinaries: ["chrome.exe"],
    linux: "chromium",
    linuxBinaries: ["chromium", "chromium-browser"],
    defaultId: /^chromium/i,
  },
];

export interface ProfileDescriptor {
  profile: DetectedExternalBrowserProfile;
  executable: string | null;
}

interface Environment {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  defaultId?: string;
}

async function systemDefault({ platform, home }: Environment) {
  const run = async (command: string, args: string[]) =>
    (
      await promisify(execFile)(command, args, {
        encoding: "utf8",
        timeout: 2000,
        windowsHide: true,
      })
    ).stdout.trim();
  try {
    if (platform === "darwin") {
      const plist = await run("/usr/bin/plutil", [
        "-convert",
        "json",
        "-o",
        "-",
        join(
          home,
          "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
        ),
      ]);
      const { LSHandlers } = JSON.parse(plist) as {
        LSHandlers: Array<{
          LSHandlerURLScheme?: string;
          LSHandlerRoleAll?: string;
        }>;
      };
      for (const scheme of ["https", "http"]) {
        const id = LSHandlers.find(
          (handler) => handler.LSHandlerURLScheme === scheme,
        )?.LSHandlerRoleAll;
        if (id) return id;
      }
    } else if (platform === "win32") {
      const output = await run("reg.exe", [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",
        "/v",
        "ProgId",
      ]);
      return output.match(/ProgId\s+REG_SZ\s+(\S+)/i)?.[1] ?? "";
    } else if (platform === "linux")
      return await run("xdg-settings", ["get", "default-web-browser"]);
  } catch {
    /* Some systems have no desktop session or registered handler. */
  }
  return "";
}

async function locations(
  browser: Browser,
  { platform, home, env }: Environment,
) {
  if (platform === "darwin") {
    const app = browser.label + ".app";
    return {
      root: join(home, "Library/Application Support", browser.macData),
      binaries: ["/Applications", join(home, "Applications")].map((dir) =>
        join(dir, app, "Contents/MacOS", browser.label),
      ),
    };
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData/Local");
    const binaries = [
      local,
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      env.ProgramW6432,
    ].flatMap((dir) =>
      dir
        ? browser.winBinaries.map((file) =>
            join(dir, browser.windows, "Application", file),
          )
        : [],
    );
    let root = join(local, browser.windows, "User Data");
    if (browser.family === "arc") {
      const packages = join(local, "Packages");
      const arc = (await readdir(packages).catch(() => [])).find((name) =>
        name.startsWith("TheBrowserCompany.Arc_"),
      );
      if (arc) root = join(packages, arc, "LocalCache/Local/Arc/User Data");
      binaries.push(join(local, "Microsoft/WindowsApps/Arc.exe"));
    }
    return { root, binaries };
  }
  return {
    root: join(env.XDG_CONFIG_HOME || join(home, ".config"), browser.linux),
    binaries: [
      "/usr/bin",
      "/usr/local/bin",
      "/snap/bin",
      join(home, ".local/bin"),
    ].flatMap((dir) => browser.linuxBinaries.map((file) => join(dir, file))),
  };
}

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function profileNames(root: string) {
  const names = new Map<string, string>();
  try {
    const state = JSON.parse(
      await readFile(join(root, "Local State"), "utf8"),
    ) as { profile: { info_cache: Record<string, { name?: unknown }> } };
    for (const [dir, value] of Object.entries(state.profile.info_cache)) {
      if (
        !dir ||
        dir.length > 160 ||
        /[\\/:\0]/.test(dir) ||
        dir === "." ||
        dir === ".."
      )
        continue;
      const name =
        typeof value?.name === "string" ? value.name.trim().slice(0, 160) : "";
      names.set(dir, name || dir);
    }
  } catch {
    /* First launch and damaged Local State files may lack a cache. */
  }
  if (!names.size) {
    const entries = await readdir(root, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries)
      if (entry.isDirectory() && /^(Default|Profile \d+)$/.test(entry.name))
        names.set(entry.name, entry.name);
  }
  return names;
}

export async function detectBrowserProfiles(
  environment: Environment = {
    platform: process.platform,
    home: homedir(),
    env: process.env,
  },
): Promise<ProfileDescriptor[]> {
  const defaultId = environment.defaultId ?? (await systemDefault(environment));
  const detected = await Promise.all(
    browsers.map(async (browser) => {
      const { root, binaries } = await locations(browser, environment);
      const [available, names] = await Promise.all([
        Promise.all(binaries.map(exists)),
        profileNames(root),
      ]);
      const executable = binaries.find((_, i) => available[i]) ?? null;
      if (executable && !names.size) names.set("Default", "Default");
      const isDefaultSystemBrowser =
        browser.bundle === defaultId.toLowerCase().replace(/\.desktop$/, "") ||
        browser.defaultId.test(defaultId);
      return Array.from(names, ([profileDirectory, profileLabel]) => ({
        executable,
        profile: {
          key: createHash("sha256")
            .update(browser.family + "\0" + profileDirectory)
            .digest("base64url"),
          family: browser.family,
          browserLabel: browser.label,
          profileDirectory,
          profileLabel,
          isDefaultSystemBrowser,
          launchSupported: !!executable,
        },
      }));
    }),
  );
  return detected
    .flat()
    .sort(
      (a, b) =>
        Number(b.profile.isDefaultSystemBrowser) -
        Number(a.profile.isDefaultSystemBrowser),
    );
}

export interface LaunchBrowserProfileOptions {
  openExtensionsPage?: boolean | undefined;
  background?: boolean | undefined;
  platform?: NodeJS.Platform | undefined;
}

function macAppBundle(executable: string) {
  const match = executable.match(/^(.+\.app)(?:\/Contents\/MacOS\/.+)?$/);
  return match?.[1] ?? null;
}

export async function launchBrowserProfile(
  { profile, executable }: ProfileDescriptor,
  options: LaunchBrowserProfileOptions = {},
): Promise<CompanionLaunchResult> {
  const failed = {
    launched: false,
    detail: "Could not start the selected browser profile.",
  };
  if (!executable) return failed;
  const args = ["--profile-directory=" + profile.profileDirectory];
  if (options.openExtensionsPage)
    args.push(
      profile.family === "edge" ? "edge://extensions/" : "chrome://extensions/",
    );
  const platform = options.platform ?? process.platform;
  const appBundle =
    platform === "darwin" && options.background
      ? macAppBundle(executable)
      : null;
  const command = appBundle ? "/usr/bin/open" : executable;
  const commandArgs = appBundle
    ? ["-g", "-n", "-a", appBundle, "--args", ...args]
    : args;
  try {
    return await new Promise<CompanionLaunchResult>((resolve) => {
      const child = spawn(command, commandArgs, {
        detached: true,
        stdio: "ignore",
        shell: false,
        ...(platform === "win32" && options.background
          ? { windowsHide: true }
          : {}),
      });
      child.once("error", () => resolve(failed));
      child.once("spawn", () => {
        child.unref();
        resolve({
          launched: true,
          detail:
            "Opened " +
            profile.browserLabel +
            " (" +
            profile.profileLabel +
            ").",
        });
      });
    });
  } catch {
    return failed;
  }
}
