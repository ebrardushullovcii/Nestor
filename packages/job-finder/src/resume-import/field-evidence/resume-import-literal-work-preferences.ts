import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import { stripHeaderDecorations } from "./resume-import-literal-header";
import { normalizeImportCurrency } from "../workflow/resume-import-common";

function extractHeaderWorkModes(documentBundle: ResumeDocumentBundle): {
  modes: Array<"remote" | "hybrid" | "onsite" | "flexible">;
  evidenceLines: string[];
  sourceBlockIds: string[];
} {
  const sectionHeadingPattern =
    /^(?:summary|profile|experience|work experience|employment|education|skills|projects?|certifications?|languages?)\s*:?$/i;
  const headerBlocks = [...documentBundle.blocks].sort(
    (left, right) => left.readingOrder - right.readingOrder,
  );
  const modes: Array<"remote" | "hybrid" | "onsite" | "flexible"> = [];
  const evidenceLines: string[] = [];
  const sourceBlockIds: string[] = [];
  let reachedBody = false;
  for (const block of headerBlocks) {
    for (const rawLine of block.text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (sectionHeadingPattern.test(line)) {
        reachedBody = true;
        break;
      }
      if (isNegatedHeaderWorkMode(line)) continue;
      const matched = readHeaderWorkModes(line);
      if (matched.length > 0) {
        modes.push(...matched);
        evidenceLines.push(line);
        sourceBlockIds.push(block.id);
      }
    }
    if (reachedBody) break;
  }
  return {
    modes: [...new Set(modes)],
    evidenceLines: [...new Set(evidenceLines)],
    sourceBlockIds: [...new Set(sourceBlockIds)],
  };
}

export function appendHeaderWorkModes(
  documentBundle: ResumeDocumentBundle,
  drafts: ResumeImportFieldCandidateDraft[],
) {
  const headerWorkMode = extractHeaderWorkModes(documentBundle);
  if (headerWorkMode.modes.length > 0) {
    drafts.push({
      target: {
        section: "search_preferences",
        key: "workModes",
        recordId: null,
      },
      label: "Work mode",
      value: headerWorkMode.modes,
      normalizedValue: headerWorkMode.modes,
      valuePreview: headerWorkMode.modes.join(", "),
      evidenceText: headerWorkMode.evidenceLines.join(" "),
      sourceBlockIds: headerWorkMode.sourceBlockIds,
      confidence: 0.99,
      notes: ["explicit_header_work_mode"],
      alternatives: [],
    });
  }
}

type WorkPreferenceSection = { inPreferences: boolean; inHeader: boolean };

export function appendWorkPreferences(
  documentBundle: ResumeDocumentBundle,
  drafts: ResumeImportFieldCandidateDraft[],
) {
  // Preferences are explicit statements, never inferred from hours or pay
  // mentioned in the person's employment history.
  const section: WorkPreferenceSection = {
    inPreferences: false,
    inHeader: true,
  };
  for (const block of [...documentBundle.blocks].sort(
    (a, b) => a.readingOrder - b.readingOrder,
  )) {
    for (const rawLine of block.text.split(/\r?\n/)) {
      const line = stripHeaderDecorations(rawLine);
      if (/^(?:work|employment) preferences\s*:?$/i.test(line)) {
        section.inPreferences = true;
        continue;
      }
      if (
        /^(?:experience|work experience|professional experience|internships?|internship experience|education|skills|technical skills|projects?|certifications?|languages?|activities|references|objective|summary)\s*:?$/i.test(
          line,
        )
      ) {
        section.inPreferences = false;
        section.inHeader = false;
      }
      appendPreferenceWorkModes(line, block.id, section, drafts);
      appendEmploymentType(line, block.id, section, drafts);
      appendPayPreference(line, block.id, section, drafts);
    }
  }
}

function appendPreferenceWorkModes(
  line: string,
  blockId: string,
  section: WorkPreferenceSection,
  drafts: ResumeImportFieldCandidateDraft[],
) {
  if (section.inPreferences) {
    const workModeLine = line.replace(
      /^(?:work mode|work arrangement|location preference)\s*:\s*/i,
      "",
    );
    if (
      /^(?:(?:remote|hybrid|on[- ]?site|flexible)(?:\s*(?:,|\/|\bor\b|\band\b)\s*(?:remote|hybrid|on[- ]?site|flexible))*)(?:\s+only)?$/i.test(
        workModeLine,
      )
    ) {
      const modes: string[] = [];
      if (/\bremote\b/i.test(workModeLine)) modes.push("remote");
      if (/\bhybrid\b/i.test(workModeLine)) modes.push("hybrid");
      if (/\bon[- ]?site\b/i.test(workModeLine)) modes.push("onsite");
      if (/\bflexible\b/i.test(workModeLine)) modes.push("flexible");
      if (modes.length > 0) {
        drafts.push({
          target: {
            section: "search_preferences",
            key: "workModes",
            recordId: null,
          },
          label: "Work modes",
          value: modes,
          normalizedValue: modes,
          valuePreview: modes.join(", "),
          evidenceText: line,
          sourceBlockIds: [blockId],
          confidence: 0.97,
          notes: [],
          alternatives: [],
        });
      }
    }
  }
}

