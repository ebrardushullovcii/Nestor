import { SetupSites } from "../job-sites/setup-sites";
import { useId } from "react";

import type { UseFormReturn } from "react-hook-form";

import { Disclosure } from "@renderer/components/ui/disclosure";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@renderer/components/ui/card";

import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../profile/profile-editor";

import { ProfilePayFields } from "../profile/profile-pay-fields";

import { WorkflowPresetPicker } from "../settings/workflow-preset-picker";
import { SetupAgentPermissions } from "./setup-agent-permissions";

import { SETUP_BLOCK_CLASS } from "./setup-target-block";
import { SetupSearchTargetFields } from "./setup-search-target-fields";
import { SetupRelocationFields } from "./setup-relocation-fields";
import { SetupWorkEligibilityQuestions } from "./setup-work-eligibility";

export function ProfileSetupTargetingStep(props: {
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  profileForm: UseFormReturn<ProfileEditorValues>;
  /**
   * Lets the screen add a complete address typed into the source form when
   * the person saves or finishes from the footer, instead of dropping it.
   */
  registerPendingSourceFlush?: (flush: (() => Promise<void>) | null) => void;
  suggestedWorkCountry?: string | null;
}) {
  const locationPreferencesId = useId();
  const registerSiteFlush = (flush: (() => Promise<void>) | null) => {
    props.registerPendingSourceFlush?.(flush);
  };
  return (
    <Card className="rounded-(--radius-panel) border-border/40">
      <CardHeader className="gap-2 border-b border-border/30 pb-5">
        <CardTitle>Job targets</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 pt-6">
        <SetupSearchTargetFields
          preferencesForm={props.preferencesForm}
          profileForm={props.profileForm}
        />
        <Disclosure
          className={SETUP_BLOCK_CLASS}
          contentClassName="pt-0"
          data-profile-setup-block="pay"
          size="block"
          summary={
            <span className="grid gap-1">
              <span className="text-sm font-semibold text-foreground">
                Pay{" "}
                <span className="font-normal text-foreground-soft">
                  (optional)
                </span>
              </span>
              <span className="text-sm font-normal leading-6 text-foreground-soft">
                Your pay range and whether it is before or after tax. Searches
                weigh jobs against it, and pay questions on forms are answered
                from it in their own currency, period and tax basis.
              </span>
            </span>
          }
        >
          <div className="grid gap-(--gap-content) pt-4 md:grid-cols-2 md:items-start">
            <ProfilePayFields
              idPrefix="profile-setup-field-search-preferences"
              preferencesForm={props.preferencesForm}
            />
          </div>
        </Disclosure>

        <SetupSites registerFlush={registerSiteFlush} />

        {/* The resume level is chosen per job on Shortlisted (Original, Light,
            Tailored, Aggressive), so setup no longer asks for a default. */}
        <SetupWorkEligibilityQuestions
          profileForm={props.profileForm}
          suggestedCountry={props.suggestedWorkCountry ?? null}
        />

        <WorkflowPresetPicker surface="onboarding" />

        <SetupAgentPermissions />

        <SetupRelocationFields
          profileForm={props.profileForm}
          locationPreferencesId={locationPreferencesId}
        />
      </CardContent>
    </Card>
  );
}
