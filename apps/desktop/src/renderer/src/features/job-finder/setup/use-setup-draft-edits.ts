import { useCallback, useEffect, useRef } from "react";
import type { UseFormReturn } from "react-hook-form";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../profile/profile-editor";

// Exact root names of every useFieldArray subscription this hook creates.
// RHF re-publishes each root with a bare values payload whenever array state
// resyncs (mount, canonical reseeds), which must never read as a user edit;
// see the draft-edit subscription in useProfileSetupForms.
const FIELD_ARRAY_ROOT_NAMES = new Set([
  "eligibility.limitedWorkPermissions",
  "records.experiences",
  "records.education",
  "records.certifications",
  "projects",
  "links",
  "languages",
  "proofBank",
]);

export function useSetupDraftEdits(
  profileForm: UseFormReturn<ProfileEditorValues>,
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>,
  input: { onDraftEdited?: () => void },
  forgetDraftSave: () => void,
) {
  // Raised only around this hook's own canonical reseeds as defense in depth
  // for synchronous reset notifications; the name filter below carries the
  // primary semantics.
  const suppressDraftEditSignalRef = useRef(false);
  const runWithoutDraftEditSignal = useCallback(<T>(run: () => T): T => {
    suppressDraftEditSignalRef.current = true;
    try {
      return run();
    } finally {
      suppressDraftEditSignalRef.current = false;
    }
  }, []);

  // Every user-authored value mutation — including edits made while the
  // surface was already dirty, when no dirty transition fires — must retire
  // any exact-request save retry captured before the edit (see the shell
  // controller).
  //
  // Event-filtering semantics (verified against RHF 7.71.2 internals):
  // - Registered-input changes publish {name: "<leaf.path>", type: "change",
  //   values} → counts; blur-only events publish no values payload.
  // - Programmatic user actions (list editors, "use story" fills) publish
  //   {name, values} plus form-state keys → counts.
  // - Each useFieldArray effect publishes a bare {name: <arrayRoot>, values}
  //   whenever RHF resyncs array state: on mount, after every canonical
  //   reseed (resets update the array subject), and after structural row
  //   operations. Those emissions carry no user keystroke behind them on the
  //   reseed paths and arrive asynchronously (outside any suppression
  //   window), so exact array-root names are filtered out. Genuine edits
  //   inside rows carry deeper leaf names ("projects.0.title"), which never
  //   equal a root.
  // - reset()/unregister() publish values with no name at all → filtered.
  useEffect(() => {
    const onChange = (
      _values: unknown,
      info: { name?: string | undefined },
    ) => {
      if (
        suppressDraftEditSignalRef.current ||
        typeof info.name !== "string" ||
        FIELD_ARRAY_ROOT_NAMES.has(info.name)
      ) {
        return;
      }
      forgetDraftSave();
      input.onDraftEdited?.();
    };
    const unsubscribeProfile = profileForm.watch(onChange);
    const unsubscribePreferences = preferencesForm.watch(onChange);

    return () => {
      unsubscribeProfile.unsubscribe();
      unsubscribePreferences.unsubscribe();
    };
  }, [input.onDraftEdited, preferencesForm, profileForm]);

  const notifyDraftEdited = () => {
    if (!suppressDraftEditSignalRef.current) {
      forgetDraftSave();
      input.onDraftEdited?.();
    }
  };
  return { notifyDraftEdited, runWithoutDraftEditSignal };
}
