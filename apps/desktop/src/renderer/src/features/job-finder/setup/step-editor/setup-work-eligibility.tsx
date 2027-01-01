import { fullCountryName } from "../../profile/basics/country-name";

import { useId } from "react";
import { cn } from "@renderer/lib/cn";

import type { UseFormReturn } from "react-hook-form";

import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";

import { FieldLabel } from "@renderer/components/ui/field";

import { joinListInput, parseListInput } from "../../shared/job-finder-utils";
import type { BooleanSelectValue } from "../../shared/job-finder-types";
import type { ProfileEditorValues } from "../../profile/editing/profile-editor";
import { ProfileTextarea } from "../../shared/fields/profile-form-primitives";

import { ProfileListEditor } from "../../profile/background/records/profile-list-editor";
import {
  PROFILE_WORK_CONSTRAINT_COPY,
  workAuthorizationInOwnWordsExample,
} from "../../profile/preferences/profile-work-constraints-copy";

import { SETUP_BLOCK_CLASS } from "./setup-target-block";
/** "United States, Germany" and "United States; Germany" are two countries. */
function parseWorkCountriesDraft(value: string): string[] {
  return value
    .split(/[,;\r\n]+/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const SPONSORSHIP_OPTIONS = [
  { value: "no", label: "No" },
  { value: "yes", label: "Yes" },
] as const;

// Optional, so "Not sure" stays a choice the person can go back to.
const REMOTE_ELIGIBLE_OPTIONS = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "", label: "Not sure" },
] as const;
/**
 * The two answers almost every application form asks. They used to sit among
 * six optional "facts" below the fold, so setup finished without them and the
 * first application stopped on "Are you authorized to work here?", sending
 * the person to Profile › Preferences to answer what setup never asked.
 * Setup now asks them plainly and cannot finish without them; each takes one
 * press when the resume did not already say.
 *
 * Remote work from home and a rule in the person's own words sit beside them
 * (R10): a list and one Yes/No could not hold "remote from Kosovo I need no
 * sponsorship; to work in the UK I would", and a sent application claimed
 * UK work authorization.
 */
export function SetupWorkEligibilityQuestions(props: {
  profileForm: UseFormReturn<ProfileEditorValues>;
  /** The country the person lives in, offered as a one-press answer. */
  suggestedCountry: string | null;
}) {
  const headingId = useId();
  const sponsorshipLabelId = useId();
  const remoteEligibleLabelId = useId();
  const ownWordsId =
    "profile-setup-field-eligibility-work-authorization-in-own-words";
  const countries = parseListInput(
    props.profileForm.watch("eligibility.authorizedWorkCountries"),
  );
  const sponsorship =
    props.profileForm.watch("eligibility.requiresVisaSponsorship") ?? "";
  const remoteEligible =
    props.profileForm.watch("eligibility.remoteEligible") ?? "";
  const ownWords =
    props.profileForm.watch("eligibility.workAuthorizationInOwnWords") ?? "";
  const limitedPermissions =
    props.profileForm.watch("eligibility.limitedWorkPermissions") ?? [];
  const setCountries = (values: readonly string[]) =>
    props.profileForm.setValue(
      "eligibility.authorizedWorkCountries",
      joinListInput(values),
      { shouldDirty: true, shouldTouch: true, shouldValidate: true },
    );
  // Said and saved by its full name: "London, UK" left "UK" in the
  // profile, and the answer read "I'm allowed to work in UK".
  const suggestedCountry = props.suggestedCountry?.trim()
    ? fullCountryName(props.suggestedCountry)
    : null;
  const answered =
    (countries.length > 0 ||
      ownWords.trim() !== "" ||
      limitedPermissions.some(
        (permission) =>
          permission.country.trim() && permission.conditions.trim(),
      )) &&
    sponsorship !== "";

  return (
    <section
      aria-labelledby={headingId}
      className={SETUP_BLOCK_CLASS}
      data-profile-setup-work-eligibility
      id="profile-setup-work-eligibility"
    >
      <div className="grid gap-1">
        <h3
          className="flex items-center gap-2 text-sm font-semibold text-foreground"
          id={headingId}
        >
          Where you can work
          <span
            className={cn(
              "inline-flex items-center gap-2 text-(length:--text-small) font-medium",
              answered ? "text-foreground-soft" : "text-(--warning-text)",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                answered ? "bg-(--success-text)" : "bg-(--warning-text)",
              )}
            />
            Required
          </span>
        </h3>
        <p className="max-w-2xl text-sm leading-6 text-foreground-soft">
          Almost every application asks. Job Finder answers from these and
          checks each job against them; your own words win for the countries
          they name.
        </p>
      </div>
      <div className="grid gap-2">
        <ProfileListEditor
          draftParser={parseWorkCountriesDraft}
          emptyMessage="No countries yet."
          inputId="profile-setup-field-eligibility-authorized-work-countries"
          label={PROFILE_WORK_CONSTRAINT_COPY.authorizedWorkCountries.label}
          onChange={setCountries}
          placeholder="Add a country or region, e.g. Germany"
          values={countries}
        />
        {countries.length === 0 &&
        limitedPermissions.length === 0 &&
        suggestedCountry ? (
          <div className="flex flex-wrap items-center gap-2 px-1">
            <span className="text-sm text-foreground-soft">
              Where you live:
            </span>
            <Button
              data-profile-setup-work-country-suggestion
              onClick={() => setCountries([suggestedCountry])}
              size="sm"
              type="button"
              variant="soft"
            >
              I&apos;m allowed to work in {suggestedCountry}
            </Button>
          </div>
        ) : null}
        {limitedPermissions.length ? (
          <div className="grid gap-2 text-sm text-foreground-soft">
            <p className="font-medium">Limited work permission</p>
            {limitedPermissions.map((permission, index) => (
              <p key={index}>
                {permission.country}: {permission.conditions}
              </p>
            ))}
            <p>
              These conditions count as your answer. Each job is checked against
              them; this does not grant unrestricted permission.
            </p>
          </div>
        ) : null}
      </div>

      <WorkEligibilityChoices
        profileForm={props.profileForm}
        choices={{
          sponsorshipLabelId,
          remoteEligibleLabelId,
          sponsorship,
          remoteEligible,
        }}
      />
      <div className="grid gap-2">
        <FieldLabel htmlFor={ownWordsId}>
          {PROFILE_WORK_CONSTRAINT_COPY.workAuthorizationInOwnWords.label}
          <span className="font-normal text-foreground-soft">(optional)</span>
        </FieldLabel>
        <ProfileTextarea
          aria-describedby={`${ownWordsId}-help`}
          data-profile-setup-work-rule
          id={ownWordsId}
          placeholder={workAuthorizationInOwnWordsExample(suggestedCountry)}
          rows={3}
          {...props.profileForm.register(
            "eligibility.workAuthorizationInOwnWords",
          )}
        />
        <p
          className="max-w-2xl text-sm leading-6 text-foreground-soft"
          id={`${ownWordsId}-help`}
        >
          {PROFILE_WORK_CONSTRAINT_COPY.workAuthorizationInOwnWords.description}
        </p>
      </div>
    </section>
  );
}

