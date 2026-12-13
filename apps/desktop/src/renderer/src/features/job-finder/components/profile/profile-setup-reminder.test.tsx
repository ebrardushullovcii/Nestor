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
  reviewStep?: "background";
  hasCoreIdentity?: boolean;
  hasMeaningfulBackground?: boolean;
}) {
  const item = useProfileSetupStatusItem({
    currentStep: props.currentStep ?? "essentials",
    enabled: props.enabled ?? true,
    isResumePending: false,
    onResume: props.onResume ?? vi.fn(),
    readiness: {
      hasCoreIdentity: props.hasCoreIdentity ?? true,
      hasContactPath: true,
      hasMeaningfulBackground: props.hasMeaningfulBackground ?? true,
      hasEligibilityPreferences: true,
      hasWorkModePreference: true,
      hasDiscoverySource: props.ready ?? false,
      hasWorkEligibilityAnswers: props.ready ?? false,
    },
    reviewItems: [
      {
        status: "pending",
        severity: props.reviewStep ? "critical" : "recommended",
        ...(props.reviewStep ? { step: props.reviewStep } : {}),
        target: {
          domain: "work_eligibility",
          key: "requiresVisaSponsorship",
          recordId: null,
        },
        proposedValue: null,
        sourceCandidateId: props.reviewStep ? "imported" : null,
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
  it("resumes from the first actual incomplete step instead of a stale stored essentials step", () => {
    const onResume = vi.fn();
    render(<Harness onResume={onResume} />);

    const text = screen.getByText(
      "Guided setup has 2 required items left. Continue from your job targets.",
    );
    expect(
      text.closest("[data-page-status-item]")?.getAttribute("data-tone"),
    ).toBe("info");
    fireEvent.click(
      screen.getByRole("button", { name: "Resume guided setup" }),
    );
    expect(onResume).toHaveBeenCalledWith("targeting");
  });

  it("resumes from basics when core identity is still incomplete", () => {
    const onResumeBasics = vi.fn();
    render(<Harness hasCoreIdentity={false} onResume={onResumeBasics} />);
    expect(
      screen.getByText(
        "Guided setup has 3 required items left. Continue from your basics.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Resume guided setup" }),
    );
    expect(onResumeBasics).toHaveBeenCalledWith("essentials");
  });

  it("says only where to continue when nothing is waiting for review", () => {
    render(<Harness currentStep="targeting" ready />);

    expect(
      screen.getByText(
        "Everything required is in. Resume at your job targets to finish setup.",
      ),
    ).toBeTruthy();
  });

  it("opens the step with a critical review before a later missing job site", () => {
    const onResume = vi.fn();
    render(<Harness reviewStep="background" onResume={onResume} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Resume guided setup" }),
    );
    expect(onResume).toHaveBeenCalledWith("background");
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
