import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJobFinderRepository, openJobStore } from "@nestor/db/job-store";
import { loadOriginalResumeBytes } from "@nestor/job-finder/applications";
import { expect, it } from "vitest";
import { seedPerfWorkspace } from "./perf-seed";

it("gives Apply a verifiable copy of the load test résumé", async () => {
  const data = await mkdtemp(join(tmpdir(), "nestor-perf-original-"));
  const file = join(data, "job-finder.sqlite");
  const resumeFile = join(data, "sample.pdf");
  const original = Buffer.from("%PDF-1.4\nSynthetic load test\n%%EOF");
  try {
    await writeFile(resumeFile, original);
    await seedPerfWorkspace({ file, jobs: 10, sites: 1, resumeFile });
    const store = openJobStore(file);
    try {
      const { baseResume } = await createJobFinderRepository(store).getProfile();
      expect(await loadOriginalResumeBytes(baseResume)).toEqual(original);
      await writeFile(resumeFile, "replacement");
      await expect(loadOriginalResumeBytes(baseResume)).rejects.toThrow(
        "Original resume changed",
      );
    } finally {
      store.close();
    }
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});
