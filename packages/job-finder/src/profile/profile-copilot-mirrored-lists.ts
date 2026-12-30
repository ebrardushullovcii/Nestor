import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";

/**
 * Target roles and locations are stored twice: on the profile (resume and
 * letter evidence) and in the search preferences (what Preferences shows and
 * what search reads). A person sees one list. The Assistant read both and
 * proposed one card per copy, so "add Site Reliability Engineer to my target
 * roles" cost two Apply presses, and a card that changed only the profile
 * copy left the list on screen unchanged.
 */
export const MIRRORED_PROFILE_LIST_FIELDS = [
  "targetRoles",
  "locations",
] as const;

interface ListDelta {
  added: string[];
  removed: string[];
}

function listKey(value: string): string {
  return value.trim().toLowerCase();
}

function diffProfileList(
  before: readonly string[],
  after: readonly string[],
): ListDelta {
  const beforeKeys = new Set(before.map(listKey));
  const afterKeys = new Set(after.map(listKey));
  return {
    added: after.filter((entry) => !beforeKeys.has(listKey(entry))),
    removed: before.filter((entry) => !afterKeys.has(listKey(entry))),
  };
}

function isEmptyDelta(delta: ListDelta): boolean {
  return delta.added.length === 0 && delta.removed.length === 0;
}

/** Removes what the other copy lost and appends what it gained, once each. */
function applyProfileListDelta(
  list: readonly string[],
  delta: ListDelta,
): string[] {
  const removedKeys = new Set(delta.removed.map(listKey));
  const next = list.filter((entry) => !removedKeys.has(listKey(entry)));
  const presentKeys = new Set(next.map(listKey));
  for (const entry of delta.added) {
    if (!presentKeys.has(listKey(entry))) {
      next.push(entry);
      presentKeys.add(listKey(entry));
    }
  }
  return next;
}

/**
 * After a card is applied: when it changed one copy of a mirrored list and
 * left the other alone, the other copy gets the same additions and removals.
 * Order edits stay on the copy they were made to.
 */
export function mirrorProfileListEdits(input: {
  before: {
    profile: CandidateProfile;
    searchPreferences: JobSearchPreferences;
  };
  after: { profile: CandidateProfile; searchPreferences: JobSearchPreferences };
}): { profile: CandidateProfile; searchPreferences: JobSearchPreferences } {
  let profile = input.after.profile;
  let searchPreferences = input.after.searchPreferences;
  for (const field of MIRRORED_PROFILE_LIST_FIELDS) {
    const profileDelta = diffProfileList(
      input.before.profile[field],
      input.after.profile[field],
    );
    const searchDelta = diffProfileList(
      input.before.searchPreferences[field],
      input.after.searchPreferences[field],
    );
    if (!isEmptyDelta(profileDelta) && isEmptyDelta(searchDelta)) {
      searchPreferences = {
        ...searchPreferences,
        [field]: applyProfileListDelta(searchPreferences[field], profileDelta),
      };
    } else if (!isEmptyDelta(searchDelta) && isEmptyDelta(profileDelta)) {
      profile = {
        ...profile,
        [field]: applyProfileListDelta(profile[field], searchDelta),
      };
    }
  }
  return { profile, searchPreferences };
}
