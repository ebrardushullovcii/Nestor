import {
  cleanLine,
  extractFirstUrl,
  findSectionBodyLinesByAliases,
  isBulletLine,
  splitLines,
  stripBulletPrefix,
  titleCaseWords,
} from "../utils";
import { isSpokenLanguageResumeChrome } from "../resume-tailoring/resume-skill-grounding";

export function inferCertifications(resumeText: string) {
  const lines = findSectionBodyLinesByAliases(splitLines(resumeText), [
    "CERTIFICATIONS",
    "CERTIFICATES",
  ] as const);
  const certifications: Array<{
    name: string | null;
    issuer: string | null;
    issueDate: string | null;
    expiryDate: string | null;
    credentialUrl: string | null;
  }> = [];
  let index = 0;

  while (index < lines.length) {
    const rawName = stripBulletPrefix(cleanLine(lines[index] ?? ""));
    const yearMatch = rawName.match(
      /^(.*?)\s*(?:\(((?:19|20)\d{2})\)|[,–—-]\s*((?:19|20)\d{2}))\s*$/,
    );
    const datedName = yearMatch?.[1]?.trim() ?? rawName;
    const inlineParts = datedName.split(/\s+[–—]\s+|\s+-\s+/);
    // "Data Analytics - Coursera" names an issuer; "PMP - Project Management
    // Professional" or "... - Associate" spells out the credential itself.
    const inlineIssuer =
      inlineParts.length === 2 &&
      !/\b(?:associate|professional|foundation|advanced|certified|certificate|certification|specialist|practitioner|expert)\b/i.test(
        inlineParts[1] ?? "",
      )
        ? (inlineParts[1] ?? null)
        : null;
    const name = inlineIssuer ? (inlineParts[0] ?? datedName) : datedName;
    if (!name || /^(?:issued|expires?|credential)\b/i.test(name)) {
      index += 1;
      continue;
    }

    const possibleIssuer = cleanLine(lines[index + 1] ?? "");
    const issuer =
      inlineIssuer ??
      (possibleIssuer &&
      !isBulletLine(lines[index + 1] ?? "") &&
      !/\b(?:19|20)\d{2}\b/.test(possibleIssuer) &&
      !yearMatch &&
      (/^(?:issued|awarded|expires?|expiration|credential|https?:\/\/)\b/i.test(
        lines[index + 2] ?? "",
      ) ||
        /^issuer\s*:/i.test(possibleIssuer)) &&
      !/^(?:issued|expires?|credential)\b/i.test(possibleIssuer) &&
      !/^https?:\/\//i.test(possibleIssuer)
        ? possibleIssuer
        : null);
    let cursor = index + (issuer && !inlineIssuer ? 2 : 1);
    let issueDate: string | null = yearMatch?.[2] ?? yearMatch?.[3] ?? null;
    let expiryDate: string | null = null;
    let credentialUrl: string | null = null;

    while (cursor < lines.length) {
      const line = cleanLine(lines[cursor] ?? "");
      const issuedMatch = line.match(/^(?:issued|awarded)\s+(.+)$/i);
      const expiryMatch = line.match(/^(?:expires?|expiration)\s+(.+)$/i);

      if (issuedMatch?.[1]) {
        issueDate = cleanLine(issuedMatch[1]);
        cursor += 1;
        continue;
      }
      if (expiryMatch?.[1]) {
        expiryDate = cleanLine(expiryMatch[1]);
        cursor += 1;
        continue;
      }
      if (/^https?:\/\//i.test(line)) {
        credentialUrl = extractFirstUrl(line, /https?:\/\/[^\s]+/i);
        cursor += 1;
      }
      break;
    }

    certifications.push({
      name,
      issuer,
      issueDate,
      expiryDate,
      credentialUrl,
    });
    index = Math.max(cursor, index + 1);
  }

  return certifications;
}

