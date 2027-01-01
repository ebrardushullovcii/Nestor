import type { UseFormRegister, UseFormSetValue } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../editing/profile-editor";
import {
  ProfileAutoGrowTextarea,
  ProfileFieldHint,
} from "../../shared/fields/profile-form-primitives";
import { PROFILE_BASICS_SUMMARY_HINT } from "./profile-basics-copy";
import { BasicsGroup } from "./profile-basics-group";

export function ProfileSummaryField({
  fieldId,
  summaryHintId,
  register,
  setValue,
}: {
  fieldId: (field: string) => string;
  summaryHintId: string;
  register: UseFormRegister<ProfileEditorValues>;
  setValue: UseFormSetValue<ProfileEditorValues>;
}) {
  return (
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
  );
}
