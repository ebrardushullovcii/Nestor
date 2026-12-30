export const PROFILE_BASICS_BACKUP_PHONE_HINT =
  "Backup phone is optional. Applications use it only when a site's phone country list leaves out or mislists your main number's calling code.";

/**
 * The one canonical Basics field list. Guided setup and Profile › Basics both
 * render it, so the same data has one field set, one order, and one set of
 * labels on both surfaces — "go back and change it" needs no re-learning.
 *
 * Deliberately absent: a separate "Displayed location" input. The location
 * shown on resumes is derived from city, region, and country, and is printed
 * back as read-only text rather than being another editable field holding the
 * same address. Street and postal code complete the postal address that
 * application forms ask for; resumes never show them.
 */
export const PROFILE_BASICS_PERSONAL_HINT =
  "Optional. Applications use these when a form asks for them. They never appear on your resumes.";

export const PROFILE_BASICS_CITIZENSHIP_HINT =
  "Every country you hold citizenship of, separated by commas. Put your passport country first.";

export const PROFILE_BASICS_SUMMARY_HINT =
  "This is the summary generated resumes use. Edit it here and every tailored resume starts from it.";
