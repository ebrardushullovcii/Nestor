import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

if (process.platform === "darwin") {
  const source = fileURLToPath(
    new URL("./native/call-audio.swift", import.meta.url),
  );
  const output = path.resolve("dist", "call-audio");
  const target = process.arch === "arm64" ? "arm64" : "x86_64";
  const built = statSync(output, { throwIfNoEntry: false });
  if (
    !built ||
    built.mtimeMs <
      Math.max(
        statSync(source).mtimeMs,
        statSync(fileURLToPath(import.meta.url)).mtimeMs,
      )
  ) {
    mkdirSync(path.dirname(output), { recursive: true });
    const temp = output + "." + process.pid;
    execFileSync(
      "swiftc",
      [
        "-parse-as-library",
        "-O",
        "-target",
        target + "-apple-macos13",
        source,
        "-o",
        temp,
      ],
      { stdio: "inherit" },
    );
    renameSync(temp, output);
  }
}
