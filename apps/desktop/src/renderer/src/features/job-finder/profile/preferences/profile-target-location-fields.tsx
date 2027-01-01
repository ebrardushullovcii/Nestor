import type { UseFormSetValue, UseFormWatch } from "react-hook-form";
import type { SearchPreferencesEditorValues } from "../editing/profile-editor";
import { joinListInput, parseListInput } from "../../shared/job-finder-utils";
import {
  parseProfileLocationDraft,
  ProfileListEditor,
} from "../background/records/profile-list-editor";

export function ProfileTargetLocationFields({
  setValue,
  listFieldOptions,
  watch,
}: {
  setValue: UseFormSetValue<SearchPreferencesEditorValues>;
  listFieldOptions: {
    readonly shouldDirty: true;
    readonly shouldTouch: true;
    readonly shouldValidate: true;
  };
  watch: UseFormWatch<SearchPreferencesEditorValues>;
}) {
  return (
    <article className="grid gap-4 border-t border-(--surface-panel-border) pt-5 first:border-t-0 first:pt-0">
      <h3 className="font-semibold text-(--text-headline)">
        Location preferences
      </h3>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <ProfileListEditor
          draftParser={parseProfileLocationDraft}
          inputId="profile-setup-field-search-preferences-locations"
          label="Preferred locations"
          onChange={(values) =>
            setValue("locations", joinListInput(values), listFieldOptions)
          }
          placeholder="Add a preferred location"
          values={parseListInput(watch("locations"))}
        />
        <ProfileListEditor
          draftParser={parseProfileLocationDraft}
          label="Excluded locations"
          onChange={(values) =>
            setValue(
              "excludedLocations",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="Add an excluded location"
          values={parseListInput(watch("excludedLocations"))}
        />
      </div>
    </article>
  );
}
