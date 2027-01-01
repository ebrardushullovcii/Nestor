import { execFile, type ExecFileOptions } from "node:child_process";
import { readFile, access } from "node:fs/promises";
import net from "node:net";
import { join } from "node:path";
import { constants } from "node:fs";

function execFileAsync(
  file: string,
  args: readonly string[],
  options?: ExecFileOptions,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], options ?? {}, (error, stdout, stderr) => {
      if (error) {
        reject(error instanceof Error ? error : new Error("execFile failed"));
        return;
      }

      resolve({
        stdout: typeof stdout === "string" ? stdout : stdout.toString("utf8"),
        stderr: typeof stderr === "string" ? stderr : stderr.toString("utf8"),
      });
    });
  });
}

const REMOTE_DEBUGGING_PORT_PATTERN =
  /(?:^|\s)--remote-debugging-port(?:=|\s+)(\d+)(?=\s|$)/iu;

const USER_DATA_DIR_PATTERN =
  /(?:^|\s)--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))(?=\s|$)/iu;

interface RunningChromeDebugSession {
  debugPort: number;
  userDataDir: string;
}

function normalizeUserDataDir(value: string): string {
  return value
    .replace(/\\/g, "/")
    .replace(/\/+$|\s+$/g, "")
    .toLowerCase();
}

function parseProcessListOutput(value: string): string[] {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    return [];
  }

  if (trimmedValue.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmedValue) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((entry): entry is string => typeof entry === "string")
        : [];
    } catch {
      return [];
    }
  }

  return trimmedValue
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function listChromeProcessCommandLines(): Promise<string[]> {
  try {
    if (process.platform === "win32") {
      const { stdout } = await execFileAsync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe'\" | Select-Object -ExpandProperty CommandLine)",
        ],
        {
          windowsHide: true,
          maxBuffer: 5 * 1024 * 1024,
          timeout: 0,
        },
      );

      return parseProcessListOutput(stdout);
    }

    const { stdout } = await execFileAsync("ps", ["-axww", "-o", "command="], {
      maxBuffer: 5 * 1024 * 1024,
    });

    const chromeProcessOutput = stdout
      .split("\n")
      .filter((line) =>
        /(^|\s)(chrome|chromium|google-chrome)(\s|$)/i.test(line),
      )
      .join("\n");

    return parseProcessListOutput(chromeProcessOutput);
  } catch {
    return [];
  }
}

function parseRunningChromeDebugSession(
  commandLine: string,
): RunningChromeDebugSession | null {
  const debugPortMatch = commandLine.match(REMOTE_DEBUGGING_PORT_PATTERN);
  const userDataDirMatch = commandLine.match(USER_DATA_DIR_PATTERN);
  const debugPort = debugPortMatch?.[1] ? Number(debugPortMatch[1]) : null;
  const userDataDir =
    userDataDirMatch?.[1] ??
    userDataDirMatch?.[2] ??
    userDataDirMatch?.[3] ??
    null;

  if (
    !debugPort ||
    !Number.isInteger(debugPort) ||
    debugPort <= 0 ||
    debugPort > 65535 ||
    !userDataDir ||
    userDataDir.trim().length === 0
  ) {
    return null;
  }

  return {
    debugPort,
    userDataDir: userDataDir.trim(),
  };
}

function findRunningChromeDebugPortInCommandLines(
  commandLines: readonly string[],
  userDataDir: string,
): number | null {
  const normalizedUserDataDir = normalizeUserDataDir(userDataDir);
  const sessions = uniqueByKey(
    commandLines.flatMap((commandLine) => {
      const session = parseRunningChromeDebugSession(commandLine);
      return session ? [session] : [];
    }),
    (session) =>
      `${normalizeUserDataDir(session.userDataDir)}:${session.debugPort}`,
  );

  const match = sessions.find(
    (session) =>
      normalizeUserDataDir(session.userDataDir) === normalizedUserDataDir,
  );

  return match?.debugPort ?? null;
}

export async function findRunningChromeDebugPortForUserDataDir(
  userDataDir: string,
): Promise<number | null> {
  const commandLines = await listChromeProcessCommandLines();
  return findRunningChromeDebugPortInCommandLines(commandLines, userDataDir);
}

export async function readDevToolsActivePort(
  userDataDir: string,
): Promise<number | null> {
  try {
    const fileContents = await readFile(
      join(userDataDir, "DevToolsActivePort"),
      "utf8",
    );
    const firstLine = fileContents.split(/\r?\n/u, 1)[0]?.trim() ?? "";

    if (!/^\d+$/u.test(firstLine)) {
      return null;
    }

    const port = Number(firstLine);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

export async function isTcpPortReachable(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({
      host: "127.0.0.1",
      port,
    });
    const timeoutId = setTimeout(() => settle(false), 1_000);

    const settle = (reachable: boolean) => {
      clearTimeout(timeoutId);
      socket.removeAllListeners();
      socket.destroy();
      resolve(reachable);
    };

    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

function uniqueByKey<TValue>(
  values: readonly TValue[],
  getKey: (value: TValue) => string,
): TValue[] {
  const seen = new Set<string>();

  return values.flatMap((value) => {
    const key = getKey(value);

    if (!key || seen.has(key)) {
      return [];
    }

    seen.add(key);
    return [value];
  });
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export function buildChromeExecutableCandidates(
  explicitPath?: string,
): string[] {
  const candidates = explicitPath ? [explicitPath] : [];

  if (process.platform === "win32") {
    const programFiles = process.env.PROGRAMFILES ?? "C:\\Program Files";
    const programFilesX86 =
      process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";

    candidates.push(
      `${programFiles}\\Google\\Chrome\\Application\\chrome.exe`,
      `${programFilesX86}\\Google\\Chrome\\Application\\chrome.exe`,
    );

    if (process.env.LOCALAPPDATA) {
      candidates.push(
        `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
      );
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome-stable",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium-browser",
      "/usr/bin/chromium",
    );
  }

  return uniqueByKey(
    candidates.map((candidate) => candidate.trim()).filter(Boolean),
    (candidate) => candidate.toLowerCase(),
  );
}
