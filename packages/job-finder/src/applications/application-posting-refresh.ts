import { resolveProfileResumeLevel } from "../resumes/write-resume";
import { waitFor } from "./application-step-runner";

import type { RefreshApplicationPostingAndResumeInput } from "./application-posting-refresh-input";
import { readLiveApplicationPosting } from "./application-live-posting";
import {
  writeApplicationResumeOnDemand,
  rewriteLegacyApplicationResume,
} from "./application-resume-writes";

export function* refreshApplicationPostingAndResume(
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
    if (!(yield* readLiveApplicationPosting(state))) return;
    const freshInputs = yield* waitFor(deps.readInputs());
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
      if (!(yield* writeApplicationResumeOnDemand(state, inputs))) return;
    } else if (!(yield* rewriteLegacyApplicationResume(state, inputs))) {
      return;
    }
  }
  if (!state.resume)
    throw new Error(
      "This job's resume is being written again. Apply again once it is ready.",
    );
  return true;
}
