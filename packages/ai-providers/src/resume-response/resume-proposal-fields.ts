import {
  parseEvidenceLinkedText,
  type ParsedEvidenceLinkedText,
} from "../resume-grounding/resume-evidence-text";

// Keep this set in sync with the reference-only identifier fields on the
// structured draft payloads validated through TailoredResumeDraftSchema and the
// related draft entry contracts in packages/contracts/src/resume.ts.
const REFERENCE_ONLY_KEYS = new Set([
  "profileRecordId",
  "sourceId",
  "id",
  "draftId",
  "recordId",
]);

export function parseSkillProposalList(value: unknown): {
  skills: string[];
  sources: Array<{
    text: string;
    evidenceRefs: string[];
    jobRef: string | null;
    inferred: boolean;
    assumption: string | null;
  }>;
} {
  if (!Array.isArray(value)) {
    return { skills: [], sources: [] };
  }
  const skills: string[] = [];
  const sources: Array<{
    text: string;
    evidenceRefs: string[];
    jobRef: string | null;
    inferred: boolean;
    assumption: string | null;
  }> = [];
  for (const entry of value) {
    const parsed: ParsedEvidenceLinkedText | null =
      parseEvidenceLinkedText(entry);
    if (!parsed) continue;
    skills.push(parsed.text);
    const isStructuredObject =
      Boolean(entry && typeof entry === "object" && !Array.isArray(entry)) &&
      (parsed.inferred ||
        Boolean(parsed.assumption) ||
        parsed.evidenceRefs.length > 0 ||
        Boolean(parsed.jobRef));
    if (isStructuredObject) {
      sources.push({
        text: parsed.text,
        evidenceRefs: parsed.evidenceRefs,
        jobRef: parsed.jobRef,
        inferred: parsed.inferred,
        assumption: parsed.assumption,
      });
    }
  }
  return { skills, sources };
}

export function alignSkillSources(
  keptSkills: readonly string[],
  rawSources: ReturnType<typeof parseSkillProposalList>["sources"],
) {
  if (rawSources.length === 0 || keptSkills.length === 0) {
    return [];
  }
  const byKey = new Map<
    string,
    ReturnType<typeof parseSkillProposalList>["sources"][number]
  >();
  for (const source of rawSources) {
    const key = source.text.trim().toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, source);
    }
  }
  return keptSkills.flatMap((skill) => {
    const matched = byKey.get(skill.trim().toLowerCase());
    return matched ? [{ ...matched, text: skill }] : [];
  });
}

export function sanitizeStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      )
    : [];
}

export function sanitizeStructuredEntries<
  TEntry extends Record<string, unknown>,
>(value: unknown, requiredArrayKey?: keyof TEntry): TEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }

    const normalizedEntry = entry as Record<string, unknown>;

    if (requiredArrayKey) {
      const candidate = normalizedEntry[String(requiredArrayKey)];
      if (candidate !== undefined && !Array.isArray(candidate)) {
        return [];
      }
    }

    // This predicate intentionally treats only user-visible string content as meaningful.
    // Numeric or boolean fields do not currently count here, so revisit this block if
    // TEntry or TailoredResumeDraftSchema starts relying on non-string visible fields.
    const hasMeaningfulContent = Object.entries(normalizedEntry).some(
      ([fieldKey, fieldValue]) => {
        if (REFERENCE_ONLY_KEYS.has(fieldKey)) {
          return false;
        }

        if (typeof fieldValue === "string") {
          return fieldValue.trim().length > 0;
        }

        // A sparse summary or project outcome can be the entire edit.
        if (fieldKey === "summary" || fieldKey === "outcome") {
          return parseEvidenceLinkedText(fieldValue) !== null;
        }

        if (Array.isArray(fieldValue)) {
          return fieldValue.some((item) => {
            if (typeof item === "string") {
              return item.trim().length > 0;
            }

            if (!item || typeof item !== "object" || Array.isArray(item)) {
              return false;
            }

            const normalizedItem = item as Record<string, unknown>;

            return Object.values(normalizedItem).some(
              (nestedValue) =>
                typeof nestedValue === "string" &&
                nestedValue.trim().length > 0,
            );
          });
        }

        return false;
      },
    );

    if (!hasMeaningfulContent) {
      return [];
    }

    return [normalizedEntry as TEntry];
  });
}

export function normalizeNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}
