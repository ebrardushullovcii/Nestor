import { useFormState, useWatch, type UseFormReturn } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import {
  getProfileEmailValidationMessage,
  getProfileLinkValidationMessage,
  type ProfileEditorValues,
} from "../../lib/profile-editor";
import {
  ProfileAutoGrowTextarea,
  ProfileFieldHint,
  ProfileInput,
} from "./profile-form-primitives";
import { ProfileOptionalSection } from "./profile-optional-section";

/**
 * The one canonical Basics field list. Guided setup and Profile › Basics both
 * render it, so the same data has one field set, one order, and one set of
 * labels on both surfaces — "go back and change it" needs no re-learning.
 *
 * Deliberately absent: a separate "Displayed location" input. The location
 * shown on resumes is derived from city, region, and country, and is printed
 * back as read-only text rather than being another editable field holding the
 * same address. Street and postal code complete the postal address that
 * application forms ask for; resumes never show them.
 */
const PROFILE_BASICS_PERSONAL_HINT =
  "Optional. Applications use these when a form asks for them. They never appear on your resumes.";
const PROFILE_BASICS_CITIZENSHIP_HINT =
  "Every country you hold citizenship of, separated by commas. Put your passport country first.";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const PROFILE_BASICS_BACKUP_PHONE_HINT =
  "Backup phone is optional. Applications use it only when a site's phone country list leaves out or mislists your main number's calling code.";

const PROFILE_BASICS_SUMMARY_HINT =
  "This is the summary generated resumes use. Edit it here and every tailored resume starts from it.";

