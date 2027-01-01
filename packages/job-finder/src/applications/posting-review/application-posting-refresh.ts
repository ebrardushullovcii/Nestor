import { resolveProfileResumeLevel } from "../../resumes/write-resume";

import type { RefreshApplicationPostingAndResumeInput } from "./application-posting-refresh-input";
import { readLiveApplicationPosting } from "./application-live-posting";
import {
  writeApplicationResumeOnDemand,
  rewriteLegacyApplicationResume,
} from "../preparation/application-resume-writes";

export async function refreshApplicationPostingAndResume(
  state: RefreshApplicationPostingAndResumeInput,
) {
  const {
    needsOnDemandResume,
    targetLevel,
    needsLegacyRewrite,
    deps,
    row,
    signal,
    current,
  } = state;

  if (
    (needsOnDemandResume && targetLevel !== "original") ||
    needsLegacyRewrite
  ) {
    if (!(await readLiveApplicationPosting(state))) return;
    const freshInputs = await deps.readInputs();
    signal.throwIfAborted();
    if (!current(row)) return;
    const writeProfile = freshInputs.profile;
    const writeSettings = freshInputs.settings;
    const writeSearchPreferences = freshInputs.searchPreferences;
    const freshTargetLevel = resolveProfileResumeLevel({
      settings: writeSettings,
      searchPreferences: writeSearchPreferences,
    });
    const inputs = {
      writeProfile,
      writeSettings,
      writeSearchPreferences,
      freshTargetLevel,
    };
    if (needsOnDemandResume) {
      if (!(await writeApplicationResumeOnDemand(state, inputs))) return;
    } else if (!(await rewriteLegacyApplicationResume(state, inputs))) {
      return;
    }
  }
  if (!state.resume)
    throw new Error(
      "This job's resume is being written again. Apply again once it is ready.",
    );
  return true;
}
