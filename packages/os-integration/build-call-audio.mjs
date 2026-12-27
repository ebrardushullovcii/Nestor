import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, renameSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";

function compile(name, sources, build) {
  const output = path.resolve("dist", name);
  const files = sources.map((source) =>
    fileURLToPath(new URL("./native/" + source, import.meta.url)),
  );
  const built = statSync(output, { throwIfNoEntry: false });
  const inputs = [...files, fileURLToPath(import.meta.url)];
  if (built && inputs.every((file) => statSync(file).mtimeMs <= built.mtimeMs))
    return;
  mkdirSync(path.dirname(output), { recursive: true });
  const temp = output + "." + process.pid + path.extname(output);
  build(files, temp);
  renameSync(temp, output);
}

if (process.platform === "darwin") {
  const SOURCES = {
    "call-audio": ["call-audio.swift"],
    "meeting-window": [
      "meeting-window.swift",
      "meeting-speaker.swift",
      "meeting-target.swift",
      "meeting-cover.swift",
    ],
    "key-catcher": ["key-catcher.swift", "key-catcher-modifiers.swift"],
  };
  for (const [name, sources] of Object.entries(SOURCES))
    compile(name, sources, (files, temp) => {
      const target = process.arch === "arm64" ? "arm64" : "x86_64";
      execFileSync(
        "swiftc",
        [
          "-parse-as-library",
          "-O",
          "-target",
          target + "-apple-macos13",
          ...files,
          "-o",
          temp,
        ],
        { stdio: "inherit" },
      );
    });
}
if (process.platform === "win32") {
  // Windows ships the .NET Framework compiler. No SDK or runtime download.
  const csc = path.join(
    process.env.SystemRoot,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe",
  );
  compile(
    "call-audio.exe",
    [
      "windows/AppSources.cs",
      "windows/AudioInterop.cs",
      "windows/CallAudio.cs",
    ],
    (files, temp) => {
      execFileSync(
        csc,
        [
          "/nologo",
          "/optimize+",
          "/platform:x64",
          "/target:exe",
          "/reference:System.Web.Extensions.dll",
          "/out:" + temp,
          ...files,
        ],
        { stdio: "inherit", windowsHide: true },
      );
    },
  );
}

if (process.platform === "win32") {
  const dir = path.join(
    process.env.SystemRoot,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
  );
  compile(
    "meeting-window.exe",
    [
      "windows/MeetingWindow.cs",
      "windows/MeetingSpeaker.cs",
      "windows/AppSources.cs",
    ],
    (files, temp) => {
      execFileSync(
        path.join(dir, "csc.exe"),
        [
          "/nologo",
          "/optimize+",
          "/platform:x64",
          "/target:exe",
          "/codepage:65001",
          "/reference:System.Drawing.dll",
          "/reference:System.Web.Extensions.dll",
          ...["UIAutomationClient", "UIAutomationTypes", "WindowsBase"].map(
            (name) => "/reference:" + path.join(dir, "WPF", name + ".dll"),
          ),
          "/out:" + temp,
          ...files,
        ],
        { stdio: "inherit", windowsHide: true },
      );
    },
  );
}

if (process.platform === "win32") {
  compile(
    "key-catcher.exe",
    ["windows/KeyCatcher.cs", "windows/KeyCatcherModifiers.cs"],
    (files, temp) => {
      execFileSync(
        path.join(
          process.env.SystemRoot,
          "Microsoft.NET",
          "Framework64",
          "v4.0.30319",
          "csc.exe",
        ),
        [
          "/nologo",
          "/optimize+",
          "/platform:x64",
          "/target:exe",
          "/out:" + temp,
          ...files,
        ],
        { stdio: "inherit", windowsHide: true },
      );
    },
  );
}
