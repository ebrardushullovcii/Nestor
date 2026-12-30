import type { UseFormReturn } from "react-hook-form";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@renderer/components/ui/card";

import type { ProfileEditorValues } from "../profile/profile-editor";

import {
  ProfileBasicsFields,
  ProfileMorePersonalDetailsSection,
} from "../profile/profile-basics-fields";

export function ProfileSetupEssentialsStep(props: {
  profileForm: UseFormReturn<ProfileEditorValues>;
}) {
  return (
    <Card className="rounded-(--radius-panel) border-border/40">
      <CardHeader className="gap-2 border-b border-border/30 pb-5">
        <CardTitle>Basics</CardTitle>
        <CardDescription>
          Name, contact details, links, summary, and your city, region and
          country go on every resume and application. Street, postal code, date
          of birth and citizenship are optional and only fill application forms
          that ask for them; they never appear on a resume. These are the same
          fields you will find later under Profile › Basics.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 pt-6">
        {/* One shared field list with Profile › Basics: same fields, same
            order, same labels. */}
        <ProfileBasicsFields
          idPrefix="profile-setup-field-identity"
          profileForm={props.profileForm}
        />

        <ProfileMorePersonalDetailsSection
          idPrefix="profile-setup-field-identity"
          profileForm={props.profileForm}
        />
      </CardContent>
    </Card>
  );
}
