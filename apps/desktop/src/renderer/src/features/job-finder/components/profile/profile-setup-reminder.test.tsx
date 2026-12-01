// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProfileSetupState } from "@nestor/contracts";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PageStatusLine } from "../page-status-line";
import { useProfileSetupStatusItem } from "./profile-setup-reminder";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

function Harness(props: {
  currentStep?: ProfileSetupState["currentStep"];
  enabled?: boolean;
  onResume?: (step: ProfileSetupState["currentStep"]) => void;
  ready?: boolean;
  fieldsToFill?: number;
}) {
  const item = useProfileSetupStatusItem({
    currentStep: props.currentStep ?? "essentials",
    enabled: props.enabled ?? true,
    isResumePending: false,
    fieldsToFill: props.fieldsToFill ?? (props.ready ? 0 : 2),
    onResume: props.onResume ?? vi.fn(),
    readiness: {
      hasCoreIdentity: true,
      hasContactPath: true,
      hasMeaningfulBackground: true,
      hasEligibilityPreferences: true,
      hasWorkModePreference: true,
      hasDiscoverySource: props.ready ?? false,
      hasWorkEligibilityAnswers: props.ready ?? false,
    },
    reviewItems: [
      {
        status: "pending",
        severity: "recommended",
        target: {
          domain: "work_eligibility",
          key: "requiresVisaSponsorship",
          recordId: null,
        },
        proposedValue: null,
        sourceCandidateId: null,
        sourceRunId: null,
        sourceSnippet: null,
      },
    ],
  });
  return (
    <MemoryRouter>
      <PageStatusLine items={item ? [item] : []} />
    </MemoryRouter>
  );
}

describe("useProfileSetupStatusItem", () => {
  it("is an info item on the status line that resumes guided setup from the current step", () => {
    const onResume = vi.fn();
    render(<Harness onResume={onResume} />);

    const text = screen.getByText(
      "Guided setup has 2 required items left. Continue from your basics.",
    );
    expect(
      text.closest("[data-page-status-item]")?.getAttribute("data-tone"),
    ).toBe("info");
    fireEvent.click(
      screen.getByRole("button", { name: "Resume guided setup" }),
    );
    expect(onResume).toHaveBeenCalledWith("essentials");
  });

  it("says only where to continue when nothing is waiting for review", () => {
    render(<Harness currentStep="targeting" ready />);

    expect(
      screen.getByText("Setup in progress. Continue from your job targets."),
    ).toBeTruthy();
  });

  it("names both totals when profile fields extend beyond guided setup", () => {
    render(<Harness fieldsToFill={3} />);
    expect(
      screen.getByText(
        "Guided setup has 2 required items left. Profile tabs have 3 fields to fill. Continue from your basics.",
      ),
    ).toBeTruthy();
  });

  it("renders nothing once setup is finished", () => {
    const view = render(<Harness enabled={false} />);

    expect(
      view.container.querySelector("[data-page-header-status]"),
    ).toBeNull();
  });

  it("stays hidden for the rest of the session once the person hides it", () => {
    const view = render(<Harness />);

    fireEvent.click(
      screen.getByRole("button", {
        name: /^Hide for now: Guided setup has/,
      }),
    );
    expect(screen.queryByText(/Guided setup has/)).toBeNull();

    view.unmount();
    render(<Harness />);
    expect(screen.queryByText(/Guided setup has/)).toBeNull();
  });
});
