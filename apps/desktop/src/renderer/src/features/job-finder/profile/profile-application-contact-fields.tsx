import type { UseFormRegister } from "react-hook-form";
import type { UseFormReturn } from "react-hook-form";
import { FieldLabel } from "@renderer/components/ui/field";
import type { ProfileEditorValues } from "./profile-editor";
import { ProfileInput } from "../shared/profile-form-primitives";
import { PreferredApplicationLinksField } from "./preferred-application-links-field";
import type { ProfileBackgroundArrays } from "./profile-field-array-types";

export function ProfileApplicationContactFields({
  preferredApplicationEmailId,
  register,
  preferredApplicationPhoneId,
  preferredApplicationLinksId,
  props,
}: {
  preferredApplicationEmailId: "profile-setup-field-application-identity-preferred-email";
  register: UseFormRegister<ProfileEditorValues>;
  preferredApplicationPhoneId: "profile-setup-field-application-identity-preferred-phone";
  preferredApplicationLinksId: "profile-setup-field-application-identity-preferred-links";
  props: {
    limitedPermissionArray: ProfileBackgroundArrays["limitedPermissionArray"];
    busy: boolean;
    profileForm: UseFormReturn<ProfileEditorValues>;
  };
}) {
  return (
    <article className="surface-card-tint grid gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-4">
      <h3 className="font-semibold text-(--text-headline)">
        Application defaults
      </h3>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={preferredApplicationEmailId}>
            Preferred application email
          </FieldLabel>
          <ProfileInput
            id={preferredApplicationEmailId}
            placeholder="Leave blank to reuse your main email"
            {...register("applicationIdentity.preferredEmail")}
          />
        </div>
        <div className="grid min-w-0 content-start gap-(--gap-field) h-full">
          <FieldLabel htmlFor={preferredApplicationPhoneId}>
            Preferred application phone
          </FieldLabel>
          <ProfileInput
            id={preferredApplicationPhoneId}
            placeholder="Leave blank to reuse your main phone"
            {...register("applicationIdentity.preferredPhone")}
          />
        </div>
        <PreferredApplicationLinksField
          fieldId={preferredApplicationLinksId}
          profileForm={props.profileForm}
        />
      </div>
    </article>
  );
}
