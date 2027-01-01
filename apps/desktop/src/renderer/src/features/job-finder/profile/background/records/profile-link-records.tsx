import type { UseFormWatch, UseFormRegister, Control } from "react-hook-form";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "../../editing/profile-editor";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import {
  ProfileInput,
  profileSelectTriggerClassName,
} from "../../../shared/fields/profile-form-primitives";
import { ProfileRecordCard } from "./profile-record-card";
import { Controller } from "react-hook-form";
import { candidateLinkKindValues } from "@nestor/contracts";
import { FormSelect } from "../../../shared/fields/form-select";
import {
  joinRecordSubtitle,
  formatLinkKindLabel,
  formatDisplayUrl,
} from "./profile-record-display";
import {
  SupportingDetailGroup,
  ProfileSupportingRecordHeader,
} from "../proof/profile-supporting-detail-group";

export function ProfileLinkRecords({
  linkArray,
  projectArray,
  getAppendedRecordOpenSignal,
  watch,
  props,
  handleRemoveLink,
  buildLinkFieldId,
  register,
  control,
}: {
  linkArray: ProfileBackgroundArrays["linkArray"];
  projectArray: ProfileBackgroundArrays["projectArray"];
  getAppendedRecordOpenSignal: (recordId: string) => string | null;
  watch: UseFormWatch<ProfileEditorValues>;
  props: { isProfileSetupPending: boolean };
  handleRemoveLink: (index: number) => void;
  buildLinkFieldId: (recordId: string, field: string) => string;
  register: UseFormRegister<ProfileEditorValues>;
  control: Control<ProfileEditorValues>;
}) {
  return (
    <SupportingDetailGroup
      count={linkArray.fields.length}
      first={projectArray.fields.length === 0}
      id="profile-background-links-heading"
      title="Links"
    >
      {linkArray.fields.map((entry, index) => (
        <ProfileRecordCard
          id={`link-record-${entry.id}`}
          key={entry.fieldKey}
          defaultOpen={index === 0 && projectArray.fields.length === 0}
          forceOpenSignal={getAppendedRecordOpenSignal(entry.id)}
          summary={joinRecordSubtitle(watch(`links.${index}.label`), [
            formatLinkKindLabel(watch(`links.${index}.kind`)),
            formatDisplayUrl(watch(`links.${index}.url`)),
          ])}
          title={
            watch(`links.${index}.label`)?.trim() ||
            formatLinkKindLabel(watch(`links.${index}.kind`)) ||
            `Link ${index + 1}`
          }
        >
          <ProfileSupportingRecordHeader
            label="Link details"
            pending={props.isProfileSetupPending}
            onRemove={() => handleRemoveLink(index)}
          />
          <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
            <Field>
              <FieldLabel htmlFor={buildLinkFieldId(entry.id, "label")}>
                Label
              </FieldLabel>
              <ProfileInput
                id={buildLinkFieldId(entry.id, "label")}
                {...register(`links.${index}.label`)}
              />
            </Field>
            <Controller
              control={control}
              name={`links.${index}.kind`}
              render={({ field }) => (
                <Field>
                  <FieldLabel htmlFor={buildLinkFieldId(entry.id, "kind")}>
                    Type
                  </FieldLabel>
                  <FormSelect
                    onValueChange={field.onChange}
                    options={[
                      { label: "Select type", value: "" },
                      ...candidateLinkKindValues.map((kind) => ({
                        label: formatLinkKindLabel(kind),
                        value: kind,
                      })),
                    ]}
                    placeholder="Select type"
                    triggerClassName={profileSelectTriggerClassName}
                    triggerId={buildLinkFieldId(entry.id, "kind")}
                    value={field.value}
                  />
                </Field>
              )}
            />
            <Field className="md:col-span-2">
              <FieldLabel htmlFor={buildLinkFieldId(entry.id, "url")}>
                URL
              </FieldLabel>
              <ProfileInput
                id={buildLinkFieldId(entry.id, "url")}
                {...register(`links.${index}.url`)}
              />
            </Field>
          </div>
        </ProfileRecordCard>
      ))}
    </SupportingDetailGroup>
  );
}
