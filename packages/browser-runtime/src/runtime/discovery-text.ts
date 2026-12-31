import { JobPostingSchema, type JobPosting } from "@nestor/contracts";

export function validateJobPostings(
  values: unknown,
  context: string,
): JobPosting[] {
  if (!Array.isArray(values)) {
    console.warn(
      `[BrowserRuntime] Expected an array of job postings from ${context}, received ${typeof values}.`,
    );
    return [];
  }

  return values.flatMap((value) => {
    const parsed = JobPostingSchema.safeParse(value);

    if (!parsed.success) {
      console.warn(
        `[BrowserRuntime] Skipping invalid job posting from ${context}:`,
        parsed.error.flatten(),
      );
      return [];
    }

    return [parsed.data];
  });
}

export function buildQuerySummary(
  targetRoles: readonly string[],
  locations: readonly string[],
  siteLabel?: string,
): string {
  const roles = targetRoles.join(", ") || "all roles";
  const preferredLocations = locations.join(", ") || "all locations";
  const target = siteLabel?.trim() || "configured target";
  return `${roles} | ${preferredLocations} | ${target}`;
}

/** Format user-facing warning text for either a board search or a single-job read/verification. */
export function formatDiscoveryWarning(input: {
  requestedListing: boolean;
  incomplete: boolean;
  jobsReadCount: number;
  accessBlockerReason?: string | null;
  warning?: string | null;
  error?: string | null;
}): string | null {
  const incompleteNote = input.incomplete
    ? input.requestedListing
      ? input.accessBlockerReason === "site_protection"
        ? "Could not verify this posting because a site security check blocked access."
        : input.accessBlockerReason === "auth_required"
          ? "Could not verify this posting because the site requires sign-in."
          : input.accessBlockerReason === "manual_step_required"
            ? "Could not verify this posting because the site requires a manual step."
            : "Could not finish verifying this posting."
      : `Stopped early after reading ${input.jobsReadCount} listing${input.jobsReadCount === 1 ? "" : "s"} from this site. How many were kept is shown with this search's results.`
    : null;
  const detailParts =
    input.requestedListing && input.error?.trim()
      ? [input.error.trim()]
      : [input.warning?.trim() || null, input.error?.trim() || null];
  return (
    [incompleteNote, ...detailParts].filter(Boolean).join(" ").trim() || null
  );
}
