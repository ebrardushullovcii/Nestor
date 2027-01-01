import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import type { readLiteralHeader } from "./resume-import-literal-header";

function isLinkedInUrl(url: string): boolean {
  return /(?:https?:\/\/)?(?:www\.)?linkedin\.com\//i.test(url);
}

function isGithubUrl(url: string): boolean {
  return /(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(url);
}

function isPortfolioUrl(url: string): boolean {
  return /(?:https?:\/\/)?(?:www\.)?(?:behance\.net|dribbble\.com)\//i.test(
    url,
  );
}

function isPersonalWebsiteUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) {
    return false;
  }

  return !isLinkedInUrl(url) && !isGithubUrl(url) && !isPortfolioUrl(url);
}

export function appendLiteralLinks(
  documentBundle: ResumeDocumentBundle,
  drafts: ResumeImportFieldCandidateDraft[],
  {
    headerLines,
    headerBlocks,
    lines,
  }: Pick<
    ReturnType<typeof readLiteralHeader>,
    "headerLines" | "headerBlocks" | "lines"
  >,
) {
  const urlMatches = readContactLinks({ headerLines, headerBlocks, lines });
  const urlTargets: Array<{
    key: ResumeImportFieldCandidateDraft["target"]["key"];
    label: string;
    matches: (url: string) => boolean;
  }> = [
    { key: "linkedinUrl", label: "LinkedIn URL", matches: isLinkedInUrl },
    { key: "githubUrl", label: "GitHub URL", matches: isGithubUrl },
    { key: "portfolioUrl", label: "Portfolio URL", matches: isPortfolioUrl },
    {
      key: "personalWebsiteUrl",
      label: "Personal website",
      matches: isPersonalWebsiteUrl,
    },
  ];
  const usedUrls = new Set<string>();

  for (const target of urlTargets) {
    const match = urlMatches.find(
      (entry) =>
        !usedUrls.has(entry.url) &&
        (target.matches(entry.url) ||
          (target.key === "portfolioUrl" && entry.portfolio)),
    );
    if (!match) continue;

    const { url, raw } = match;
    usedUrls.add(url);

    drafts.push({
      target: { section: "contact", key: target.key, recordId: null },
      label: target.label,
      value: url,
      normalizedValue: url,
      valuePreview: url,
      evidenceText: raw,
      sourceBlockIds: documentBundle.blocks
        .filter((block) => block.text.includes(raw))
        .map((block) => block.id),
      confidence: 0.95,
      notes: [],
      alternatives: [],
    });
  }
}

type ContactLink = { raw: string; url: string; portfolio: boolean };

function readContactLinks({
  headerLines,
  headerBlocks,
  lines,
}: Pick<
  ReturnType<typeof readLiteralHeader>,
  "headerLines" | "headerBlocks" | "lines"
>) {
  // Keep the source spelling for evidence. A bare domain is a fallback
  // only when it occupies a contact field in the resume header.
  const labeled: ContactLink[] = [];
  const bare: ContactLink[] = [];
  for (const [index, line] of headerLines.entries()) {
    const fields = line.split(/[|·•●;]/u);
    readContactLinkFields(
      fields,
      { line, index, headerLines, headerBlocks },
      labeled,
      bare,
    );
  }
  const qualifiedLinks = (lines: string[]): ContactLink[] =>
    (lines.join("\n").match(/https?:\/\/[^\s)|·•●;]+/gi) ?? []).map((url) => ({
      raw: url,
      url,
      portfolio: false,
    }));
  return [
    ...labeled,
    ...qualifiedLinks(headerLines),
    ...bare,
    ...qualifiedLinks(lines.slice(headerLines.length)),
  ];
}

function isContactLine(line: string) {
  return /https?:\/\/|(?:web(?:site)?|portfolio)\s*:|\b(?:linkedin|github)\.com\/|\S+@\S+\.\S+|\+?\d[\d\s().-]{6,}\d/iu.test(
    line,
  );
}

function readContactLinkFields(
  fields: string[],
  context: {
    line: string;
    index: number;
    headerLines: string[];
    headerBlocks: ResumeDocumentBundle["blocks"];
  },
  labeled: ContactLink[],
  bare: ContactLink[],
) {
  for (const field of fields) {
    const match =
      /^(?:(web(?:site)?|portfolio|linkedin|github)\s*:\s*)?((?:https?:\/\/)?(?:[\p{L}\d-]+\.)+\p{L}{2,}(?:[/?#]\S*)?)$/iu.exec(
        field.trim(),
      );
    const raw = match?.[2];
    if (!raw) continue;
    const qualified = /^https?:\/\//iu.test(raw);
    const url = qualified ? raw : "https://" + raw;
    // .js is a file extension, including in standalone framework names.
    const parsed = URL.parse(url);
    if (!parsed || (!qualified && parsed.hostname.endsWith(".js"))) continue;
    const label = match[1]?.toLowerCase();
    if (label) {
      if (label === "linkedin" && !isLinkedInUrl(url)) continue;
      if (label === "github" && !isGithubUrl(url)) continue;
      labeled.push({ raw, url, portfolio: label === "portfolio" });
      continue;
    }
    if (qualified) continue;
    if (isBareContactField(context, parsed, fields))
      bare.push({ raw, url, portfolio: false });
  }
}

function isBareContactField(
  {
    line,
    index,
    headerLines,
    headerBlocks,
  }: {
    line: string;
    index: number;
    headerLines: string[];
    headerBlocks: ResumeDocumentBundle["blocks"];
  },
  parsed: URL,
  fields: string[],
) {
  return (
    isContactLine(line) ||
    parsed.hostname.startsWith("www.") ||
    (fields.length === 1 &&
      (isContactLine(headerLines[index - 1] ?? "") ||
        isContactLine(headerLines[index + 1] ?? "") ||
        headerBlocks.some(
          (block) => block.kind === "contact" && block.text.trim() === line,
        )))
  );
}
