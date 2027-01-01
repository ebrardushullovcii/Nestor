import type { Page } from "playwright";
import { equalOutcome } from "./outcome";
import type { BuiltAppBatch } from "./built-app";

const route = (page: Page) => page.evaluate(() => location.hash.slice(1));
const routePath = async (page: Page) => (await route(page)).split(/[?#]/u)[0];

/** Synthetic Profile must already be set up, with the Assistant visible. */
export function navigationOutcomeCases(): BuiltAppBatch[] {
  const screens = [
    ["home", "Home", "/job-finder/home"],
    ["profile", "Profile", "/job-finder/profile"],
    ["discovery", "Find jobs", "/job-finder/discovery"],
    ["shortlisted", "Shortlisted", "/job-finder/review-queue"],
    ["applications", "Applications", "/job-finder/applications"],
    ["needs_you", "Needs you", "/job-finder/actions"],
    ["settings", "Settings", "/job-finder/settings"],
  ] as const;
  const cases: BuiltAppBatch[] = screens.map(([id, label, destination]) => ({
    id: `open-${id}`,
    request: `Show ${label} in the app.`,
    prepare: async (page) => {
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", {
          name: id === "home" ? "Profile" : "Home",
          exact: false,
        })
        .filter({ has: page.locator("svg") })
        .first()
        .click();
    },
    actions: [
      {
        actionId: `navigation.${id}`,
        observe: async (page) => [
          equalOutcome(
            "visible_state",
            "Displayed route",
            "window.location.hash",
            await routePath(page),
            destination,
          ),
          equalOutcome(
            "visible_state",
            "Screen heading",
            "Visible main heading",
            await page
              // Settings opens as a window over the screen.
              .locator(
                id === "settings"
                  ? "[role=dialog]:visible, dialog:visible"
                  : "main:visible",
              )
              .getByRole("heading", { name: label, exact: true })
              .first()
              // A screen opened for the first time still has to load.
              .waitFor({ state: "visible", timeout: 5_000 })
              .then(
                () => true,
                () => false,
              ),
            true,
          ),
        ],
      },
    ],
  }));
  for (const [section, label] of [
    ["basics", "Basics"],
    ["experience", "Work history"],
    ["background", "Background"],
    ["preferences", "Preferences"],
    ["sources", "Job sites"],
    ["files", "Files"],
  ] as const)
    cases.push({
      id: `profile-tab-${section}`,
      request: `Show the Profile ${label} tab.`,
      prepare: async (page) => {
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", {
            name: "Profile",
            exact: true,
          })
          .click();
        await page
          .locator(`#${section === "basics" ? "experience" : "basics"}-tab`)
          .click();
      },
      actions: [
        {
          actionId: `navigation.profile.${section}`,
          observe: async (page) => [
            equalOutcome(
              "visible_state",
              "Profile destination",
              "window.location.hash",
              await routePath(page),
              "/job-finder/profile",
            ),
            equalOutcome(
              "visible_state",
              "Selected tab",
              `Visible ${label} tab aria-selected`,
              await page
                .locator(`#${section}-tab`)
                .getAttribute("aria-selected"),
              "true",
            ),
          ],
        },
      ],
    });
  for (const [section, label] of [
    ["app-device", "App & device"],
    ["ai-behavior", "AI behavior"],
    ["application-defaults", "Resumes"],
    ["application-authority", "Applying"],
    ["workspace-behavior", "Browser & saved jobs"],
    ["diagnostics", "Diagnostics"],
    ["danger-zone", "Delete everything"],
  ] as const)
    cases.push({
      id: `settings-section-${section}`,
      request: `Show Settings, ${label} section. Do not change any settings.`,
      actions: [
        {
          actionId: `navigation.settings.${section}`,
          observe: async (page) => [
            equalOutcome(
              "visible_state",
              "Settings destination",
              "window.location.hash",
              await routePath(page),
              "/job-finder/settings",
            ),
            equalOutcome(
              "visible_state",
              "Section receives focus",
              "document.activeElement.id",
              await page.evaluate(() => document.activeElement?.id ?? null),
              `settings-${section}`,
            ),
          ],
        },
      ],
    });
  return cases;
}
