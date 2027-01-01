import { wrapFieldArrayStructuralMutators } from "../../profile/editing/drafts/use-profile-draft-signal";
import { useFieldArray, type Control } from "react-hook-form";
import type { ProfileBackgroundArrays } from "../../profile/basics/profile-field-array-types";
import type { ProfileEditorValues } from "../../profile/editing/profile-editor";

export function useSetupFieldArrays(
  control: Control<ProfileEditorValues>,
  notifyDraftEdited: () => void,
) {
  const limitedPermissionArray = useFieldArray({
    control,
    name: "eligibility.limitedWorkPermissions",
    keyName: "fieldKey",
  });
  const experienceArray = useFieldArray({
    control,
    name: "records.experiences",
    keyName: "fieldKey",
  });
  const educationArray = useFieldArray({
    control,
    name: "records.education",
    keyName: "fieldKey",
  });
  const certificationArray = useFieldArray({
    control,
    name: "records.certifications",
    keyName: "fieldKey",
  });
  const projectArray = useFieldArray({
    control,
    name: "projects",
    keyName: "fieldKey",
  });
  const linkArray = useFieldArray({
    control,
    name: "links",
    keyName: "fieldKey",
  });
  const languageArray = useFieldArray({
    control,
    name: "languages",
    keyName: "fieldKey",
  });
  const proofBankArray = useFieldArray({
    control,
    name: "proofBank",
    keyName: "fieldKey",
  });
  const wrapUserFieldArray = <TFieldArray>(
    fieldArray: TFieldArray,
  ): TFieldArray =>
    wrapFieldArrayStructuralMutators(fieldArray, notifyDraftEdited);
  const backgroundArrays: ProfileBackgroundArrays = {
    limitedPermissionArray: wrapUserFieldArray(limitedPermissionArray),
    certificationArray: wrapUserFieldArray(certificationArray),
    educationArray: wrapUserFieldArray(educationArray),
    languageArray: wrapUserFieldArray(languageArray),
    linkArray: wrapUserFieldArray(linkArray),
    proofBankArray: wrapUserFieldArray(proofBankArray),
    projectArray: wrapUserFieldArray(projectArray),
  };

  return {
    backgroundArrays,
    experienceArray: wrapUserFieldArray(experienceArray),
  };
}
