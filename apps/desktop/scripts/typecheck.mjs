// Keep one compiler in memory on developer machines. CI gives desktop a
// dedicated runner, so all four projects can check independently.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const projects = {
  app: ".",
  popup: "src/preload/windows/popup",
  pin: "src/preload/windows/pin",
  "browser-extension": "browser-extension",
};

async function check([name, project]) {
  const child = spawn(
    process.execPath,
    [
      tsc,
      "--noEmit",
      "-p",
      project,
      "--incremental",
      "--tsBuildInfoFile",
      `node_modules/.cache/tsbuildinfo/${name}.tsbuildinfo`,
    ],
    { stdio: "inherit" },
  );
  const [code] = await once(child, "close");
  if (code !== 0) {
    console.error(`Typecheck failed for ${name}`);
    process.exitCode = 1;
  }
}

if (process.env.CI) {
  await Promise.all(Object.entries(projects).map(check));
} else {
  for (const project of Object.entries(projects)) {
    await check(project);
    if (process.exitCode) break;
  }
}
