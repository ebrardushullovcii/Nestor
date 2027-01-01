import {
  SavedOptionFallbackSchema,
  sameSavedChoice,
  type SavedOptionFallback,
  type SavedFitAnswer,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

/** Search needs only confirmed, global country-list mappings, not saved answer text. */
export function readSavedCountryOptionFallbacks(
  store: JobStore,
  currentCountry: string | null,
): SavedOptionFallback[] {
  if (!currentCountry) return [];
  const rows = store
    .sql(
      `SELECT option_fallback_json FROM form_answers
    WHERE needs_confirmation=0 AND country='' AND site_origin=''
      AND option_fallback_json IS NOT NULL ORDER BY id`,
    )
    .all() as Array<{
    option_fallback_json: string;
  }>;
  return rows.flatMap((row) => {
    const rule = SavedOptionFallbackSchema.parse(
      JSON.parse(row.option_fallback_json) as unknown,
    );
    return sameSavedChoice(rule.primary, currentCountry) ? [rule] : [];
  });
}

/**
 * The person's own global or country-scoped saved answers for fit judgments:
 * work authorization, citizenship, sponsorship and the rest. Site-specific
 * per-application answers (e.g. "How did you hear about us?" or employer
 * privacy consents) and unconfirmed suggestions stay out so routine form
 * answers never invalidate the found catalog's fit scores.
 */
export function readSavedFitAnswers(store: JobStore): SavedFitAnswer[] {
  const rows = store
    .sql(
      `SELECT label, prompt, answer, country, updated_at FROM form_answers
       WHERE needs_confirmation=0 AND answer <> '' AND site_origin = '' ORDER BY id`,
    )
    .all() as Array<{
    label: string;
    prompt: string;
    answer: string;
    country: string;
    updated_at: number;
  }>;
  return rows.map((row) => ({
    question: row.prompt || row.label,
    savedAt: row.updated_at,
    answer: row.answer,
    ...(row.country ? { country: row.country } : {}),
  }));
}
