import type {
  ResumeDocumentBundle,
  ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import { isClearlyResumeDateRange } from "../workflow/resume-import-common";

function normalizeEmail(value: string): string | null {
  const trimmed = value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) ? trimmed : null;
}

export function appendLiteralEmails(
  documentBundle: ResumeDocumentBundle,
  drafts: ResumeImportFieldCandidateDraft[],
  headerLines: string[],
) {
  const distinctEmails: string[] = [];
  const seenEmails = new Set<string>();
  // Supplement the model from the contact header only. Project pages and
  // work history can contain a client's email or a reference's phone.
  const emailMatches =
    headerLines.join("\n").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ??
    [];
  for (const rawEmail of emailMatches) {
    const normalized = normalizeEmail(rawEmail);
    if (normalized && !seenEmails.has(normalized.toLowerCase())) {
      seenEmails.add(normalized.toLowerCase());
      distinctEmails.push(normalized);
    }
  }
  const email = distinctEmails[0] ?? null;
  if (email) {
    drafts.push({
      target: { section: "contact", key: "email", recordId: null },
      label: "Email",
      value: email,
      normalizedValue: email,
      valuePreview: email,
      evidenceText: email,
      sourceBlockIds: documentBundle.blocks
        .filter((block) =>
          block.text.toLowerCase().includes(email.toLowerCase()),
        )
        .map((block) => block.id),
      confidence: 0.99,
      notes: [],
      alternatives: [],
    });
  }
  const secondaryEmail = distinctEmails[1] ?? null;
  if (secondaryEmail) {
    drafts.push({
      target: { section: "contact", key: "secondaryEmail", recordId: null },
      label: "Secondary email",
      value: secondaryEmail,
      normalizedValue: secondaryEmail,
      valuePreview: secondaryEmail,
      evidenceText: secondaryEmail,
      sourceBlockIds: documentBundle.blocks
        .filter((block) =>
          block.text.toLowerCase().includes(secondaryEmail.toLowerCase()),
        )
        .map((block) => block.id),
      confidence: 0.95,
      notes: [],
      alternatives: [],
    });
  }
}

export function appendLiteralPhones(
  documentBundle: ResumeDocumentBundle,
  drafts: ResumeImportFieldCandidateDraft[],
  headerLines: string[],
) {
  // Separators inside a phone number must not absorb the next line.
  const distinctPhones: string[] = [];
  const seenPhoneDigits = new Set<string>();
  for (const candidatePhone of headerLines.flatMap(
    (line) =>
      line.match(
        /\(?\+?\d[\d\s().-]{5,}\d\)?(?:\s*(?:ext\.?|x)\s*\d{1,6})?/gi,
      ) ?? [],
  )) {
    const trimmed = candidatePhone.trim();
    if (!trimmed || isClearlyResumeDateRange(trimmed)) {
      continue;
    }
    const digits = trimmed.replace(/\D/gu, "");
    if (digits.length < 7 || seenPhoneDigits.has(digits)) {
      continue;
    }
    seenPhoneDigits.add(digits);
    distinctPhones.push(trimmed);
  }
  const phone = distinctPhones[0] ?? null;
  if (phone) {
    drafts.push({
      target: { section: "contact", key: "phone", recordId: null },
      label: "Phone",
      value: phone,
      normalizedValue: phone,
      valuePreview: phone,
      evidenceText: phone,
      sourceBlockIds: documentBundle.blocks
        .filter((block) => block.text.includes(phone))
        .map((block) => block.id),
      confidence: 0.96,
      notes: [],
      alternatives: [],
    });
  }
  const backupPhone = distinctPhones[1] ?? null;
  if (backupPhone) {
    drafts.push({
      target: { section: "contact", key: "backupPhone", recordId: null },
      label: "Backup phone",
      value: backupPhone,
      normalizedValue: backupPhone,
      valuePreview: backupPhone,
      evidenceText: backupPhone,
      sourceBlockIds: documentBundle.blocks
        .filter((block) => block.text.includes(backupPhone))
        .map((block) => block.id),
      confidence: 0.94,
      notes: [],
      alternatives: [],
    });
  }
}
