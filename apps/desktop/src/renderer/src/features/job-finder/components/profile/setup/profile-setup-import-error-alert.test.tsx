// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CandidateProfileSchema } from "@nestor/contracts";
import { describeRejectedImport } from "./profile-setup-import-error-alert";
import { ProfileSetupImportStep } from "./profile-setup-step-sections";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DAMAGED =
  "Could not import your resume. This file could not be opened because it looks damaged, incomplete, or empty. Your current resume is unchanged. Save or export it again, or choose another file.";

const profile = CandidateProfileSchema.parse({
  id: "candidate_1",
  firstName: "Synthetic",
  lastName: "Person",
  yearsExperience: 5,
  baseResume: {
    id: "resume_1",
    fileName: "p19-messy-roles.pdf",
    uploadedAt: "2026-12-13T10:00:00.000Z",
    extractionStatus: "ready",
  },
});

describe("describeRejectedImport", () => {
  it("names the kept working file once instead of the generic sentence", () => {
    const described = describeRejectedImport(DAMAGED, "p19-messy-roles.pdf");
    expect(described.message).not.toContain("unchanged");
    expect(described.message).toContain("damaged, incomplete, or empty");
    expect(described.kept).toBe(
      "Your current resume, p19-messy-roles.pdf, is still in use.",
    );
  });

  it("leaves the message alone when no working file was kept", () => {
    expect(describeRejectedImport(DAMAGED, null)).toEqual({
      message: DAMAGED,
      kept: null,
    });
  });
});

describe("a rejected replacement on the Import step", () => {
  // Layout model: the page scroller (overflow auto) holds the Import card;
  // the alert sits 200px down its content. jsdom has no layout, so the
  // alert's viewport top follows the scroller's real scrollTop.
  const ALERT_OFFSET = 200;
  let scroller: HTMLDivElement;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "scrollHeight", { value: 4000 });
    Object.defineProperty(scroller, "clientHeight", { value: 700 });
    container = document.createElement("div");
    scroller.appendChild(container);
    document.body.appendChild(scroller);
    root = createRoot(container);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        if (this.hasAttribute("data-profile-setup-import-error")) {
          const top = ALERT_OFFSET - scroller.scrollTop;
          return { top, bottom: top + 80 } as DOMRect;
        }
        return { top: 0, bottom: 0 } as DOMRect;
      },
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    scroller.remove();
    vi.restoreAllMocks();
  });

  function renderStep(input: {
    importError: string | null;
    pending?: boolean;
    reviewItemCount?: number;
  }) {
    act(() => {
      root.render(
        <ProfileSetupImportStep
          importDisabledReason={null}
          importError={input.importError}
          isImportResumePending={input.pending ?? false}
          isProfileSetupPending={false}
          latestResumeImportReviewCandidates={[]}
          latestResumeImportRun={null}
          resumeImportProgress={null}
          onContinueToProfile={vi.fn()}
          onDismissImportError={vi.fn()}
          onImportResume={vi.fn()}
          onSaveAndGoToStep={vi.fn()}
          profile={profile}
          renderFooter={() => null}
          reviewItemCount={input.reviewItemCount ?? 0}
        />,
      );
    });
  }

  it("brings the alert below the shell header once per rejection, again on a repeat, never on ordinary renders", () => {
    // The person scrolled down to "Replace resume" at the bottom of the card.
    renderStep({ importError: null });
    scroller.scrollTop = 900;

    // First damaged file (50-bad-4): the alert mounts above the viewport and
    // is revealed. jsdom is 1024px wide, so the fixed 48px shell header plus
    // the 16px gap is the clearance.
    renderStep({ importError: DAMAGED });
    expect(scroller.scrollTop).toBe(ALERT_OFFSET - 64);
    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain(
      "Your current resume, p19-messy-roles.pdf, is still in use.",
    );
    expect(alerts[0]?.textContent).not.toContain("unchanged");

    // Ordinary re-renders while the alert stays (edits, counts changing)
    // never move the page.
    scroller.scrollTop = 900;
    renderStep({ importError: DAMAGED, reviewItemCount: 3 });
    renderStep({ importError: DAMAGED, reviewItemCount: 4 });
    expect(scroller.scrollTop).toBe(900);

    // Second damaged file with the very same words (50-bad-5): the alert is
    // hidden while the attempt runs and revealed again when it is refused.
    renderStep({ importError: null, pending: true });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    renderStep({ importError: DAMAGED });
    expect(scroller.scrollTop).toBe(ALERT_OFFSET - 64);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it("does not move an alert that is already fully visible", () => {
    renderStep({ importError: null });
    scroller.scrollTop = 0;
    renderStep({ importError: DAMAGED });
    expect(scroller.scrollTop).toBe(0);
  });
});
