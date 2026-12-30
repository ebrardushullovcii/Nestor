import type { ProfileEditorValues } from "./profile-editor-types";

const PROFILE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/**
 * Profile contact fields are optional, but a value that is present must be a
 * usable email address. The canonical profile contract intentionally accepts
 * non-empty text for backwards compatibility, so the editor owns this
 * user-facing validation before a save request is created.
 */
export function getProfileEmailValidationMessage(
  value: string,
  label = "Email",
): string | null {
  const normalizedValue = value.trim();

  return normalizedValue === "" || PROFILE_EMAIL_PATTERN.test(normalizedValue)
    ? null
    : `${label} must be a valid email address.`;
}

/**
 * Profile links are optional, but a value that is present must be a web
 * address. A scheme is optional ("example.com" is fine); spaces and a host
 * without a dot are not.
 */
export function getProfileLinkValidationMessage(
  value: string | null | undefined,
  label: string,
): string | null {
  const normalizedValue = (value ?? "").trim();
  if (normalizedValue === "") {
    return null;
  }
  const message = `${label} must be a web address, like example.com.`;
  if (/\s/u.test(normalizedValue)) {
    return message;
  }
  try {
    const url = new URL(
      /^[a-z][a-z\d+.-]*:\/\//iu.test(normalizedValue)
        ? normalizedValue
        : `https://${normalizedValue}`,
    );
    return /^https?:$/u.test(url.protocol) && url.hostname.includes(".")
      ? null
      : message;
  } catch {
    return message;
  }
}

const PROFILE_LINK_FIELDS = [
  { field: "linkedinUrl", label: "LinkedIn URL" },
  { field: "portfolioUrl", label: "Website" },
  { field: "githubUrl", label: "GitHub URL" },
  { field: "personalWebsiteUrl", label: "Extra website" },
] as const;

// A row the user started but did not finish must block the save with a named
// message instead of being dropped silently. Fully empty rows stay optional:
// there is nothing entered in them to lose.
function findIncompleteRowMessage<TEntry>(
  entries: readonly TEntry[],
  listLabel: string,
  requiredLabel: string,
  row: {
    title: (entry: TEntry) => string;
    hasRequiredContent: (entry: TEntry) => boolean;
    hasAnyContent: (entry: TEntry) => boolean;
  },
): string | null {
  for (const [index, entry] of entries.entries()) {
    if (!row.hasRequiredContent(entry) && row.hasAnyContent(entry)) {
      const title = row.title(entry).trim();

      return `Finish the incomplete ${listLabel} row "${
        title || `${requiredLabel} ${index + 1}`
      }" before saving.`;
    }
  }

  return null;
}

export function validateProfileEditorFields(
  values: ProfileEditorValues,
): string | null {
  const emailValidationMessage = getProfileEmailValidationMessage(
    values.identity.email,
  );
  if (emailValidationMessage) {
    return emailValidationMessage;
  }

  const secondaryEmailValidationMessage = getProfileEmailValidationMessage(
    values.identity.secondaryEmail,
    "Secondary email",
  );
  if (secondaryEmailValidationMessage) {
    return secondaryEmailValidationMessage;
  }

  const preferredEmailValidationMessage = getProfileEmailValidationMessage(
    values.applicationIdentity.preferredEmail,
    "Preferred application email",
  );
  if (preferredEmailValidationMessage) {
    return preferredEmailValidationMessage;
  }

  for (const { field, label } of PROFILE_LINK_FIELDS) {
    const linkValidationMessage = getProfileLinkValidationMessage(
      values.identity[field],
      label,
    );
    if (linkValidationMessage) {
      return linkValidationMessage;
    }
  }

  for (const link of values.links) {
    const message = getProfileLinkValidationMessage(
      link.url,
      link.label.trim() || "Public link",
    );
    if (message) return message;
  }

  const incompleteRowMessage =
    findIncompleteRowMessage(values.projects, "project", "Project", {
      title: (entry) => entry.name || entry.summary,
      hasRequiredContent: (entry) => Boolean(entry.name.trim()),
      hasAnyContent: (entry) =>
        [
          entry.name,
          entry.projectType,
          entry.summary,
          entry.role,
          entry.skills,
          entry.outcome,
          entry.projectUrl,
          entry.repositoryUrl,
          entry.caseStudyUrl,
        ].some((value) => Boolean(value.trim())),
    }) ??
    findIncompleteRowMessage(values.languages, "language", "Language", {
      title: (entry) => entry.language || entry.notes || entry.proficiency,
      hasRequiredContent: (entry) => Boolean(entry.language.trim()),
      hasAnyContent: (entry) =>
        [entry.language, entry.proficiency, entry.notes].some((value) =>
          Boolean(value.trim()),
        ) || entry.interviewPreference,
    }) ??
    findIncompleteRowMessage(values.proofBank, "proof bank", "Proof", {
      title: (entry) => entry.title || entry.claim || entry.heroMetric,
      hasRequiredContent: (entry) =>
        Boolean(entry.title.trim()) && Boolean(entry.claim.trim()),
      hasAnyContent: (entry) =>
        [
          entry.title,
          entry.claim,
          entry.heroMetric,
          entry.supportingContext,
          entry.experienceId,
          entry.employerName,
          entry.roleTitle,
          entry.roleFamilies,
          entry.projectIds,
          entry.linkIds,
        ].some((value) => Boolean(value.trim())),
    });

  if (incompleteRowMessage) {
    return incompleteRowMessage;
  }

  return null;
}