export function inferSpokenLanguages(resumeText: string) {
  const lines = splitLines(resumeText);
  const entries: Array<{
    language: string | null;
    proficiency: string | null;
    interviewPreference: boolean;
    notes: string | null;
  }> = [];
  const motherTongueMatch = resumeText.match(
    /Mother\s+tongue(?:\(s\))?\s*[:\-–—]\s*([A-Za-z]+)/i,
  );

  if (motherTongueMatch?.[1]) {
    entries.push({
      language: titleCaseWords(motherTongueMatch[1]),
      proficiency: "Native",
      interviewPreference: true,
      notes: null,
    });
  }

  for (const line of lines) {
    const proficiencyMatch = line.match(
      /^([A-Z][A-Z\s]+?)\s+(A1|A2|B1|B2|C1|C2)(?:\s+(A1|A2|B1|B2|C1|C2)){4}$/,
    );

    if (!proficiencyMatch) {
      continue;
    }

    entries.push({
      language: titleCaseWords(proficiencyMatch[1] ?? ""),
      proficiency: proficiencyMatch[2] ?? null,
      interviewPreference: false,
      notes: null,
    });
  }

  const languageSectionLines = findSectionBodyLinesByAliases(lines, [
    "LANGUAGE SKILLS",
    "LANGUAGES",
  ] as const);

  // A resume often lists spoken languages beside skills rather than in a
  // separate section. The explicit proficiency distinguishes them from tools.
  for (const match of resumeText.matchAll(
    /(?:^|[,;|\n])\s*([\p{L}][\p{L} .'-]{0,35})\s*\((native|mother tongue|fluent|bilingual|conversational|[ABC][12])\)/giu,
  )) {
    entries.push({
      language: cleanLine(match[1] ?? ""),
      proficiency: cleanLine(match[2] ?? ""),
      interviewPreference: false,
      notes: null,
    });
  }

  for (const line of languageSectionLines) {
    const match = line.match(
      /^([A-Za-z][A-Za-z .'()-]*?)\s*(?:[:|]|\s+[–—-]\s+)\s*(.+)$/,
    );
    const language = cleanLine(match?.[1] ?? "");
    const proficiency = cleanLine(match?.[2] ?? "");

    if (!language || !proficiency || /^https?:\/\//i.test(line)) {
      continue;
    }

    if (
      /mother\s*tongue/i.test(language) &&
      /^[A-Za-z][A-Za-z .'-]*$/.test(proficiency)
    ) {
      entries.push({
        language: titleCaseWords(proficiency),
        proficiency: "Native",
        interviewPreference: true,
        notes: null,
      });
      continue;
    }

    if (
      isSpokenLanguageResumeChrome(language) ||
      isSpokenLanguageResumeChrome(line)
    ) {
      continue;
    }

    if (
      language.split(/\s+/).length > 4 ||
      language.length > 40 ||
      /^(?:page\b|disclaimer\b|copyright\b)/i.test(language)
    )
      continue;

    entries.push({
      language: titleCaseWords(language),
      proficiency,
      interviewPreference: false,
      notes: null,
    });
  }

  return entries.filter(
    (entry, index) =>
      entry.language &&
      entries.findIndex(
        (candidate) =>
          candidate.language?.toLowerCase() === entry.language?.toLowerCase(),
      ) === index,
  );
}

export function buildProfileExtractionNotes(input: {
  fullName: string | null;
  headline: string | null;
  summary: string | null;
  currentLocation: string | null;
}): string[] {
  const notes: string[] = [];

  if (!input.fullName) {
    notes.push(
      "Review the imported name because the parser could not confidently extract it.",
    );
  }

  if (!input.headline) {
    notes.push(
      "Add a preferred headline if the resume does not expose a clear current role.",
    );
  }

  if (!input.summary) {
    notes.push(
      "Add a short professional summary if the resume does not include one.",
    );
  }

  if (!input.currentLocation) {
    notes.push(
      "Confirm the preferred location because the resume did not expose a clear location line.",
    );
  }

  return notes;
}
