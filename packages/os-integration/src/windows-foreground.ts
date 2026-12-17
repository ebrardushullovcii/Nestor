import { spawn } from "node:child_process";
import path from "node:path";

export interface WindowsBrowserForegroundInput {
  browserName?: string | null;
  windowTitle?: string | null;
}

const WINDOWS_BROWSER_PROCESS_CANDIDATES: ReadonlyArray<
  readonly [RegExp, readonly string[]]
> = [
  [/edge/iu, ["msedge", "chrome"]],
  [/brave/iu, ["brave", "chrome"]],
  [/vivaldi/iu, ["vivaldi", "chrome"]],
  [/opera/iu, ["opera", "chrome"]],
  [/arc/iu, ["arc", "chrome"]],
];

const DEFAULT_BROWSER_PROCESS_CANDIDATES = [
  "chrome",
  "chromium",
  "msedge",
  "brave",
] as const;

export function browserProcessCandidates(
  browserName?: string | null,
): readonly string[] {
  const normalized = browserName?.trim() ?? "";
  if (normalized) {
    for (const [pattern, candidates] of WINDOWS_BROWSER_PROCESS_CANDIDATES) {
      if (pattern.test(normalized)) return candidates;
    }
  }
  return DEFAULT_BROWSER_PROCESS_CANDIDATES;
}

// Windows 11's foreground lock blocks a background Chrome process from raising
// itself over Nestor in response to a WebSocket chrome.windows.update() call.
// Spawning this fixed PowerShell 5.1 helper from the foreground Electron main
// process transfers OS foreground activation cleanly to the matched browser window.
const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$raw = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($raw)) { exit 1 }
$payload = $raw | ConvertFrom-Json
$candidates = @($payload.processNames | ForEach-Object { ([string]$_).ToLowerInvariant() } | Where-Object { $_ })
$needle = if ($null -ne $payload.windowTitle) { ([string]$payload.windowTitle).Trim() } else { '' }
if ($candidates.Count -eq 0) { exit 1 }

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NestorWinForeground {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(uint dwProcessId);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  public sealed class WindowInfo {
    public IntPtr Handle;
    public uint Pid;
    public string Title;
  }

  public static List<WindowInfo> ListVisibleWindows() {
    var list = new List<WindowInfo>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != 0) {
        list.Add(new WindowInfo { Handle = hWnd, Pid = pid, Title = sb.ToString() });
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static bool Activate(IntPtr target, uint targetPid) {
    AllowSetForegroundWindow(0xFFFFFFFFu);
    AllowSetForegroundWindow(targetPid);
    if (IsIconic(target)) {
      ShowWindow(target, 9);
    }
    BringWindowToTop(target);
    SetForegroundWindow(target);
    if (GetForegroundWindow() == target) return true;

    IntPtr fg = GetForegroundWindow();
    uint fgPid = 0;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
    uint dummyPid = 0;
    uint targetThread = GetWindowThreadProcessId(target, out dummyPid);
    uint curThread = GetCurrentThreadId();

    bool attachedFg = false;
    bool attachedTarget = false;
    try {
      if (fgThread != 0 && fgThread != curThread) {
        attachedFg = AttachThreadInput(curThread, fgThread, true);
      }
      if (targetThread != 0 && targetThread != curThread) {
        attachedTarget = AttachThreadInput(curThread, targetThread, true);
      }
      ShowWindow(target, 5);
      BringWindowToTop(target);
      SetForegroundWindow(target);
    } finally {
      if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
      if (attachedFg) AttachThreadInput(curThread, fgThread, false);
    }
    if (GetForegroundWindow() == target) return true;

    SwitchToThisWindow(target, true);
    SetForegroundWindow(target);
    return GetForegroundWindow() == target;
  }
}
"@

$pidToName = @{}
foreach ($name in $candidates) {
  foreach ($proc in (Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    $pidToName[[uint32]$proc.Id] = $name
  }
}
if ($pidToName.Count -eq 0) {
  [Console]::Out.Write('0')
  exit 0
}

$visible = [NestorWinForeground]::ListVisibleWindows()
$matched = @()
foreach ($w in $visible) {
  if ($pidToName.ContainsKey($w.Pid)) {
    $procName = $pidToName[$w.Pid]
    $rank = [Array]::IndexOf($candidates, $procName)
    if ($rank -lt 0) { $rank = 99 }
    $titleHit = ($needle.Length -gt 0) -and ($w.Title.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
    $matched += [PSCustomObject]@{
      Handle = $w.Handle
      Pid = $w.Pid
      Rank = $rank
      TitleHit = if ($titleHit) { 0 } else { 1 }
    }
  }
}

$chosen = $matched | Sort-Object -Property TitleHit, Rank | Select-Object -First 1
if ($null -eq $chosen) {
  [Console]::Out.Write('0')
  exit 0
}
$ok = [NestorWinForeground]::Activate($chosen.Handle, $chosen.Pid)
[Console]::Out.Write($(if ($ok) { '1' } else { '0' }))
exit 0
`;

/** Main-process only. Best-effort Windows OS foreground handoff to the Companion browser window. */
export function activateWindowsBrowserWindow(
  input: WindowsBrowserForegroundInput = {},
): Promise<boolean> {
  if (process.platform !== "win32") return Promise.resolve(false);
  const payload = JSON.stringify({
    processNames: browserProcessCandidates(input.browserName),
    windowTitle: input.windowTitle?.trim() ?? "",
  });
  return new Promise((resolve) => {
    const child = spawn(
      path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
    );
    let out = "";
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, 5_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (out.length < 32) out += chunk.toString("utf8");
    });
    child.stdin.on("error", () => {
      child.kill();
      finish(false);
    });
    child.on("error", () => finish(false));
    child.on("close", (code) => {
      finish(code === 0 && out.trim() === "1");
    });
    child.stdin.end(payload, "utf8");
  });
}