function WorkEligibilityChoices({
  profileForm,
  choices,
}: {
  profileForm: UseFormReturn<ProfileEditorValues>;
  choices: {
    sponsorshipLabelId: string;
    remoteEligibleLabelId: string;
    sponsorship: BooleanSelectValue;
    remoteEligible: BooleanSelectValue;
  };
}) {
  const {
    sponsorshipLabelId,
    remoteEligibleLabelId,
    sponsorship,
    remoteEligible,
  } = choices;
  return (
    <>
      <div className="grid gap-2">
        <p
          className="text-(length:--text-field-label) font-medium tracking-(--tracking-label) text-muted-foreground"
          id={sponsorshipLabelId}
        >
          {PROFILE_WORK_CONSTRAINT_COPY.requiresVisaSponsorship.label}
        </p>
        <SegmentedControl
          aria-labelledby={sponsorshipLabelId}
          data-profile-setup-sponsorship
          // A review item about sponsorship scrolls here.
          id="profile-setup-field-eligibility-requires-visa-sponsorship"
          label={PROFILE_WORK_CONSTRAINT_COPY.requiresVisaSponsorship.label}
          onValueChange={(value) =>
            profileForm.setValue(
              "eligibility.requiresVisaSponsorship",
              value as BooleanSelectValue,
              { shouldDirty: true, shouldTouch: true, shouldValidate: true },
            )
          }
          options={SPONSORSHIP_OPTIONS}
          size="field"
          value={sponsorship as "" | "yes" | "no"}
        />
      </div>
      <div className="grid gap-2">
        <p
          className="text-(length:--text-field-label) font-medium tracking-(--tracking-label) text-muted-foreground"
          id={remoteEligibleLabelId}
        >
          {PROFILE_WORK_CONSTRAINT_COPY.remoteEligible.label}{" "}
          <span className="font-normal text-foreground-soft">(optional)</span>
        </p>
        <SegmentedControl
          aria-labelledby={remoteEligibleLabelId}
          data-profile-setup-remote-eligible
          // A review item about remote work scrolls here.
          id="profile-setup-field-eligibility-remote-eligible"
          label={PROFILE_WORK_CONSTRAINT_COPY.remoteEligible.label}
          onValueChange={(value) =>
            profileForm.setValue(
              "eligibility.remoteEligible",
              value as BooleanSelectValue,
              { shouldDirty: true, shouldTouch: true, shouldValidate: true },
            )
          }
          options={REMOTE_ELIGIBLE_OPTIONS}
          size="field"
          value={remoteEligible as "" | "yes" | "no"}
        />
        <p className="max-w-2xl text-sm leading-6 text-foreground-soft">
          {PROFILE_WORK_CONSTRAINT_COPY.remoteEligible.description}
        </p>
      </div>
    </>
  );
}
