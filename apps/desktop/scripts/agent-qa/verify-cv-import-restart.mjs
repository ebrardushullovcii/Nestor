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
 * Verifies the real desktop PDF CV import path end-to-end in Electron:
 *   1. Imports a synthetic international PDF with two phones, two emails,
 *      a 2-part country location outside the legacy hardcoded list
 *      ("Copenhagen, Denmark"), street/postal address, and non-USD pay
 *      ("EUR 85,000 per year").
 *   2. Verifies Guided Setup > Basics (including Backup phone and More
 *      personal details > Time zone & Secondary email) and Job targets
 *      (pay minimum & EUR currency, with no USD conversion).
 *   3. Saves through the real UI Save buttons, restarts Electron, and
 *      verifies persisted profile + goals in SQLite and in the reopened UI.
 *   4. Verifies explicit prior choices are preserved across a re-import.
 *
 * Run with:
 *   pnpm --filter @nestor/desktop qa --script apps/desktop/scripts/agent-qa/verify-cv-import-restart.mjs
 *   pnpm --filter @nestor/desktop qa --provider configured --script apps/desktop/scripts/agent-qa/verify-cv-import-restart.mjs
 */
export default async function verifyCvImportRestart(qa) {
  const pdfPath = path.join(fixturesDir, "nadia-lindholm-synthetic.pdf");
  const isModelProvider = qa.provider !== "deterministic";

  await qa.page
    .getByRole("heading", { name: "Guided setup", exact: true })
    .waitFor();

  const importResult = await qa.page.evaluate(async (sourcePath) => {
    const testApi = window.nestor.jobFinder.test;
    if (!testApi?.importResumeFromPath) {
      throw new Error(
        "window.nestor.jobFinder.test.importResumeFromPath is unavailable (NESTOR_ENABLE_TEST_API must be 1).",
      );
    }
    return testApi.importResumeFromPath(sourcePath);
  }, pdfPath);

  assert.ok(importResult?.profile, "Expected importResumeFromPath to return a profile");

  // Navigate to Basics if setup stayed on the Import step.
  const basicsHeading = qa.page.getByRole("heading", {
    name: "Basics",
    exact: true,
  });
  if (!(await basicsHeading.isVisible().catch(() => false))) {
    const goToBasics = qa.page.getByRole("button", {
      name: /Save and go to Basics|^Basics$/i,
    });
    if (await goToBasics.first().isVisible().catch(() => false)) {
      await goToBasics.first().click();
    }
  }
  await qa.page.getByLabel("First name", { exact: true }).waitFor();

  await qa.capture("01-imported-basics");

  assert.equal(
    await qa.page.getByLabel("First name", { exact: true }).inputValue(),
    "Nadia",
  );
  assert.equal(
    await qa.page.getByLabel("Last name", { exact: true }).inputValue(),
    "Lindholm",
  );
  assert.equal(
    await qa.page.getByLabel("Email", { exact: true }).inputValue(),
    "nadia.lindholm@example.test",
  );
  assert.equal(
    await qa.page.getByLabel("Phone", { exact: true }).inputValue(),
    "+45 31 55 01 42",
  );
  assert.equal(
    await qa.page.getByLabel("Backup phone", { exact: true }).inputValue(),
    "+49 170 555 0198",
  );
  assert.equal(
    await qa.page.getByLabel("City", { exact: true }).inputValue(),
    "Copenhagen",
  );
  assert.equal(
    await qa.page.getByLabel("State or region", { exact: true }).inputValue(),
    "",
  );
  assert.equal(
    await qa.page.getByLabel("Country", { exact: true }).inputValue(),
    "Denmark",
  );

  // Open More personal details inside Guided Setup > Basics.
  await qa.page.getByText("More personal details", { exact: true }).click();
  const secondaryEmailInput = qa.page.getByLabel("Secondary email", {
    exact: true,
  });
  const timeZoneInput = qa.page.getByLabel("Time zone", { exact: true });
  await secondaryEmailInput.waitFor();
  assert.equal(
    await secondaryEmailInput.inputValue(),
    "nadia.alt@example.test",
  );

  let expectedTimeZone = (await timeZoneInput.inputValue()).trim();
  if (isModelProvider) {
    assert.ok(
      expectedTimeZone.length > 0,
      "Expected configured model to infer location.timeZone for Copenhagen, Denmark",
    );
  } else if (!expectedTimeZone) {
    // Deterministic offline fallback does not infer a time zone from city;
    // verify the Basics review/save path persists an entered time zone too.
    expectedTimeZone = "Europe/Copenhagen";
    await timeZoneInput.fill(expectedTimeZone);
  }

  await qa.capture("02-basics-more-personal-details");

  // Save Basics via the real Save button.
  await qa.page
    .getByRole("button", { name: "Save and continue to Work history" })
    .click();

  // Open Job targets step and verify imported pay + currency.
  const jobTargetsStep = qa.page.getByRole("button", {
    name: /Job targets/i,
  });
  await jobTargetsStep.first().click();
  const minimum = qa.page.getByLabel("Minimum worth considering", {
    exact: true,
  });
  await minimum.waitFor({ state: "attached" });
  if (!(await minimum.isVisible())) {
    await qa.page.getByText("Pay (optional)", { exact: true }).click();
  }
  await minimum.waitFor();
  await qa.capture("03-imported-job-targets");

  assert.equal(
    await minimum.inputValue(),
    "85000",
  );
  assert.equal(
    await qa.page
      .getByLabel("Compensation currency", { exact: true })
      .inputValue(),
    "EUR",
  );

  // Save Job targets via the real Save button.
  await qa.page
    .getByRole("button", { name: "Save and continue to Extras" })
    .click();
  await qa.page.getByRole("heading", { name: "Extras setup step" }).waitFor();

  // Restart Electron completely and assert SQLite + UI persistence.
  await qa.restart();

  const [persistedProfile, persistedGoals] = await qa.page.evaluate(() =>
    Promise.all([
      window.nestor.jobs.run("get_profile", {}),
      window.nestor.jobs.run("get_profile_goals", {}),
    ]),
  );

  assert.equal(persistedProfile.fields.fullName, "Nadia Lindholm");
  assert.equal(persistedProfile.fields.email, "nadia.lindholm@example.test");
  assert.equal(
    persistedProfile.fields.secondaryEmail,
    "nadia.alt@example.test",
  );
  assert.equal(persistedProfile.fields.phone, "+45 31 55 01 42");
  assert.equal(persistedProfile.fields.backupPhone, "+49 170 555 0198");
  assert.equal(persistedProfile.fields.timeZone, expectedTimeZone);
  assert.equal(persistedProfile.fields.currentLocation, "Copenhagen, Denmark");
  assert.equal(persistedProfile.fields.currentCity, "Copenhagen");
  assert.equal(persistedProfile.fields.currentRegion, null);
  assert.equal(persistedProfile.fields.currentCountry, "Denmark");
  if (isModelProvider) {
    assert.ok(
      persistedProfile.fields.streetAddress?.includes("Bredgade 45"),
      `Expected streetAddress to include Bredgade 45, got ${persistedProfile.fields.streetAddress}`,
    );
    assert.equal(persistedProfile.fields.postalCode, "1260");
  }

  assert.equal(persistedGoals.compensation.minimum, 85000);
  assert.equal(persistedGoals.compensation.currency, "EUR");
  assert.equal(persistedGoals.compensation.currencyStatus, "explicit");
  assert.equal(persistedGoals.salaryCurrency, "EUR");
  assert.equal(
    persistedGoals.minimumSalaryUsd,
    null,
    "Non-USD pay must never be converted into USD",
  );

  await qa.capture("04-after-restart");

  // Verify explicit prior choices survive a subsequent re-import.
  await qa.page.evaluate(() =>
    window.nestor.jobs.run("patch_profile", {
      fields: {
        backupPhone: "+44 7700 900999",
        timeZone: "UTC",
      },
    }),
  );
  await qa.page.evaluate(
    (sourcePath) =>
      window.nestor.jobFinder.test.importResumeFromPath(sourcePath),
    pdfPath,
  );
  const afterReimport = await qa.page.evaluate(() =>
    window.nestor.jobs.run("get_profile", {}),
  );
  assert.equal(afterReimport.fields.backupPhone, "+44 7700 900999");
  assert.equal(afterReimport.fields.timeZone, "UTC");

  console.log(
    `CV import + review/save + restart verification passed (provider=${qa.provider}, timeZone=${expectedTimeZone}). Artifacts: ${qa.runDir}`,
  );
}