function appendEmploymentType(
  line: string,
  blockId: string,
  section: WorkPreferenceSection,
  drafts: ResumeImportFieldCandidateDraft[],
) {
  const hours = line.match(
    /^(?:(?:hours|employment type|work preference)\s*:\s*)?(full[- ]time|part[- ]time)$/i,
  );
  if (hours && (section.inPreferences || section.inHeader || /:/.test(line))) {
    const value = [/^full/i.test(hours[1] ?? "") ? "Full-time" : "Part-time"];
    drafts.push({
      target: {
        section: "search_preferences",
        key: "employmentTypes",
        recordId: null,
      },
      label: "Employment type",
      value,
      normalizedValue: value,
      valuePreview: value.join(", "),
      evidenceText: line,
      sourceBlockIds: [blockId],
      confidence: 0.97,
      notes: [],
      alternatives: [],
    });
  }
}

function appendPayPreference(
  line: string,
  blockId: string,
  section: WorkPreferenceSection,
  drafts: ResumeImportFieldCandidateDraft[],
) {
  const salary =
    line.match(
      /^(?:(?:annual (?:pay|salary)|salary|pay)\s*:\s*)?([A-Z]{3}|[€£$])\s*([\d,]+)\s+(?:minimum|min)(?:\s+(?:annually|per year|annual))?$/i,
    ) ??
    line.match(
      /^minimum(?: salary| pay)?\s*:\s*(?:([A-Z]{3}|[€£$])\s*([\d,]+)|([\d,]+)\s*([A-Z]{3}|[€£]))(?:\s+(?:annually|per year|annual))?$/i,
    );
  if (
    salary &&
    (section.inPreferences ||
      section.inHeader ||
      /annual|salary|pay|per year/i.test(line))
  ) {
    const rawCurrencyToken = (salary[1] ?? salary[4] ?? "").trim();
    const resolvedCurrency = normalizeImportCurrency(rawCurrencyToken);
    const value = {
      minimum: Number((salary[2] ?? salary[3] ?? "").replace(/,/g, "")),
      maximum: null,
      interval: "year",
      currency: resolvedCurrency,
      currencyStatus:
        resolvedCurrency === null ? "needs_clarification" : "explicit",
    };
    drafts.push({
      target: {
        section: "search_preferences",
        key: "compensation",
        recordId: null,
      },
      label: "Pay preference",
      value,
      normalizedValue: value,
      valuePreview: line,
      evidenceText: line,
      sourceBlockIds: [blockId],
      confidence: 0.97,
      notes: [],
      alternatives: [],
    });
    if (value.currency !== null)
      drafts.push({
        target: {
          section: "search_preferences",
          key: "salaryCurrency",
          recordId: null,
        },
        label: "Salary currency",
        value: value.currency,
        normalizedValue: value.currency,
        valuePreview: value.currency,
        evidenceText: line,
        sourceBlockIds: [blockId],
        confidence: 0.97,
        notes: [],
        alternatives: [],
      });
  }
}

function isNegatedHeaderWorkMode(line: string) {
  return (
    /\b(?:not|no|never|without|avoid(?:ing)?|exclude(?:d|s|ing)?|unavailable)\b.{0,30}\b(?:remote|hybrid|on[- ]?site|flexible)\b/i.test(
      line,
    ) ||
    /\b(?:remote|hybrid|on[- ]?site|flexible)\b.{0,30}\b(?:not|never|unavailable|excluded)\b/i.test(
      line,
    )
  );
}

function readHeaderWorkModes(line: string) {
  const matched: Array<"remote" | "hybrid" | "onsite" | "flexible"> = [];
  if (
    /^remote(?:[- ]first)?(?:\b|[,|])/i.test(line) ||
    /[|,]\s*remote(?:[- ]first)?\b/i.test(line) ||
    /\b(?:seeking|open to|prefer(?:red|ring)?|looking for)\s+(?:a\s+)?remote\b/i.test(
      line,
    ) ||
    /\bremote[- ](?:role|work|position|workplace|arrangement)s?\b/i.test(line)
  ) {
    matched.push("remote");
  }
  if (
    /^hybrid(?:\b|[,|])/i.test(line) ||
    /\b(?:seeking|open to|prefer(?:red|ring)?|looking for)\s+(?:a\s+)?hybrid\b/i.test(
      line,
    ) ||
    /\bhybrid[- ](?:role|work|position|workplace|arrangement)s?\b/i.test(line)
  ) {
    matched.push("hybrid");
  }
  if (
    /^on[- ]?site(?:\b|[,|])/i.test(line) ||
    /\b(?:seeking|open to|prefer(?:red|ring)?|looking for)\s+(?:an?\s+)?on[- ]?site\b/i.test(
      line,
    ) ||
    /\bon[- ]?site[- ](?:role|work|position|workplace|arrangement)s?\b/i.test(
      line,
    )
  ) {
    matched.push("onsite");
  }
  if (
    /^flexible$/i.test(line) ||
    /\bflexible[- ](?:work|location|work mode|arrangement|role|position)s?\b/i.test(
      line,
    ) ||
    /\b(?:seeking|open to|prefer(?:red|ring)?|looking for)\s+(?:a\s+)?flexible\s+(?:work|location|arrangement|role|position)/i.test(
      line,
    )
  ) {
    matched.push("flexible");
  }
  return matched;
}
