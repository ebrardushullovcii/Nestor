import { useFieldArray } from "react-hook-form";
import type { ProfileBackgroundArrays } from "../../basics/profile-field-array-types";
import type { ProfileForm } from "./profile-form-types";
import type { useProfileDraftSignal } from "../drafts/use-profile-draft-signal";

export function useProfileFieldArrays(profileForm: ProfileForm) {
  const limitedPermissionArray = useFieldArray({
    control: profileForm.control,
    name: "eligibility.limitedWorkPermissions",
    keyName: "fieldKey",
  });
  const experienceArray = useFieldArray({
    control: profileForm.control,
    name: "records.experiences",
    keyName: "fieldKey",
  });
  const educationArray = useFieldArray({
    control: profileForm.control,
    name: "records.education",
    keyName: "fieldKey",
  });
  const certificationArray = useFieldArray({
    control: profileForm.control,
    name: "records.certifications",
    keyName: "fieldKey",
  });
  const projectArray = useFieldArray({
    control: profileForm.control,
    name: "projects",
    keyName: "fieldKey",
  });
  const linkArray = useFieldArray({
    control: profileForm.control,
    name: "links",
    keyName: "fieldKey",
  });
  const languageArray = useFieldArray({
    control: profileForm.control,
    name: "languages",
    keyName: "fieldKey",
  });
  const proofBankArray = useFieldArray({
    control: profileForm.control,
    name: "proofBank",
    keyName: "fieldKey",
  });

  return {
    limitedPermissionArray,
    experienceArray,
    educationArray,
    certificationArray,
    projectArray,
    linkArray,
    languageArray,
    proofBankArray,
  };
}

export function wrapProfileArrays(
  arrays: ReturnType<typeof useProfileFieldArrays>,
  wrapUserFieldArray: ReturnType<
    typeof useProfileDraftSignal
  >["wrapUserFieldArray"],
) {
  const {
    limitedPermissionArray,
    experienceArray,
    educationArray,
    certificationArray,
    projectArray,
    linkArray,
    languageArray,
    proofBankArray,
  } = arrays;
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
