import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";

function cleanLocationCandidate(value: string): string | null {
  const trimmed = value.trim();
  const withoutPrefix = trimmed.replace(/^(?:Address|Location)\s*:\s*/i, "");
  const withoutSuffix = withoutPrefix.replace(/\s*\([^)]*\)\s*$/u, "");
  return withoutSuffix.trim() || null;
}

export function stripHeaderDecorations(value: string): string {
  return value
    .trim()
    .replace(/^#+\s*/, "")
    .replace(/^(?:\*\*|__)(.+?)(?:\*\*|__)$/, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const literalSectionHeadingPattern =
  /^(?:summary|profile|about(?:\s+me)?|(?:technical|core|key|additional)?\s*skills?|work\s+experience|professional\s+experience|experience|internships?|internship\s+experience|education|projects?|certifications?|languages?|work\s+preferences|employment\s+preferences)\s*[:–—-]?$/i;

function isLikelyNameToken(value: string): boolean {
  return /^\p{Lu}[\p{L}\p{M}.'’ʼ-]*$/u.test(value);
}

const nonNamePhrasePattern =
  /\b(software|engineer|developer|designer|manager|director|analyst|consultant|specialist|architect|consulting|technical|mentorship|leadership|performance|productivity|quality|security|platform|platforms|systems|cloud|devops|support|experience|summary|profile|skills|project|projects|work|professional|staff|senior|principal|lead|frontend|backend|full-stack|scale)\b/i;

function trimTrailingContactFragments(value: string): string {
  return (
    cleanLocationCandidate(value.split(/\s*[·|•●;]\s*/)[0] ?? value)
      ?.replace(
        /\s+(?:\(?\+?\d[\d\s().-]{7,}\d\)?|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/\S+|(?:www\.)?(?:linkedin|github)\.com\/\S+)$/i,
        "",
      )
      .trim() ?? ""
  );
}

function extractNameFromHeaderLine(line: string): string | null {
  const cleaned = stripHeaderDecorations(line);
  const tokens = cleaned.split(/\s+/).filter(Boolean);

  for (
    let tokenCount = 2;
    tokenCount <= Math.min(4, tokens.length);
    tokenCount += 1
  ) {
    const candidate = tokens.slice(0, tokenCount).join(" ");
    const remainder = tokens
      .slice(tokenCount)
      .join(" ")
      .trim()
      .replace(/^[|·•●;]\s*/, "");

    if (!candidate || !remainder) {
      continue;
    }

    const isName =
      candidate.length <= 48 &&
      !nonNamePhrasePattern.test(candidate) &&
      candidate.split(/\s+/).every(isLikelyNameToken);

    if (!isName) {
      continue;
    }

    if (
      /^\+?\d/.test(remainder) ||
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(remainder) ||
      /(?:https?:\/\/|(?:www\.)?(?:linkedin|github)\.com\/)/i.test(remainder) ||
      isLikelyLocationValue(trimTrailingContactFragments(remainder))
    ) {
      return candidate;
    }
  }

  return null;
}

function extractLocationFromHeaderLine(
  line: string,
  fullName: string | null,
): string | null {
  let candidate = stripHeaderDecorations(line);

  if (fullName) {
    const escapedName = fullName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    candidate = candidate.replace(
      new RegExp(`^${escapedName}(?:\\s*[|·•●;]\\s*|\\s+)`, "i"),
      "",
    );
  }

  const rawSegments = candidate
    .split(/\s*[|·•●;]\s*/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const labeledSegments = rawSegments.filter((segment) =>
    /^(?:Address|Location)\s*:/i.test(segment),
  );
  const orderedSegments = [
    ...labeledSegments,
    ...rawSegments.filter(
      (segment) => !/^(?:Address|Location)\s*:/i.test(segment),
    ),
  ];

  for (const rawSegment of orderedSegments) {
    if (
      /^(?:Email|Phone|Tel|Mobile|Website|Portfolio|LinkedIn|GitHub|Languages|Frameworks|Tools|Core|Soft Skills)\s*:/i.test(
        rawSegment,
      )
    ) {
      continue;
    }
    const cleanedSegment = cleanLocationCandidate(rawSegment);
    if (
      !cleanedSegment ||
      /[@]|https?:\/\/|\b(?:linkedin|github)\.com\b/i.test(cleanedSegment) ||
      /^\+?\d[\d\s().-]{6,}\d$/.test(cleanedSegment)
    ) {
      continue;
    }
    if (isLikelyLocationValue(cleanedSegment)) {
      return cleanedSegment;
    }
  }

  candidate = trimTrailingContactFragments(candidate);

  if (isLikelyLocationValue(candidate))
    return cleanLocationCandidate(candidate);
  if (
    /^(?:Languages|Frameworks|Tools|Core|Soft Skills|Technical Skills)\s*:/i.test(
      candidate,
    )
  ) {
    return null;
  }
  const match = candidate.match(
    /(\p{Lu}[\p{L}\p{M}.'’ʼ-]+(?:\s+\p{Lu}[\p{L}\p{M}.'’ʼ-]+)*,\s*(?:[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?|\p{L}[\p{L}\p{M}\s.'’ʼ-]+(?:,\s*\p{L}[\p{L}\p{M}\s.'’ʼ-]+)?))$/u,
  );

  return cleanLocationCandidate(match?.[1] ?? candidate);
}

function isLikelyPersonName(value: string): boolean {
  const trimmed = value.trim();

  if (!trimmed || trimmed.length > 48) {
    return false;
  }

  if (/[@\d]|https?:\/\//i.test(trimmed)) {
    return false;
  }

  if (
    /(about me|about|summary|profile|skills|experience|education|language skills|work experience)/i.test(
      trimmed,
    )
  ) {
    return false;
  }

  if (nonNamePhrasePattern.test(trimmed)) {
    return false;
  }

  const parts = trimmed.split(/\s+/).filter(Boolean);
  return (
    parts.length >= 2 && parts.length <= 4 && parts.every(isLikelyNameToken)
  );
}

function isLikelyLocationValue(value: string): boolean {
  const cleaned = cleanLocationCandidate(value);

  if (!cleaned || cleaned.length > 80) {
    return false;
  }

  if (/[@]|https?:\/\//i.test(cleaned)) {
    return false;
  }

  if (/[.!?]/.test(cleaned)) {
    return false;
  }

  if (
    /\b(recently|decided|return|passion|experience|building|driven|improving)\b/i.test(
      cleaned,
    )
  ) {
    return false;
  }

  return (
    /^\p{L}[\p{L}\p{M}\s'’ʼ-]+(?:,\s*\p{L}[\p{L}\p{M}\s'’ʼ-]+){1,2}$/u.test(
      cleaned,
    ) ||
    /^\p{L}[\p{L}\p{M}\s'’ʼ-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/u.test(cleaned)
  );
}

export function readLiteralHeader(
  documentBundle: ResumeDocumentBundle,
  text: string,
) {
  const sortedBlocks = [...documentBundle.blocks].sort(
    (left, right) => left.readingOrder - right.readingOrder,
  );
  const headerBlocks: typeof sortedBlocks = [];
  for (const block of sortedBlocks) {
    const firstNonEmptyLine = block.text
      .split(/\r?\n/)
      .map((line) => stripHeaderDecorations(line))
      .find(Boolean);
    if (
      firstNonEmptyLine &&
      literalSectionHeadingPattern.test(firstNonEmptyLine)
    ) {
      break;
    }
    headerBlocks.push(block);
  }
  const nameBlock = headerBlocks.find((block) =>
    isLikelyPersonName(block.text),
  );
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const firstBlockId = documentBundle.blocks[0]?.id;
  const firstSectionIndex = lines.findIndex((line) =>
    literalSectionHeadingPattern.test(stripHeaderDecorations(line)),
  );
  const headerLines =
    firstSectionIndex >= 0 ? lines.slice(0, firstSectionIndex) : lines;
  const literalName =
    nameBlock?.text ??
    headerLines.map((line) => extractNameFromHeaderLine(line)).find(Boolean) ??
    headerLines
      .map((line) => stripHeaderDecorations(line))
      .find((line) => isLikelyPersonName(line)) ??
    null;
  const inlineLocation =
    headerLines
      .map((line) => extractLocationFromHeaderLine(line, literalName))
      .find((line) => line && isLikelyLocationValue(line)) ?? null;
  const locationLine =
    inlineLocation ??
    lines.find(
      (line) =>
        /^(?:Address|Location)\s*:/i.test(line) && isLikelyLocationValue(line),
    ) ??
    headerLines.find((line) => isLikelyLocationValue(line)) ??
    null;

  return {
    literalName,
    nameBlock,
    firstBlockId,
    headerLines,
    headerBlocks,
    lines,
    locationLine,
  };
}

export function appendLiteralName(
  {
    literalName,
    nameBlock,
    firstBlockId,
  }: ReturnType<typeof readLiteralHeader>,
  drafts: ResumeImportFieldCandidateDraft[],
) {
  if (literalName) {
    const normalizedName = literalName.trim();
    drafts.push({
      target: { section: "identity", key: "fullName", recordId: null },
      label: "Full name",
      value: normalizedName,
      normalizedValue: normalizedName,
      valuePreview: normalizedName,
      evidenceText:
        normalizedName.length > 400
          ? `${normalizedName.slice(0, 400)}...`
          : normalizedName,
      sourceBlockIds: nameBlock
        ? [nameBlock.id]
        : firstBlockId
          ? [firstBlockId]
          : [],
      confidence: 0.99,
      notes: [],
      alternatives: [],
    });
  }
}

export function appendLiteralLocation(
  documentBundle: ResumeDocumentBundle,
  drafts: ResumeImportFieldCandidateDraft[],
  locationLine: string | null,
) {
  if (locationLine) {
    const normalizedLocation = cleanLocationCandidate(locationLine);

    if (normalizedLocation) {
      drafts.push({
        target: { section: "location", key: "currentLocation", recordId: null },
        label: "Current location",
        value: normalizedLocation,
        normalizedValue: normalizedLocation,
        valuePreview: normalizedLocation,
        evidenceText: normalizedLocation,
        sourceBlockIds: documentBundle.blocks
          .filter((block) => block.text.includes(locationLine))
          .map((block) => block.id),
        confidence: 0.88,
        notes: [],
        alternatives: [],
      });
    }
  }
}
