import { type ProfileSetupStep } from "@nestor/contracts";

import { PROFILE_SETUP_STEP_HEADING_ID } from "./profile-setup-step-focus";

import { formatProfileSetupStepLabel } from "../../profile/setup/profile-setup-steps";

import type { ReactNode } from "react";

export function ProfileSetupEditorPane({
  step,
  reviewing,
  saving,
  editor,
  reviewQueue,
}: {
  step: ProfileSetupStep;
  reviewing: boolean;
  saving: boolean;
  editor: ReactNode;
  reviewQueue: ReactNode;
}) {
  // Keep the editor and the review queue full-width. Two columns left
  // unused space alongside long steps and squeezed form fields.
  return (
    <div
      className="grid min-w-0 gap-6 xl:grid-cols-1 min-h-0"
      data-profile-setup-content-layout={
        reviewing ? "review-rail" : "wide-editor"
      }
    >
      {step === "targeting" ? reviewQueue : null}
      <div
        className="grid gap-6 min-h-0 scroll-mt-4 sm:scroll-mt-[4rem] xl:scroll-mt-[4rem]"
        id="profile-setup-step-editor"
        tabIndex={-1}
      >
        <h2
          className="sr-only"
          id={PROFILE_SETUP_STEP_HEADING_ID}
          tabIndex={-1}
        >
          {formatProfileSetupStepLabel(step)} setup step
        </h2>
        {/* F31: the import used to freeze this whole editor for ~36s.
                Only a real setup save disables the fields now. During an
                import the user keeps typing into their own draft while the
                footer's Save stays disabled and says why, so no canonical
                write can race the import's revision-guarded finalization and
                no typed work is thrown away. */}
        <fieldset
          className="m-0 min-w-0 border-0 p-0 disabled:opacity-80"
          disabled={saving}
        >
          {editor}
        </fieldset>
      </div>

      <div className="grid min-w-0 gap-6 pb-4 xl:pb-6">
        {step !== "targeting" ? reviewQueue : null}
      </div>
    </div>
  );
}