function formatProfileDisplayedLocation(input: {
  city: string;
  country: string;
  region: string;
}): string {
  return [input.city, input.region, input.country]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

function BasicsGroup(props: { children: React.ReactNode; title: string }) {
  return (
    <article className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0">
      <p className="text-base font-semibold text-(--text-headline)">
        {props.title}
      </p>
      {props.children}
    </article>
  );
}

export function ProfileLinkField(props: {
  field: "linkedinUrl" | "portfolioUrl" | "githubUrl" | "personalWebsiteUrl";
  id: string;
  label: string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { control, register } = props.profileForm;
  const value = useWatch({ control, name: `identity.${props.field}` });
  const message = getProfileLinkValidationMessage(value, props.label);
  const errorId = `${props.id}-error`;
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <ProfileInput
        aria-describedby={message ? errorId : undefined}
        aria-invalid={message ? true : undefined}
        id={props.id}
        inputMode="url"
        {...register(`identity.${props.field}`)}
      />
      {message ? (
        <p
          className="text-xs leading-5 text-destructive"
          id={errorId}
          role="alert"
        >
          {message}
        </p>
      ) : null}
    </Field>
  );
}

// Choose slots from the saved profile, never the text being edited. A reset
// after import can change the binding, but clearing a field mid-edit cannot.
export function ProfileWebsiteField(props: {
  extra?: boolean;
  id: string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { defaultValues } = useFormState({
    control: props.profileForm.control,
  });
  const identity = defaultValues?.identity;
  const personalFirst = Boolean(
    identity?.personalWebsiteUrl?.trim() && !identity.portfolioUrl?.trim(),
  );
  const field =
    personalFirst !== Boolean(props.extra)
      ? "personalWebsiteUrl"
      : "portfolioUrl";
  return (
    <ProfileLinkField
      key={field}
      field={field}
      id={props.id}
      label={props.extra ? "Extra website" : "Website"}
      profileForm={props.profileForm}
    />
  );
}

export function ProfileBasicsFields(props: {
  /** Namespaces the field ids so setup and Profile never collide. */
  idPrefix: string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { control, register, setValue } = props.profileForm;
  const fieldId = (field: string) => `${props.idPrefix}-${field}`;
  const [storedName, firstName, middleName, lastName] = useWatch({
    control,
    name: [
      "identity.storedFullName",
      "identity.firstName",
      "identity.middleName",
      "identity.lastName",
    ],
  });
  const emailValue = useWatch({ control, name: "identity.email" });
  const emailValidationMessage = getProfileEmailValidationMessage(emailValue);
  const emailErrorId = `${fieldId("email")}-error`;
  const summaryHintId = `${fieldId("professional-summary")}-hint`;
  const personalHintId = `${fieldId("personal")}-hint`;
  const citizenshipHintId = `${fieldId("citizenship")}-hint`;
  const backupPhoneHintId = `${fieldId("backup-phone")}-hint`;
  // The picker holds YYYY-MM-DD; a date imported as the resume wrote it
  // stays readable and editable as text instead of showing an empty picker.
  const dateOfBirth = (
    useWatch({ control, name: "identity.dateOfBirth" }) ?? ""
  ).trim();
  const dateOfBirthType =
    !dateOfBirth || ISO_DATE.test(dateOfBirth) ? "date" : "text";
  const city = useWatch({ control, name: "identity.currentCity" }) ?? "";
  const region = useWatch({ control, name: "identity.currentRegion" }) ?? "";
  const country = useWatch({ control, name: "identity.currentCountry" }) ?? "";
  const storedLocation = (
    useWatch({ control, name: "identity.currentLocation" }) ?? ""
  ).trim();
  const { dirtyFields } = useFormState({
    control,
    name: [
      "identity.currentCity",
      "identity.currentRegion",
      "identity.currentCountry",
    ],
  });
  const hasEditedLocationParts = Boolean(
    dirtyFields.identity?.currentCity ||
    dirtyFields.identity?.currentRegion ||
    dirtyFields.identity?.currentCountry,
  );
  // Mirrors `buildProfileUpdatePayload`: the stored line stays authoritative
  // until one of the parts it is built from is actually edited. Composing the
  // hint unconditionally made it contradict the record it described — an
  // imported "Cedar Park, TX 78613" was announced as "Cedar Park, TX, United
  // States" even though nothing on the page had changed and nothing would be
  // saved.
  const displayedLocation =
    !hasEditedLocationParts && storedLocation
      ? storedLocation
      : formatProfileDisplayedLocation({
          city,
          country,
          region,
        });

  return (
    <div className="grid gap-(--gap-card)">
      <BasicsGroup title="Name and headline">
        {storedName && !firstName && !middleName && !lastName ? (
          <ProfileFieldHint>
            Your saved name is {storedName}. Leave the name fields blank to keep
            it.
          </ProfileFieldHint>
        ) : null}
        <div className="grid gap-(--gap-content) md:grid-cols-3">
          <Field>
            <FieldLabel htmlFor={fieldId("first-name")}>First name</FieldLabel>
            <ProfileInput
              id={fieldId("first-name")}
              placeholder="Your first name"
              {...register("identity.firstName")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("middle-name")}>Middle name</FieldLabel>
            <ProfileInput
              id={fieldId("middle-name")}
              placeholder="Optional"
              {...register("identity.middleName")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("last-name")}>Last name</FieldLabel>
            <ProfileInput
              id={fieldId("last-name")}
              placeholder="Your last name"
              {...register("identity.lastName")}
            />
          </Field>
        </div>
        <div className="grid gap-(--gap-content) md:grid-cols-3">
          <Field>
            <FieldLabel htmlFor={fieldId("preferred-name")}>
              Preferred full name
            </FieldLabel>
            <ProfileInput
              id={fieldId("preferred-name")}
              placeholder="Full name to use on resumes and applications"
              {...register("identity.preferredDisplayName")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("headline")}>Headline</FieldLabel>
            <ProfileInput
              id={fieldId("headline")}
              {...register("identity.headline")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("years-experience")}>
              Years of experience
            </FieldLabel>
            <ProfileInput
              id={fieldId("years-experience")}
              min="0"
              step="1"
              type="number"
              {...register("identity.yearsExperience")}
            />
          </Field>
        </div>
      </BasicsGroup>

      <BasicsGroup title="Contact">
        <div className="grid gap-(--gap-content) md:grid-cols-3">
          <Field>
            <FieldLabel htmlFor={fieldId("email")}>Email</FieldLabel>
            <ProfileInput
              aria-describedby={
                emailValidationMessage ? emailErrorId : undefined
              }
              aria-invalid={emailValidationMessage ? true : undefined}
              id={fieldId("email")}
              inputMode="email"
              type="email"
              {...register("identity.email")}
            />
            {emailValidationMessage ? (
              <p
                className="text-xs leading-5 text-destructive"
                id={emailErrorId}
                role="alert"
              >
                {emailValidationMessage}
              </p>
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("phone")}>Phone</FieldLabel>
            <ProfileInput
              id={fieldId("phone")}
              {...register("identity.phone")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("backup-phone")}>
              Backup phone
            </FieldLabel>
            <ProfileInput
              aria-describedby={backupPhoneHintId}
              id={fieldId("backup-phone")}
              placeholder="Optional"
              {...register("identity.backupPhone")}
            />
          </Field>
        </div>
        <ProfileFieldHint id={backupPhoneHintId}>
          {PROFILE_BASICS_BACKUP_PHONE_HINT}
        </ProfileFieldHint>
      </BasicsGroup>

      <BasicsGroup title="Date of birth and citizenship">
        <div className="grid gap-(--gap-content) md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={fieldId("date-of-birth")}>
              Date of birth
            </FieldLabel>
            <ProfileInput
              aria-describedby={personalHintId}
              id={fieldId("date-of-birth")}
              placeholder="YYYY-MM-DD"
              type={dateOfBirthType}
              {...register("identity.dateOfBirth")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("citizenship")}>
              Citizenship
            </FieldLabel>
            <ProfileInput
              aria-describedby={`${citizenshipHintId} ${personalHintId}`}
              id={fieldId("citizenship")}
              placeholder="Passport country first, e.g. Portugal, Brazil"
              {...register("identity.citizenshipCountries")}
            />
            <ProfileFieldHint id={citizenshipHintId}>
              {PROFILE_BASICS_CITIZENSHIP_HINT}
            </ProfileFieldHint>
          </Field>
        </div>
        <ProfileFieldHint id={personalHintId}>
          {PROFILE_BASICS_PERSONAL_HINT}
        </ProfileFieldHint>
      </BasicsGroup>

      <BasicsGroup title="Address">
        <div className="grid gap-(--gap-content) md:grid-cols-3">
          <Field className="md:col-span-2">
            <FieldLabel htmlFor={fieldId("street-address")}>
              Street address
            </FieldLabel>
            <ProfileInput
              id={fieldId("street-address")}
              placeholder="Street and number, apartment"
              {...register("identity.streetAddress")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("postal-code")}>
              Postal code
            </FieldLabel>
            <ProfileInput
              id={fieldId("postal-code")}
              {...register("identity.postalCode")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("city")}>City</FieldLabel>
            <ProfileInput
              id={fieldId("city")}
              {...register("identity.currentCity")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("region")}>State or region</FieldLabel>
            <ProfileInput
              id={fieldId("region")}
              {...register("identity.currentRegion")}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={fieldId("country")}>Country</FieldLabel>
            <ProfileInput
              id={fieldId("country")}
              {...register("identity.currentCountry")}
            />
          </Field>
        </div>
        <ProfileFieldHint>
          {displayedLocation
            ? `City, region and country are shown on your profile and resumes as “${displayedLocation}”. Street and postal code are optional and only go into application forms that ask for your address. Job Finder does not use your address as a preferred search location unless you add it in Job targets.`
            : "City, region and country are shown on your profile and resumes. Street and postal code are optional and only go into application forms that ask for your address. Job Finder does not use your address as a preferred search location unless you add it in Job targets."}
        </ProfileFieldHint>
      </BasicsGroup>

      <BasicsGroup title="Links">
        <div className="grid gap-(--gap-content) md:grid-cols-3">
          <ProfileLinkField
            field="linkedinUrl"
            id={fieldId("linkedin-url")}
            label="LinkedIn URL"
            profileForm={props.profileForm}
          />
          <ProfileWebsiteField
            id={fieldId("website")}
            profileForm={props.profileForm}
          />
          <ProfileLinkField
            field="githubUrl"
            id={fieldId("github-url")}
            label="GitHub URL"
            profileForm={props.profileForm}
          />
        </div>
      </BasicsGroup>

      <BasicsGroup title="Summary">
        <Field>
          <FieldLabel htmlFor={fieldId("professional-summary")}>
            Professional summary
          </FieldLabel>
          {/* Sized to its own content: a fixed box clipped an eight-line
              summary mid-word behind an inner scrollbar, inside a page that
              already scrolls. */}
          <ProfileAutoGrowTextarea
            aria-describedby={summaryHintId}
            id={fieldId("professional-summary")}
            rows={4}
            {...register("summary.fullSummary", {
              // One summary, two stored fields: keep the legacy plain summary
              // in step with the professional summary so nothing downstream
              // reads a stale copy of a paragraph the user just rewrote.
              onChange: (event: { target: { value: string } }) =>
                setValue("identity.summary", event.target.value, {
                  shouldDirty: true,
                  shouldTouch: true,
                }),
            })}
          />
          <ProfileFieldHint id={summaryHintId}>
            {PROFILE_BASICS_SUMMARY_HINT}
          </ProfileFieldHint>
        </Field>
      </BasicsGroup>
    </div>
  );
}

/**
 * Shared optional personal details (time zone, secondary email, extra website)
 * rendered under both Profile › Basics and Guided setup › Basics so imported
 * values can be reviewed and edited before saving on either surface.
 */
export function ProfileMorePersonalDetailsSection(props: {
  idPrefix: string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  const { control, register } = props.profileForm;
  const fieldId = (field: string) => `${props.idPrefix}-${field}`;
  const secondaryEmailValue =
    useWatch({ control, name: "identity.secondaryEmail" }) ?? "";
  const secondaryEmailValidationMessage = getProfileEmailValidationMessage(
    secondaryEmailValue,
    "Secondary email",
  );
  const secondaryEmailErrorId = `${fieldId("secondary-email")}-error`;

  return (
    <ProfileOptionalSection
      description="Keep the main profile focused on the details Job Finder uses most often. Open this only when an application needs the extras."
      title="More personal details"
    >
      <div className="grid gap-(--gap-content) md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={fieldId("time-zone")}>Time zone</FieldLabel>
          <ProfileInput
            id={fieldId("time-zone")}
            placeholder="e.g. Europe/Berlin or CET (UTC+1)"
            {...register("identity.timeZone")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("secondary-email")}>
            Secondary email
          </FieldLabel>
          <ProfileInput
            aria-describedby={
              secondaryEmailValidationMessage
                ? secondaryEmailErrorId
                : undefined
            }
            aria-invalid={secondaryEmailValidationMessage ? true : undefined}
            id={fieldId("secondary-email")}
            inputMode="email"
            placeholder="Optional"
            type="email"
            {...register("identity.secondaryEmail")}
          />
          {secondaryEmailValidationMessage ? (
            <p
              className="text-xs leading-5 text-destructive"
              id={secondaryEmailErrorId}
              role="alert"
            >
              {secondaryEmailValidationMessage}
            </p>
          ) : null}
        </Field>
        <div className="md:col-span-2">
          <ProfileWebsiteField
            extra
            id={fieldId("extra-website")}
            profileForm={props.profileForm}
          />
        </div>
      </div>
    </ProfileOptionalSection>
  );
}
