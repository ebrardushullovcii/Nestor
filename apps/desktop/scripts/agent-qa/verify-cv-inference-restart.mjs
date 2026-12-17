import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixturesDir = fileURLToPath(
  new URL(
    "../../test-fixtures/job-finder/resume-import-personas/",
    import.meta.url,
  ),
);

/**
 * Verifies time zone and currency inference when neither is written explicitly
 * on a synthetic Berlin, Germany PDF CV, including persistence across restart.
 *
 * Requires a real model provider (--provider configured):
 *   pnpm --filter @nestor/desktop qa --provider configured --script apps/desktop/scripts/agent-qa/verify-cv-inference-restart.mjs
 */
export default async function verifyCvInferenceRestart(qa) {
  const pdfPath = path.join(
    fixturesDir,
    "marta-kovalenko-inference-synthetic.pdf",
  );

  await qa.page
    .getByRole("heading", { name: "Guided setup", exact: true })
    .waitFor();

  await qa.page.evaluate(async (sourcePath) => {
    const testApi = window.nestor.jobFinder.test;
    if (!testApi?.importResumeFromPath) {
      throw new Error("window.nestor.jobFinder.test.importResumeFromPath is unavailable.");
    }
    return testApi.importResumeFromPath(sourcePath);
  }, pdfPath);

  await qa.restart();

  const [persistedProfile, persistedGoals] = await qa.page.evaluate(() =>
    Promise.all([
      window.nestor.jobs.run("get_profile", {}),
      window.nestor.jobs.run("get_profile_goals", {}),
    ]),
  );

  assert.equal(persistedProfile.fields.fullName, "Marta Kovalenko");
  assert.equal(persistedProfile.fields.email, "marta.kovalenko@example.test");
  assert.equal(
    persistedProfile.fields.secondaryEmail,
    "marta.work@example.test",
  );
  assert.equal(persistedProfile.fields.phone, "+49 30 5550 1842");
  assert.equal(persistedProfile.fields.backupPhone, "+48 500 555 014");
  assert.equal(persistedProfile.fields.currentLocation, "Berlin, Germany");
  assert.equal(persistedProfile.fields.currentCity, "Berlin");
  assert.equal(persistedProfile.fields.currentRegion, null);
  assert.equal(persistedProfile.fields.currentCountry, "Germany");

  if (qa.provider !== "deterministic") {
    assert.equal(persistedProfile.fields.timeZone, "Europe/Berlin");
    assert.equal(persistedGoals.compensation.currency, "EUR");
    assert.equal(persistedGoals.salaryCurrency, "EUR");
    assert.equal(persistedGoals.compensation.minimum, null);
    assert.equal(persistedGoals.minimumSalaryUsd, null);
  }

  console.log(
    `CV inference + restart verification passed (provider=${qa.provider}, timeZone=${persistedProfile.fields.timeZone}, salaryCurrency=${persistedGoals.salaryCurrency}). Artifacts: ${qa.runDir}`,
  );
}
