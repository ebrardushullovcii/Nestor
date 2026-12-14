// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { createApplicationStore } from "@nestor/db/applications";
import { createProfileStore, openJobStore } from "@nestor/db/job-store";
import { createNeedsYouCommandRunner } from "@nestor/job-finder/applications";
import { ToastProvider } from "@renderer/components/ui/toast";
import { createNeedsYouTriageRunner } from "../../../../main/routes/needs-you-triage";
import { NeedsYouScreen } from "./needs-you-screen";
import { ProfileAnswersTab, SAVED_ANSWERS_ROUTE } from "./profile-answers-tab";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.for(["Profile", "Needs you"])(
  "%s distinguishes identical saved answers by the options each form offered",
  async (view, { onTestFinished }) => {
    const jobs = openJobStore(":memory:");
    onTestFinished(() => jobs.close());
    const applications = createApplicationStore(jobs);
    const run = createNeedsYouCommandRunner(() => applications, {
      retry: () => Promise.resolve(),
      open: () => Promise.resolve(false),
      check: () => Promise.resolve(false),
    });
    vi.stubGlobal("nestor", {
      jobs: {
        onChange: jobs.onChange.bind(jobs),
        run: () => Promise.resolve(createProfileStore(jobs).overview()),
      },
      needsYou: {
        run,
        triage: createNeedsYouTriageRunner({
          store: () => applications,
          startApplying: () => Promise.resolve(),
        }),
      },
    });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const prompt = "How many employers have you worked for since graduation?";
    const options = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10+"];
    const remember = (key: string, choices: string[]) =>
      applications.needsYou.remember({
        key,
        prompt,
        answer: "3",
        input: "choice",
        options: choices,
        scope: {},
      });
    const zero = remember("from-zero", ["0", ...options]);
    const one = remember("from-one", options);

    render(
      <MemoryRouter initialEntries={[SAVED_ANSWERS_ROUTE]}>
        <ToastProvider>
          {view === "Profile" ? <ProfileAnswersTab /> : <NeedsYouScreen />}
        </ToastProvider>
      </MemoryRouter>,
    );
    const fromZero = await screen.findByRole("button", {
      name: /11 options \(0, 1,/,
    });
    const fromOne = screen.getByRole("button", { name: /10 options \(1, 2,/ });
    for (const row of [fromZero, fromOne]) {
      expect(row.textContent).toContain(prompt);
      expect(within(row).getByText("3")).toBeTruthy();
    }
    fireEvent.click(fromZero);
    fireEvent.click(await screen.findByRole("radio", { name: "0" }));
    fireEvent.click(screen.getByRole("button", { name: "Save answer" }));
    await screen.findByText("Saved answer updated.");
    expect(
      applications.needsYou.getAnswerByKey({ key: zero.key }),
    ).toMatchObject({
      id: zero.id,
      answer: "0",
      options: zero.options,
    });
    expect(applications.needsYou.getAnswerByKey({ key: one.key })).toEqual(one);
  },
);
