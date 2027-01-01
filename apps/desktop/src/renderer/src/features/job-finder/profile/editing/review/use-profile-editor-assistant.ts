import type { ProfileSetupState } from "@nestor/contracts";
import { buildProfileSectionStarterQuestion } from "./profile-copilot-prompts";
import type { ProfileSection } from "../../profile-screen-progress";
import { useAssistantContextSource } from "../../../shared/tools/assistant-provider";
import {
  flattenDirtyFields,
  profileFieldForEditorPath,
} from "../../../shared/tools/assistant-context-capture";
import type { ProfileForm, PreferencesForm } from "../fields/profile-form-types";

export function useProfileEditorAssistant(
  profileSetupState: ProfileSetupState,
  {
    profileForm,
    preferencesForm,
  }: { profileForm: ProfileForm; preferencesForm: PreferencesForm },
  activeSection: ProfileSection,
) {
  // Job sources and Files hold no profile facts, so the assistant talks about
  // preferences while either tab is open.
  const copilotSection =
    activeSection === "sources" ||
    activeSection === "files" ||
    activeSection === "answers"
      ? "preferences"
      : activeSection;
  // The profile editor as the person sees it, for the assistant (ADR 0037):
  // the section, and the fields with unsaved edits and their values.
  useAssistantContextSource("profile-editor", () => {
    const dirtyPaths = [
      ...flattenDirtyFields(profileForm.formState.dirtyFields),
      ...flattenDirtyFields(preferencesForm.formState.dirtyFields),
    ];
    const dirtyFields = [...new Set(dirtyPaths.map(profileFieldForEditorPath))];
    const values = {
      ...profileForm.getValues(),
      ...preferencesForm.getValues(),
    } as Record<string, unknown>;
    const unsavedValues: Record<string, unknown> = {};
    for (const root of new Set(
      dirtyPaths.map((path) => path.split(".")[0] ?? path),
    )) {
      if (Object.keys(unsavedValues).length >= 20) break;
      const value: unknown = values[root];
      if (JSON.stringify(value ?? "").length < 4_000)
        unsavedValues[root] = value;
    }
    return {
      sectionLabel: activeSection,
      editor: {
        editor: "profile",
        savedRevision: null,
        draftVersion: dirtyPaths.length,
        dirtyFields: dirtyFields.slice(0, 80),
        unsavedValues,
        section: copilotSection,
        selection: null,
      },
    };
  });
  const starterQuestion = buildProfileSectionStarterQuestion(
    profileSetupState.reviewItems,
    copilotSection,
  );

  return { copilotSection, starterQuestion };
}

export type ProfileEditorAssistant = ReturnType<
  typeof useProfileEditorAssistant
>;
