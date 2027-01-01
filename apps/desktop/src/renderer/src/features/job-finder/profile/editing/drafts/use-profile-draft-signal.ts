import { useCallback, useEffect, useRef } from "react";
import type { ProfileForm, PreferencesForm } from "../fields/profile-form-types";

// Exact root names of every useFieldArray subscription this hook creates.
// RHF re-publishes each root with a bare values payload whenever array state
// resyncs (mount, canonical reseeds), which must never read as a user edit;
// see the draft-edit subscription in useProfileScreenForms.
export const FIELD_ARRAY_ROOT_NAMES = new Set([
  "eligibility.limitedWorkPermissions",
  "records.experiences",
  "records.education",
  "records.certifications",
  "projects",
  "links",
  "languages",
  "proofBank",
]);

// Structural row mutations ARE genuine user edits even though the root resync
// channel stays filtered. These screens consume exactly these two mutators
// (append/remove — no reorder UI exists here), so wrapping them at the hook
// boundary yields exactly one signal per user invocation while mount/reseed
// resyncs keep flowing through the raw, filtered channel.
const FIELD_ARRAY_USER_MUTATORS = ["append", "remove"] as const;

export function wrapFieldArrayStructuralMutators<TFieldArray>(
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

export function useProfileDraftSignal(
  profileForm: ProfileForm,
  preferencesForm: PreferencesForm,
  onDraftEdited?: () => void,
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
    const unsubscribeProfile = profileForm.watch((_values, info) => {
      if (
        suppressDraftEditSignalRef.current ||
        typeof info.name !== "string" ||
        FIELD_ARRAY_ROOT_NAMES.has(info.name)
      ) {
        return;
      }
      onDraftEdited?.();
    });
    const unsubscribePreferences = preferencesForm.watch((_values, info) => {
      if (
        suppressDraftEditSignalRef.current ||
        typeof info.name !== "string" ||
        FIELD_ARRAY_ROOT_NAMES.has(info.name)
      ) {
        return;
      }
      onDraftEdited?.();
    });

    return () => {
      unsubscribeProfile.unsubscribe();
      unsubscribePreferences.unsubscribe();
    };
  }, [onDraftEdited, preferencesForm, profileForm]);

  // One signal per user-invoked structural mutation; the wrapper preserves
  // the full field-array shape (fields, registered methods) screens expect.
  const wrapUserFieldArray = <TFieldArray>(
    fieldArray: TFieldArray,
  ): TFieldArray =>
    wrapFieldArrayStructuralMutators(fieldArray, () => {
      if (!suppressDraftEditSignalRef.current) {
        onDraftEdited?.();
      }
    });

  return { runWithoutDraftEditSignal, wrapUserFieldArray };
}

export type RunWithoutDraftEditSignal = ReturnType<
  typeof useProfileDraftSignal
>["runWithoutDraftEditSignal"];
