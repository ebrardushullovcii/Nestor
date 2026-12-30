import { useFieldArray, type Control } from "react-hook-form";
import type { ProfileBackgroundArrays } from "../profile/profile-field-array-types";
import type { ProfileEditorValues } from "../profile/profile-editor";

// Structural row mutations ARE genuine user edits even though the root resync
// channel stays filtered. These screens consume exactly these two mutators
// (append/remove — no reorder UI exists here), so wrapping them at the hook
// boundary yields exactly one signal per user invocation while mount/reseed
// resyncs keep flowing through the raw, filtered channel.
const FIELD_ARRAY_USER_MUTATORS = ["append", "remove"] as const;

function wrapFieldArrayStructuralMutators<TFieldArray>(
  fieldArray: TFieldArray,
  notifyDraftEdited: () => void,
): TFieldArray {
  let wrapped = { ...fieldArray };
  for (const mutator of FIELD_ARRAY_USER_MUTATORS) {
    const original = (wrapped as Record<string, unknown>)[mutator];
    if (typeof original !== "function") {
      continue;
    }
    const replacement = (...args: unknown[]) => {
      const result = (original as (...fnArgs: unknown[]) => unknown)(...args);
      notifyDraftEdited();
      return result;
    };
    wrapped = {
      ...wrapped,
      [mutator]: replacement,
    } as TFieldArray;
  }
  return wrapped;
}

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
