/** Profile and preference fields as the app labels them. */
const FIELD_LABELS: Record<string, string> = {
  jobFamilies: "Related role areas",
  targetRoles: "Target roles",
  locations: "Locations",
  excludedLocations: "Excluded locations",
  workModes: "Work modes",
  seniorityLevels: "Seniority levels",
  employmentTypes: "Employment types",
  targetIndustries: "Industries",
  targetCompanyStages: "Company stages",
  companyBlacklist: "Companies to avoid",
  companyWhitelist: "Preferred companies",
  compensation: "Pay",
  headline: "Headline",
  summary: "Summary",
  fullSummary: "Summary",
  achievements: "Achievements",
  companyName: "Company",
  schoolName: "School",
  professionalSummary: "Summary",
  currentLocation: "Current location",
  yearsExperience: "Years of experience",
  skills: "Skills",
  experiences: "Work history",
  education: "Education",
  links: "Links",
  workEligibility: "Work eligibility",
};

/** A field path as the person sees it on screen, never the stored key. */
export function plainFieldName(path: string): string {
  const key = path.split(/[.[]/u).at(-1)?.replace(/\]$/u, "") ?? path;
  const root = path.split(/[.[]/u)[0] ?? path;
  const label = FIELD_LABELS[key] ?? FIELD_LABELS[root];
  if (label) return label;
  const words = key.replace(/([a-z])([A-Z])/gu, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
