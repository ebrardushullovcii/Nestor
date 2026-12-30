import { useRef } from "react";
import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";

export function useSetupSaveEcho() {
  const ownSaveRef = useRef<{
    profile: CandidateProfile | null;
    preferences: JobSearchPreferences | null;
  }>({ profile: null, preferences: null });
  // Tracks the latest save still in flight even if the person keeps typing
  // before its echo arrives (which clears `ownSaveRef` so the echo cannot
  // wipe newer typing, yet must not be mistaken for a background conflict).
  const inFlightOwnSaveRef = useRef<{
    profile: CandidateProfile | null;
    preferences: JobSearchPreferences | null;
  }>({ profile: null, preferences: null });
  const markOwnSave = (
    profile: CandidateProfile,
    preferences: JobSearchPreferences,
  ) => {
    ownSaveRef.current = { profile, preferences };
    inFlightOwnSaveRef.current = { profile, preferences };
  };
  const clearOwnSave = (
    profile: CandidateProfile,
    preferences: JobSearchPreferences,
  ) => {
    if (ownSaveRef.current.profile === profile)
      ownSaveRef.current.profile = null;
    if (ownSaveRef.current.preferences === preferences)
      ownSaveRef.current.preferences = null;
    if (inFlightOwnSaveRef.current.profile === profile)
      inFlightOwnSaveRef.current.profile = null;
    if (inFlightOwnSaveRef.current.preferences === preferences)
      inFlightOwnSaveRef.current.preferences = null;
  };

  const forgetDraftSave = () => {
    ownSaveRef.current = { profile: null, preferences: null };
  };
  const clearBoth = () => {
    forgetDraftSave();
    inFlightOwnSaveRef.current = { profile: null, preferences: null };
  };
  return {
    ownSaveRef,
    inFlightOwnSaveRef,
    markOwnSave,
    clearOwnSave,
    forgetDraftSave,
    clearBoth,
  };
}
