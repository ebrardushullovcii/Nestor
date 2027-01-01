import {
  type ResumeImportFieldCandidate,
  type ResumeTimelineRepairProposal,
} from "@nestor/contracts";

import { RESULT_DATA_LIMIT_CHARS } from "../../turns/tool-kit";

export function timelineRepairProposalForModel(
  proposal: ResumeTimelineRepairProposal,
) {
  const summarizeRole = (
    entry: ResumeTimelineRepairProposal["beforeExperiences"][number],
  ) => ({
    id: entry.id,
    title: entry.title,
    companyName: entry.companyName,
    startDate: entry.startDate,
    endDate: entry.endDate,
    isCurrent: entry.isCurrent,
  });
  return {
    proposalId: proposal.id,
    runId: proposal.runId,
    issueKind: proposal.issueKind,
    certainty: proposal.certainty,
    status: proposal.status,
    title: proposal.title,
    explanation: proposal.explanation,
    affectedExperienceIds: proposal.affectedExperienceIds,
    beforeExperiences: proposal.beforeExperiences.map(summarizeRole),
    proposedExperiences: proposal.proposedExperiences.map(summarizeRole),
    evidence: proposal.evidence.map((entry) => ({
      candidateId: entry.candidateId,
      excerpt: entry.excerpt.slice(0, 600),
      sourceBlockIds: entry.sourceBlockIds,
    })),
  };
}

export function importCandidateEvidence(candidate: ResumeImportFieldCandidate) {
  return {
    candidateId: candidate.id,
    runId: candidate.runId,
    target: candidate.target,
    value: candidate.normalizedValue ?? candidate.value,
    confidence: candidate.confidence,
    confidenceBreakdown: candidate.confidenceBreakdown ?? null,
    evidenceText: candidate.evidenceText?.slice(0, 2400) ?? null,
    visualEvidence: candidate.visualEvidence?.slice(0, 8) ?? [],
    notes: candidate.notes.slice(0, 8).map((note) => note.slice(0, 500)),
    resolution: candidate.resolution,
  };
}

/** Stay below the host's result limit while retaining explicit page progress. */
export function paginateProfileReview(
  data: Record<string, unknown>,
  input: {
    reviewOffset?: number | undefined;
    importOffset?: number | undefined;
    limit?: number | undefined;
  },
  pageChars = RESULT_DATA_LIMIT_CHARS,
) {
  const reviewRows = data.reviewItems as Record<string, unknown>[];
  const importRows = data.importCandidates as Record<string, unknown>[];
  const limit = input.limit ?? 40;
  const offsets = {
    reviewItems: Math.min(input.reviewOffset ?? 0, reviewRows.length),
    importCandidates: Math.min(input.importOffset ?? 0, importRows.length),
  };
  const rows = { reviewItems: reviewRows, importCandidates: importRows };
  const pages: Record<keyof typeof rows, Record<string, unknown>[]> = {
    reviewItems: [],
    importCandidates: [],
  };
  function update() {
    for (const key of ["reviewItems", "importCandidates"] as const) {
      data[key] = pages[key];
      data[key === "reviewItems" ? "reviewPage" : "importPage"] = {
        offset: offsets[key],
        returned: pages[key].length,
        total: rows[key].length,
        nextOffset:
          offsets[key] + pages[key].length < rows[key].length
            ? offsets[key] + pages[key].length
            : null,
      };
    }
    const nextReview = offsets.reviewItems + pages.reviewItems.length;
    const nextImport = offsets.importCandidates + pages.importCandidates.length;
    data.nextRead =
      nextReview < reviewRows.length || nextImport < importRows.length
        ? {
            section: "review",
            reviewOffset: nextReview,
            importOffset: nextImport,
            limit,
          }
        : null;
  }
  function fits() {
    return JSON.stringify(data).length < pageChars - 1_000;
  }
  function add(key: keyof typeof rows, compact = false) {
    const index = offsets[key] + pages[key].length;
    if (index >= rows[key].length || pages[key].length >= limit) return false;
    const row = rows[key][index]!;
    const next = compact
      ? {
          ...row,
          ...(key === "importCandidates"
            ? {
                value: JSON.stringify(row.value).slice(0, 1800),
                valueTruncated: true,
                evidenceText:
                  typeof row.evidenceText === "string"
                    ? row.evidenceText.slice(0, 600)
                    : null,
                visualEvidence: Array.isArray(row.visualEvidence)
                  ? (row.visualEvidence as unknown[])
                      .slice(0, 1)
                      .map((entry) => {
                        const evidence = entry as Record<string, unknown>;
                        return {
                          branch: evidence.branch,
                          sourceFileKind: evidence.sourceFileKind,
                          pageNumber: evidence.pageNumber,
                          confidence: evidence.confidence,
                          regionHint:
                            typeof evidence.regionHint === "string"
                              ? evidence.regionHint.slice(0, 200)
                              : null,
                          uncertaintyNotes: Array.isArray(
                            evidence.uncertaintyNotes,
                          )
                            ? (evidence.uncertaintyNotes as unknown[])
                                .slice(0, 2)
                                .map((note) =>
                                  typeof note === "string"
                                    ? note.slice(0, 100)
                                    : note,
                                )
                            : [],
                        };
                      })
                  : [],
                notes: Array.isArray(row.notes)
                  ? (row.notes as unknown[])
                      .slice(0, 2)
                      .map((note) =>
                        typeof note === "string" ? note.slice(0, 200) : note,
                      )
                  : [],
              }
            : {
                proposedValue:
                  typeof row.proposedValue === "string"
                    ? row.proposedValue.slice(0, 800)
                    : null,
                reason:
                  typeof row.reason === "string"
                    ? row.reason.slice(0, 400)
                    : null,
                sourceSnippet:
                  typeof row.sourceSnippet === "string"
                    ? row.sourceSnippet.slice(0, 500)
                    : null,
              }),
        }
      : row;
    pages[key].push(next);
    update();
    if (fits()) return true;
    pages[key].pop();
    update();
    return false;
  }
  update();
  for (const key of ["importCandidates", "reviewItems"] as const) {
    if (offsets[key] >= rows[key].length) continue;
    if (
      !add(key) &&
      pages.importCandidates.length + pages.reviewItems.length === 0
    ) {
      // First-read rules must never prevent advancing through actual evidence.
      delete data.editingRules;
      if (!add(key)) add(key, true);
    }
  }
  while (true) {
    const addedImport = add("importCandidates");
    const addedReview = add("reviewItems");
    if (!addedImport && !addedReview) break;
  }
  update();
}
