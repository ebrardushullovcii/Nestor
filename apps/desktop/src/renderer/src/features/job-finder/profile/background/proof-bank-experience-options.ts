export interface ProofBankExperienceOption {
  value: string;
  label: string;
}

interface ProofBankExperienceLabelSource {
  id: string;
  companyName?: string | null;
  title?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  isCurrent?: boolean;
}

/**
 * Formats work experiences into select options for proof-bank provenance.
 * When multiple stints share the same employer and role title, appends each
 * stint's date range (and record ID if dates are also identical or absent) so
 * every option is unambiguously distinguishable.
 */
export function formatProofBankExperienceOptions(
  experiences: readonly ProofBankExperienceLabelSource[],
): ProofBankExperienceOption[] {
  const raw = experiences
    .map((exp) => {
      const baseLabel = [exp.companyName?.trim() ?? "", exp.title?.trim() ?? ""]
        .filter(Boolean)
        .join(" — ");
      if (!baseLabel) return null;
      const start = exp.startDate?.trim() ?? "";
      const end = exp.isCurrent ? "Present" : (exp.endDate?.trim() ?? "");
      const dateRange = start && end ? `${start} – ${end}` : start || end || "";
      return { id: exp.id, baseLabel, dateRange };
    })
    .filter(
      (item): item is { id: string; baseLabel: string; dateRange: string } =>
        item !== null,
    );

  const baseLabelCounts = new Map<string, number>();
  for (const item of raw) {
    baseLabelCounts.set(
      item.baseLabel,
      (baseLabelCounts.get(item.baseLabel) ?? 0) + 1,
    );
  }

  const withDates = raw.map((item) => {
    const isDuplicate = (baseLabelCounts.get(item.baseLabel) ?? 0) > 1;
    const label =
      isDuplicate && item.dateRange
        ? `${item.baseLabel} (${item.dateRange})`
        : item.baseLabel;
    return { id: item.id, label };
  });

  const finalLabelCounts = new Map<string, number>();
  for (const item of withDates) {
    finalLabelCounts.set(
      item.label,
      (finalLabelCounts.get(item.label) ?? 0) + 1,
    );
  }

  return withDates.map((item) => ({
    value: item.id,
    label:
      (finalLabelCounts.get(item.label) ?? 0) > 1
        ? `${item.label} (${item.id})`
        : item.label,
  }));
}
