import type { UseFormSetValue, UseFormWatch } from "react-hook-form";
import type { SearchPreferencesEditorValues } from "../editing/profile-editor";
import { joinListInput, parseListInput } from "../../shared/job-finder-utils";
import { ProfileListEditor } from "../background/records/profile-list-editor";

export function ProfileTargetCompanyFields({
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
        Company preferences
      </h3>
      <div className="grid gap-(--gap-content) md:grid-cols-2 md:items-start">
        <ProfileListEditor
          label="Industries"
          onChange={(values) =>
            setValue(
              "targetIndustries",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="Add an industry"
          values={parseListInput(watch("targetIndustries"))}
        />
        <ProfileListEditor
          label="Company stages or sizes"
          onChange={(values) =>
            setValue(
              "targetCompanyStages",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="Add a company stage or size"
          values={parseListInput(watch("targetCompanyStages"))}
        />
        <ProfileListEditor
          label="Preferred companies"
          onChange={(values) =>
            setValue(
              "companyWhitelist",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="Add a preferred company"
          values={parseListInput(watch("companyWhitelist"))}
        />
        <ProfileListEditor
          label="Companies to exclude"
          onChange={(values) =>
            setValue(
              "companyBlacklist",
              joinListInput(values),
              listFieldOptions,
            )
          }
          placeholder="Add a company to exclude"
          values={parseListInput(watch("companyBlacklist"))}
        />
      </div>
    </article>
  );
}
