// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { DesktopJobsBridge } from "@nestor/contracts";
import {
  createPreferencesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createJobCommandRunner } from "@nestor/job-finder/job-commands";
import { GOOGLE_SIGN_IN_URL } from "../../../screens/settings/settings-ai-behavior-section";
import { SetupAgentPermissions } from "./setup-agent-permissions";

let store: JobStore;
let browserCommand: ReturnType<typeof vi.fn>;
beforeEach(() => {
  store = openJobStore(":memory:");
  browserCommand = vi.fn(() => Promise.resolve({}));
  const run = createJobCommandRunner({ store });
  const jobs: DesktopJobsBridge = {
    run: (name, input) => run(name, input),
    onChange: (listener) => store.onChange(listener),
    onSearchStatus: () => () => {},
  };
  Object.assign(window, {
    nestor: {
      jobs,
      browser: { command: browserCommand },
    },
  });
});
afterEach(() => {
  cleanup();
  store.close();
  Reflect.deleteProperty(window, "nestor");
});

test("Guided setup shows a new profile's full access, each switch on and each one saves alone", async () => {
  const preferences = createPreferencesStore(store);
  render(<SetupAgentPermissions />);
  const defaultOnNames = [
    "Solve CAPTCHAs",
    "Sign in to websites",
    "Use Google to sign in or sign up",
    "Create website accounts",
    "Answer pay questions",
  ];
  for (const name of defaultOnNames)
    expect(
      (await screen.findByRole("switch", { name })).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
  // Expanded representation is an explicit affirmative opt-in (starts OFF).
  const representSwitch = screen.getByRole("switch", {
    name: "Let Nestor represent me",
  });
  expect(representSwitch.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(representSwitch);
  await waitFor(() =>
    expect(preferences.settings.read().aiBehavior?.applying.representMe).toBe(
      true,
    ),
  );
  await waitFor(() =>
    expect(representSwitch.hasAttribute("disabled")).toBe(false),
  );
  // One plain line each says what it lets the agent do.
  expect(
    screen.getByText(/Makes an account when a site needs one/),
  ).toBeTruthy();

  fireEvent.click(
    screen.getByRole("switch", { name: "Create website accounts" }),
  );
  await waitFor(() =>
    expect(preferences.settings.read().aiBehavior?.browserPermissions).toEqual({
      solveCaptchas: true,
      signIn: true,
      googleSignIn: true,
      createAccounts: false,
    }),
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole("switch", { name: "Answer pay questions" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("switch", { name: "Answer pay questions" }));
  await waitFor(() =>
    expect(preferences.settings.read().salaryDisclosure).toBe("pause_for_user"),
  );
  expect(preferences.settings.read().aiBehavior?.browserPermissions).toEqual({
    solveCaptchas: true,
    signIn: true,
    googleSignIn: true,
    createAccounts: false,
  });
});

test("Guided setup shows the Google sign-in session hint, accurate password/code copy, and opens Google sign-in safely without changing permissions", async () => {
  const preferences = createPreferencesStore(store);
  render(<SetupAgentPermissions />);

  expect(
    await screen.findByText(/Sign in to Google in Nestor's browser first/i),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /sees which Google accounts are signed in here and picks the one that fits the site/i,
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /vault generates, stores, and types a private password for new accounts/i,
    ),
  ).toBeTruthy();
  expect(
    screen.getAllByText(/read emailed verification codes/i).length,
  ).toBeGreaterThanOrEqual(2);
  expect(screen.queryByText(/Choosing a password/i)).toBeNull();

  const before = preferences.settings.read().aiBehavior?.browserPermissions;
  fireEvent.click(screen.getByRole("button", { name: "Open Google sign-in" }));
  await waitFor(() =>
    expect(browserCommand).toHaveBeenCalledWith({
      type: "open",
      url: GOOGLE_SIGN_IN_URL,
    }),
  );
  expect(preferences.settings.read().aiBehavior?.browserPermissions).toEqual(
    before,
  );
});
