// The wrapper sends the command only after the slot names this process.
// Disconnect before that message leaves no work or handles keeping us alive.
import { spawn } from "node:child_process";
import os from "node:os";

process.once("message", ({ command }) => {
  if (!command) process.exit(1);

  // Keep the published PID across exec. env performs PATH lookup without a
  // shell, but would parse a command containing '=' as an assignment.
  if (
    process.platform !== "win32" &&
    process.execve &&
    !command[0].includes("=")
  ) {
    process.execve("/usr/bin/env", ["env", "--", ...command]);
  }

  // Windows has no execve. Stay alive as the published supervisor until
  // the command exits, even if the wrapper disconnects after sending argv.
  const child = spawn(command[0], command.slice(1), { stdio: "inherit" });
  process.on("message", ({ signal }) => child.kill(signal));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("error", (error) => {
    console.error(`[heavy] cannot run "${command[0]}": ${error.message}`);
    process.exit(127);
  });
  child.on("close", (code, signal) => {
    process.exit(
      signal ? 128 + (os.constants.signals[signal] ?? 0) : (code ?? 1),
    );
  });
});
