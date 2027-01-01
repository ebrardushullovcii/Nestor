import { useFormState, useWatch } from "react-hook-form";
import type { UseFormReturn } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { getProfileLinkValidationMessage } from "../../editing/profile-editor";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import { ProfileInput } from "../../../shared/fields/profile-form-primitives";
import { BasicsGroup } from "../../basics/profile-basics-group";

function ProfileLinkField(props: {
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

export function ProfilePublicLinkFields({
  fieldId,
  profileForm,
}: {
  fieldId: (field: string) => string;
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  return (
    <BasicsGroup title="Links">
      <div className="grid gap-(--gap-content) md:grid-cols-3">
        <ProfileLinkField
          field="linkedinUrl"
          id={fieldId("linkedin-url")}
          label="LinkedIn URL"
          profileForm={profileForm}
        />
        <ProfileWebsiteField
          id={fieldId("website")}
          profileForm={profileForm}
        />
        <ProfileLinkField
          field="githubUrl"
          id={fieldId("github-url")}
          label="GitHub URL"
          profileForm={profileForm}
        />
      </div>
    </BasicsGroup>
  );
}
