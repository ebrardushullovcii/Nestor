/**
 * Employment type is a short fixed list. An unrecognised stored value (an
 * older import, or a value typed before this became a select) is preserved as
 * its own option instead of being silently dropped.
 */
export const EMPLOYMENT_TYPE_VALUES = [
  "Full-time",
  "Part-time",
  "Contract",
  "Internship",
  "Temporary",
  "Freelance",
  "Self-employed",
] as const;
