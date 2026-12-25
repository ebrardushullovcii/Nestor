import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ApplicationDocumentListResultSchema,
  ApplicationDocumentRevisionSchema,
  resolveProofBankProvenance,
  type ApplicationDocumentKind,
  type ApplicationDocumentQuestionLineage,
  type ApplicationDocumentRevision,
  type ApplicationQuestionRecord,
  type ApplicationRecord,
  type CandidateProfile,
  type JobCoverLetter,
  type JobDetail,
  type ListApplicationDocumentsInput,
  type SavedJob,
} from "@nestor/contracts";
import type { CandidateAssetLibrary } from "./candidate-asset-library";

interface ApplicationDocumentIndex {
  version: 1;
  revisions: ApplicationDocumentRevision[];
}

export interface ApplicationDocumentGrounding {
  profile: CandidateProfile;
  job: SavedJob;
  /** Only the record's identity is kept with the document. */
  applicationRecord: Pick<ApplicationRecord, "id" | "jobId">;
  question: ApplicationQuestionRecord | null;
}

/** The posting facts a job's own letter is stored and ranked against. */
export type JobCoverLetterJob = Pick<
  SavedJob,
  | "id"
  | "sourceJobId"
  | "canonicalUrl"
  | "title"
  | "company"
  | "description"
  | "summary"
  | "keySkills"
  | "responsibilities"
  | "minimumQualifications"
  | "preferredQualifications"
>;

/**
 * A saved job as its letter is stored, with the same identity Apply and
 * Applications give it (`toResumeJob`), so every letter for the job shares
 * one lineage.
 */
export function jobCoverLetterJob(job: JobDetail): JobCoverLetterJob {
  const id = String(job.id);
  return {
    id,
    sourceJobId: id,
    canonicalUrl: job.url,
    title: job.title,
    company: job.company,
    description: job.description || job.summary || job.title,
    summary: job.summary,
    keySkills: job.facts.keySkills,
    responsibilities: job.facts.responsibilities,
    minimumQualifications: job.facts.minimumQualifications,
    preferredQualifications: job.facts.preferredQualifications,
  };
}

function toJobCoverLetter(document: ApplicationDocumentRevision): JobCoverLetter {
  return {
    text: document.content,
    savedAt: document.approvedAt ?? document.updatedAt,
    authorship: document.authorship,
    revision: document.revision,
  };
}

/** Why a draft that finished after the person saved their own letter was dropped. */
export const JOB_COVER_LETTER_EDIT_KEPT =
  "You saved your own cover letter while the draft was being written, so your letter was kept and the draft was not saved.";

/** Latest first; revision breaks a tie within one document. */
function byApprovedAtDescending(
  left: ApplicationDocumentRevision,
  right: ApplicationDocumentRevision,
) {
  return (
    (right.approvedAt ?? "").localeCompare(left.approvedAt ?? "") ||
    right.revision - left.revision
  );
}

function fileNameSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
}

/** "cover-letter-cedar-compass-operations-coordinator-v3.txt" */
function approvedDocumentFileName(document: ApplicationDocumentRevision) {
  const kind =
    document.kind === "cover_letter" ? "cover-letter" : "application-answer";
  const parts = [
    kind,
    fileNameSegment(document.job.company),
    fileNameSegment(document.job.title),
    `v${document.revision}`,
  ].filter(Boolean);
  return `${parts.join("-")}.txt`;
}

export class ApplicationDocumentLibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApplicationDocumentLibraryError";
  }
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** A null record is the job's own letter, saved before any application. */
function documentJob(
  job: Pick<
    SavedJob,
    "id" | "sourceJobId" | "canonicalUrl" | "title" | "company" | "description"
  >,
  applicationRecord: ApplicationDocumentGrounding["applicationRecord"] | null,
): ApplicationDocumentRevision["job"] {
  if (applicationRecord && applicationRecord.jobId !== job.id) {
    throw new ApplicationDocumentLibraryError(
      "The application record does not belong to the selected job.",
    );
  }
  return {
    jobId: job.id,
    applicationRecordId: applicationRecord?.id ?? null,
    sourceJobId: job.sourceJobId,
    canonicalUrl: job.canonicalUrl,
    title: job.title,
    company: job.company,
    jobDigest: digest({
      id: job.id,
      sourceJobId: job.sourceJobId,
      canonicalUrl: job.canonicalUrl,
      title: job.title,
      company: job.company,
      description: job.description,
    }),
  };
}

function parseIndex(value: unknown): ApplicationDocumentIndex {
  if (!value || typeof value !== "object") {
    throw new ApplicationDocumentLibraryError(
      "The application document index is invalid.",
    );
  }
  const candidate = value as { version?: unknown; revisions?: unknown };
  if (candidate.version !== 1 || !Array.isArray(candidate.revisions)) {
    throw new ApplicationDocumentLibraryError(
      "The application document index is invalid.",
    );
  }
  return {
    version: 1,
    revisions: candidate.revisions.map((revision) =>
      ApplicationDocumentRevisionSchema.parse(revision),
    ),
  };
}

function clipEvidenceField(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

function collectGroundedEvidence(profile: CandidateProfile) {
  const evidence: ApplicationDocumentRevision["evidence"] = [];
  const summary =
    profile.professionalSummary.fullSummary ??
    profile.professionalSummary.shortValueProposition ??
    profile.summary;
  if (summary?.trim()) {
    evidence.push({
      id: "profile.summary",
      source: "profile_summary",
      label: "Approved profile summary",
      text: clipEvidenceField(summary, 20_000),
    });
  }

  for (const { entry, provenance } of resolveProofBankProvenance(profile)) {
    const text = [entry.claim, entry.heroMetric, entry.supportingContext]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" ");
    if (!text) continue;
    evidence.push({
      id: `proof.${entry.id}`,
      source: "proof_bank",
      label: clipEvidenceField(
        provenance.attribution === "unattributed"
          ? `${entry.title} (unattributed — no employer or project linked)`
          : `${entry.title} (${provenance.label})`,
        240,
      ),
      text: clipEvidenceField(text, 20_000),
    });
  }

  for (const experience of profile.experiences) {
    const text = [experience.summary, ...experience.achievements]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" ");
    if (!text) continue;
    evidence.push({
      id: `experience.${experience.id}`,
      source: "experience",
      label: clipEvidenceField(
        [experience.title, experience.companyName]
          .filter((value): value is string => Boolean(value?.trim()))
          .join(" at ") || "Approved experience",
        240,
      ),
      text: clipEvidenceField(text, 20_000),
    });
  }

  for (const project of profile.projects) {
    const text = [project.summary, project.outcome]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" ");
    if (!text) continue;
    evidence.push({
      id: `project.${project.id}`,
      source: "project",
      label: clipEvidenceField(project.name, 240),
      text: clipEvidenceField(text, 20_000),
    });
  }

  if (evidence.length === 0 && profile.skills.length > 0) {
    evidence.push({
      id: "profile.skills",
      source: "skill",
      label: "Approved profile skills",
      text: clipEvidenceField(profile.skills.join(", "), 20_000),
    });
  }

  if (evidence.length === 0) {
    throw new ApplicationDocumentLibraryError(
      "Add an approved profile summary, experience, project, proof, or skill before generating a document.",
    );
  }
  return evidence;
}

const relevanceStopWords = new Set([
  "and",
  "are",
  "for",
  "from",
  "have",
  "role",
  "that",
  "the",
  "this",
  "with",
  "your",
]);

function tokenize(value: string) {
  return new Set(
    value
      .toLowerCase()
      .match(/[a-z0-9+#.]{3,}/g)
      ?.filter((token) => !relevanceStopWords.has(token)) ?? [],
  );
}

function selectRelevantEvidence(input: {
  evidence: ApplicationDocumentRevision["evidence"];
  job: JobCoverLetterJob;
  question: ApplicationQuestionRecord | null;
  maxEntries: number;
}) {
  const targetTokens = tokenize(
    [
      input.job.title,
      input.job.summary,
      input.job.description,
      ...input.job.keySkills,
      ...input.job.responsibilities,
      ...input.job.minimumQualifications,
      ...input.job.preferredQualifications,
      input.question?.prompt,
    ]
      .filter((value): value is string => Boolean(value))
      .join(" "),
  );
  const deduplicated = input.evidence.filter((entry, index, all) => {
    const normalized = entry.text.toLowerCase().replace(/\W+/g, " ").trim();
    return (
      all.findIndex(
        (candidate) =>
          candidate.text.toLowerCase().replace(/\W+/g, " ").trim() ===
          normalized,
      ) === index
    );
  });
  const ranked = deduplicated
    .map((entry, index) => ({
      entry,
      index,
      score: [...tokenize(`${entry.label} ${entry.text}`)].reduce(
        (total, token) => total + (targetTokens.has(token) ? 1 : 0),
        0,
      ),
    }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        Number(right.entry.source === "profile_summary") -
          Number(left.entry.source === "profile_summary") ||
        left.index - right.index,
    );
  const summary = ranked.find(
    ({ entry }) => entry.source === "profile_summary",
  );
  const remainingLimit = Math.max(
    0,
    input.maxEntries - (summary ? 1 : 0),
  );
  return [
    ...(summary ? [summary.entry] : []),
    ...ranked
      .filter(({ entry }) => entry.id !== summary?.entry.id)
      .slice(0, remainingLimit)
      .map(({ entry }) => entry),
  ];
}

function normalizeSentence(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return /[.!?]$/.test(normalized) ? normalized : `${normalized}.`;
}

function splitSentences(value: string) {
  return (
    value
      .replace(/\s+/g, " ")
      .trim()
      .match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? []
  ).map(normalizeSentence);
}

const firstPersonVerbForms = new Map<string, string>([
  ["built", "built"],
  ["builds", "build"],
  ["created", "created"],
  ["creates", "create"],
  ["delivered", "delivered"],
  ["delivers", "deliver"],
  ["designed", "designed"],
  ["designs", "design"],
  ["developed", "developed"],
  ["develops", "develop"],
  ["drove", "drove"],
  ["drives", "drive"],
  ["implemented", "implemented"],
  ["implements", "implement"],
  ["led", "led"],
  ["leads", "lead"],
  ["maintained", "maintained"],
  ["maintains", "maintain"],
  ["managed", "managed"],
  ["manages", "manage"],
  ["owned", "owned"],
  ["owns", "own"],
  ["supported", "supported"],
  ["supports", "support"],
  ["worked", "worked"],
  ["works", "work"],
]);

function renderInFirstPerson(value: string) {
  if (/^(?:I|I'm|I've|My)\b/i.test(value)) return value;
  const match = value.match(/^([A-Za-z]+)(\b.*)$/);
  if (!match) return value;
  const verb = firstPersonVerbForms.get(match[1]!.toLowerCase());
  if (!verb) return value;
  return normalizeSentence(`I ${verb}${match[2]}`);
}

const sentenceSimilarityStopWords = new Set([
  "across",
  "and",
  "for",
  "from",
  "into",
  "the",
  "their",
  "this",
  "with",
]);

function sentenceTokens(value: string) {
  return new Set(
    (value.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((token) => !sentenceSimilarityStopWords.has(token))
      .map((token) =>
        token.length > 4 && token.endsWith("s") ? token.slice(0, -1) : token,
      ),
  );
}

function isSubstantiallyDuplicate(left: string, right: string) {
  const leftTokens = sentenceTokens(left);
  const rightTokens = sentenceTokens(right);
  const smallerSize = Math.min(leftTokens.size, rightTokens.size);
  if (smallerSize === 0) return false;
  const shared = [...leftTokens].filter((token) =>
    rightTokens.has(token),
  ).length;
  return shared / smallerSize >= 0.72;
}

function composeGroundedSentences(
  evidence: ApplicationDocumentRevision["evidence"],
  limit: number,
) {
  const sentences: string[] = [];
  for (const entry of evidence) {
    for (const rawSentence of splitSentences(entry.text)) {
      const sentence = renderInFirstPerson(rawSentence);
      const duplicateIndex = sentences.findIndex((candidate) =>
        isSubstantiallyDuplicate(candidate, sentence),
      );
      if (duplicateIndex < 0) {
        sentences.push(sentence);
        continue;
      }
      if (
        sentenceTokens(sentence).size >
        sentenceTokens(sentences[duplicateIndex]!).size
      ) {
        sentences[duplicateIndex] = sentence;
      }
    }
  }
  return sentences.slice(0, limit);
}

function renderDocument(input: {
  kind: ApplicationDocumentKind;
  profile: CandidateProfile;
  job: SavedJob;
  question: ApplicationQuestionRecord | null;
  evidence: ApplicationDocumentRevision["evidence"];
}) {
  const groundedSentences = composeGroundedSentences(
    input.evidence,
    input.kind === "short_response" ? 3 : 4,
  );
  if (input.kind === "short_response") {
    return groundedSentences.join(" ");
  }
  return [
    "Dear Hiring Team,",
    "",
    `I am applying for the ${input.job.title} role at ${input.job.company}.`,
    "",
    groundedSentences.join(" "),
    "",
    "Thank you for your consideration.",
    "",
    input.profile.fullName,
  ].join("\n");
}

function safeFileSegment(value: string) {
  return value
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class ApplicationDocumentLibrary {
  private cachedIndex: { key: string; index: ApplicationDocumentIndex } | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly rootDirectory: string,
    private readonly candidateAssets: CandidateAssetLibrary,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(input: ListApplicationDocumentsInput) {
    const index = await this.readIndex();
    const latestById = new Map<string, ApplicationDocumentRevision>();
    const approvedById = new Map<string, ApplicationDocumentRevision>();
    for (const revision of index.revisions) {
      if (
        revision.job.jobId !== input.jobId ||
        revision.job.applicationRecordId !== input.applicationRecordId
      ) {
        continue;
      }
      if (revision.approvedAt !== null && revision.status !== "proposed") {
        const approved = approvedById.get(revision.id);
        if (!approved || approved.revision < revision.revision)
          approvedById.set(revision.id, revision);
      }
      const current = latestById.get(revision.id);
      if (!current || current.revision < revision.revision) {
        latestById.set(revision.id, revision);
      }
    }
    return ApplicationDocumentListResultSchema.parse({
      approvedRevisions: [...approvedById.values()].filter(
        (approved) =>
          (latestById.get(approved.id)?.revision ?? 0) > approved.revision,
      ),
      documents: [...latestById.values()].sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt),
      ),
    });
  }

  /**
   * The letter the next fill or send of this application puts on the form.
   * The person's own words win over any draft: whichever they saved last,
   * an edit for this application or the job's letter in Shortlisted. With no
   * edit of theirs, this application's draft comes first, then the job's
   * draft from Shortlisted, then the latest letter approved for another
   * application of the same job. Null means Apply writes one.
   */
  async getLatestApprovedCoverLetter(
    jobId: string,
    applicationRecordId?: string,
  ) {
    const approved = this.approvedCoverLetters(await this.readIndex(), jobId);
    const own =
      applicationRecordId === undefined
        ? undefined
        : approved.find(
            (document) =>
              document.job.applicationRecordId === applicationRecordId,
          );
    const jobLetter = approved.find(
      (document) => document.job.applicationRecordId === null,
    );
    // Each is its document's latest approved revision, so a later draft the
    // person asked for in the same place still replaces their earlier edit.
    // The sort is stable: on an exact tie the application's own edit wins.
    const [latestEdit] = [own, jobLetter]
      .filter(
        (document): document is ApplicationDocumentRevision =>
          document?.authorship === "user_edited",
      )
      .sort((left, right) =>
        (right.approvedAt ?? "").localeCompare(left.approvedAt ?? ""),
      );
    return structuredClone(latestEdit ?? own ?? jobLetter ?? approved[0] ?? null);
  }

  /** The job's own letter from Shortlisted: its latest saved revision. */
  async getJobCoverLetter(jobId: string): Promise<JobCoverLetter | null> {
    const latest = this.approvedCoverLetters(
      await this.readIndex(),
      jobId,
    ).find((document) => document.job.applicationRecordId === null);
    return latest ? toJobCoverLetter(latest) : null;
  }

  /**
   * Saves the person's exact words as the job's own letter, before any
   * application exists. No profile-based generation runs here.
   */
  saveJobCoverLetter(input: {
    job: JobCoverLetterJob;
    text: string;
  }): Promise<JobCoverLetter> {
    const content = input.text.trim();
    return this.storeJobCoverLetter(input.job, content, "user_edited", [
      {
        id: `user_edit.${digest(content)}`,
        source: "user_edit",
        label: "Your edit in Shortlisted",
        text: "You saved this wording for this job.",
      },
    ]);
  }

  /**
   * Has Job Finder write the job's own letter and keeps it as the letter
   * Apply uses. `write` is the same writer Apply's letters come from; the
   * profile evidence stored with the draft is read before it runs, so a
   * profile with nothing to write from costs no model call.
   */
  async draftJobCoverLetter(input: {
    job: JobCoverLetterJob;
    profile: CandidateProfile;
    write: () => Promise<
      { ok: true; text: string } | { ok: false; reason: string }
    >;
  }): Promise<
    { ok: true; letter: JobCoverLetter } | { ok: false; reason: string }
  > {
    const evidence = selectRelevantEvidence({
      evidence: collectGroundedEvidence(input.profile),
      job: input.job,
      question: null,
      maxEntries: 8,
    });
    // The letter as it stood when writing began. Writing takes a while, and
    // the person may save their own words meanwhile; the draft never saw
    // them, so it must not replace them.
    const startedAfterRevision = await this.runExclusive(
      async () =>
        this.latestJobCoverLetter(await this.readIndex(), input.job.id)
          ?.revision ?? 0,
    );
    const written = await input.write();
    if (!written.ok) return written;
    const letter = await this.storeJobCoverLetter(
      input.job,
      written.text.trim(),
      "system_grounded",
      evidence,
      startedAfterRevision,
    );
    return letter
      ? { ok: true, letter }
      : { ok: false, reason: JOB_COVER_LETTER_EDIT_KEPT };
  }

  private approvedCoverLetters(
    index: ApplicationDocumentIndex,
    jobId: string,
  ) {
    return index.revisions
      .filter(
        (document) =>
          document.kind === "cover_letter" &&
          document.job.jobId === jobId &&
          document.status !== "proposed" &&
          document.approvedAt !== null,
      )
      .sort(byApprovedAtDescending);
  }

  /** The latest revision of the job's own letter, saved or not. */
  private latestJobCoverLetter(index: ApplicationDocumentIndex, jobId: string) {
    return index.revisions.findLast(
      (entry) =>
        entry.kind === "cover_letter" &&
        entry.job.jobId === jobId &&
        entry.job.applicationRecordId === null,
    );
  }

  /**
   * One document per job holds its own letter; each save is a revision.
   * Given the revision a draft started from, a later edit of the person's
   * stays the letter and nothing is stored (null).
   */
  private storeJobCoverLetter(
    job: JobCoverLetterJob,
    content: string,
    authorship: ApplicationDocumentRevision["authorship"],
    evidence: ApplicationDocumentRevision["evidence"],
  ): Promise<JobCoverLetter>;
  private storeJobCoverLetter(
    job: JobCoverLetterJob,
    content: string,
    authorship: ApplicationDocumentRevision["authorship"],
    evidence: ApplicationDocumentRevision["evidence"],
    startedAfterRevision: number,
  ): Promise<JobCoverLetter | null>;
  private storeJobCoverLetter(
    job: JobCoverLetterJob,
    content: string,
    authorship: ApplicationDocumentRevision["authorship"],
    evidence: ApplicationDocumentRevision["evidence"],
    startedAfterRevision?: number,
  ): Promise<JobCoverLetter | null> {
    return this.runExclusive(async () => {
      const lineage = documentJob(job, null);
      const index = await this.readIndex();
      const previous = this.latestJobCoverLetter(index, lineage.jobId);
      if (
        startedAfterRevision !== undefined &&
        previous &&
        previous.revision > startedAfterRevision &&
        previous.authorship === "user_edited"
      ) {
        return null;
      }
      const timestamp = this.now().toISOString();
      const document = ApplicationDocumentRevisionSchema.parse({
        id: previous?.id ?? `application_document_${randomUUID()}`,
        revision: (previous?.revision ?? 0) + 1,
        kind: "cover_letter",
        status: "proposed",
        createdAt: previous?.createdAt ?? timestamp,
        updatedAt: timestamp,
        job: lineage,
        question: null,
        content,
        evidence,
        evidenceDigest: digest(evidence),
        authorship,
      });
      index.revisions.push(document);
      return toJobCoverLetter(await this.storeApproved(index, document));
    });
  }

  propose(input: {
    kind: ApplicationDocumentKind;
    documentId?: string;
    /** Capture an attached or unchecked draft once without overwriting edits. */
    createDocumentId?: string;
    reviewReason?: string | null;
    expectedRevision?: number;
    grounding: ApplicationDocumentGrounding;
    /**
     * Text the model wrote from the same profile and posting. When absent the
     * draft is assembled from the selected evidence, as before.
     */
    writtenContent?: string | null;
  }): Promise<ApplicationDocumentRevision> {
    return this.runExclusive(async () => {
      const index = await this.readIndex();
      const documentId =
        input.documentId ??
        input.createDocumentId ??
        `application_document_${randomUUID()}`;
      const latest = index.revisions
        .filter((revision) => revision.id === documentId)
        .sort((left, right) => right.revision - left.revision)[0];
      if (input.createDocumentId && latest) {
        if (
          latest.job.jobId !== input.grounding.job.id ||
          latest.job.applicationRecordId !==
            input.grounding.applicationRecord.id
        ) {
          throw new ApplicationDocumentLibraryError(
            "This document belongs to another application.",
          );
        }
        return structuredClone(latest);
      }
      if (input.documentId) {
        if (!latest || latest.revision !== input.expectedRevision) {
          throw new ApplicationDocumentLibraryError(
            "This document changed after it was opened. Reload before revising it.",
          );
        }
      } else if (latest) {
        throw new ApplicationDocumentLibraryError(
          "Document ID already exists.",
        );
      }

      const { profile, job, applicationRecord, question } = input.grounding;
      const lineage = documentJob(job, applicationRecord);
      const hasWrittenContent = Boolean(input.writtenContent?.trim());
      const evidence = selectRelevantEvidence({
        evidence: collectGroundedEvidence(profile),
        job,
        question,
        maxEntries: hasWrittenContent ? 8 : 3,
      });
      const timestamp = this.now().toISOString();
      const questionLineage: ApplicationDocumentQuestionLineage | null =
        question
          ? {
              runId: question.runId,
              questionId: question.id,
              // A question's prompt has no length limit of its own.
              prompt: clipEvidenceField(question.prompt, 20_000),
            }
          : null;
      const document = ApplicationDocumentRevisionSchema.parse({
        id: documentId,
        revision: (latest?.revision ?? 0) + 1,
        kind: input.kind,
        status: "proposed",
        createdAt: latest?.createdAt ?? timestamp,
        updatedAt: timestamp,
        job: lineage,
        question: questionLineage,
        content:
          input.writtenContent?.trim() ||
          renderDocument({
            kind: input.kind,
            profile,
            job,
            question,
            evidence,
          }),
        evidence,
        evidenceDigest: digest(evidence),
        authorship: "system_grounded",
        requiresGroundingReview: Boolean(input.reviewReason),
        reviewReason: input.reviewReason?.slice(0, 2_000) ?? null,
        approvedAt: null,
        outputAsset: null,
        lastExportedAt: null,
      });
      index.revisions.push(document);
      await this.writeIndex(index);
      return document;
    });
  }

  edit(
    documentId: string,
    expectedRevision: number,
    content: string,
  ): Promise<ApplicationDocumentRevision> {
    return this.runExclusive(async () => {
      const index = await this.readIndex();
      const current = this.getCurrent(index, documentId, expectedRevision);
      if (current.status !== "proposed") {
        throw new ApplicationDocumentLibraryError(
          "Only a proposed document can be edited. Create a new proposal first.",
        );
      }
      const timestamp = this.now().toISOString();
      const edited = ApplicationDocumentRevisionSchema.parse({
        ...current,
        revision: current.revision + 1,
        status: "proposed",
        updatedAt: timestamp,
        content,
        authorship: "user_edited",
        requiresGroundingReview: true,
        approvedAt: null,
        outputAsset: null,
        lastExportedAt: null,
      });
      index.revisions.push(edited);
      await this.writeIndex(index);
      return edited;
    });
  }

  approve(documentId: string, expectedRevision: number) {
    return this.runExclusive(async () => {
      const index = await this.readIndex();
      const document = this.getCurrent(index, documentId, expectedRevision);
      if (document.status !== "proposed") {
        return structuredClone(document);
      }
      return this.storeApproved(index, document);
    });
  }

  /** Save the person's exact revision directly. No profile-based generation
   * runs here, and a failed file import must not leave a generated draft. */
  saveEditedCoverLetter(input: {
    job: SavedJob;
    applicationRecord: ApplicationDocumentGrounding["applicationRecord"];
    text: string;
  }): Promise<ApplicationDocumentRevision> {
    return this.runExclusive(async () => {
      const job = documentJob(input.job, input.applicationRecord);
      const index = await this.readIndex();
      const previous = index.revisions.findLast(
        (entry) =>
          entry.kind === "cover_letter" &&
          entry.job.jobId === job.jobId &&
          entry.job.applicationRecordId === job.applicationRecordId,
      );
      const content = input.text.trim();
      const timestamp = this.now().toISOString();
      const evidence: ApplicationDocumentRevision["evidence"] = [{
        id: `user_edit.${digest(content)}`,
        source: "user_edit",
        label: "Your edit in Applications",
        text: "You saved this wording for this application.",
      }];
      const document = ApplicationDocumentRevisionSchema.parse({
        id: previous?.id ?? `application_document_${randomUUID()}`,
        revision: (previous?.revision ?? 0) + 1,
        kind: "cover_letter",
        status: "proposed",
        createdAt: previous?.createdAt ?? timestamp,
        updatedAt: timestamp,
        job,
        question: previous?.question ?? null,
        content,
        evidence,
        evidenceDigest: digest(evidence),
        authorship: "user_edited",
      });
      index.revisions.push(document);
      return this.storeApproved(index, document);
    });
  }

  private async storeApproved(
    index: ApplicationDocumentIndex,
    document: ApplicationDocumentRevision,
  ): Promise<ApplicationDocumentRevision> {
    // The saved file keeps a name a person can read in Profile › Files and
    // an employer sees on upload: what it is, for which job, which version.
    const temporaryDirectory = path.join(
      this.rootDirectory,
      `${document.id}-r${document.revision}`,
    );
    const temporaryPath = path.join(
      temporaryDirectory,
      approvedDocumentFileName(document),
    );
    await mkdir(temporaryDirectory, { recursive: true, mode: 0o700 });
    await writeFile(temporaryPath, document.content, {
      flag: "wx",
      mode: 0o600,
    });
    try {
      const imported = await this.candidateAssets.importFromSourcePath(
        temporaryPath,
        {
          kind:
            document.kind === "cover_letter"
              ? "cover_letter"
              : "application_response",
          sensitivity: "sensitive",
          consentScope: "job_application_attachment",
          retention: "until_deleted",
          forJob: {
            jobId: document.job.jobId,
            title: document.job.title.slice(0, 300),
            company: document.job.company.slice(0, 300),
          },
        },
      );
      if (imported.status !== "imported") {
        throw new ApplicationDocumentLibraryError(
          "The approved document could not be added to candidate assets.",
        );
      }
      const approved = ApplicationDocumentRevisionSchema.parse({
        ...document,
        status: "approved",
        updatedAt: this.now().toISOString(),
        approvedAt: this.now().toISOString(),
        outputAsset: imported.asset,
      });
      this.replaceRevision(index, approved);
      await this.writeIndex(index);
      return approved;
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  async getApproved(documentId: string, expectedRevision: number) {
    const index = await this.readIndex();
    const document = this.getCurrent(index, documentId, expectedRevision);
    if (document.status === "proposed" || !document.outputAsset) {
      throw new ApplicationDocumentLibraryError(
        "Approve this exact revision before exporting it.",
      );
    }
    return structuredClone(document);
  }

  recordExport(documentId: string, expectedRevision: number) {
    return this.runExclusive(async () => {
      const index = await this.readIndex();
      const document = this.getCurrent(index, documentId, expectedRevision);
      if (document.status === "proposed" || !document.outputAsset) {
        throw new ApplicationDocumentLibraryError(
          "Approve this exact revision before exporting it.",
        );
      }
      const exported = ApplicationDocumentRevisionSchema.parse({
        ...document,
        status: "exported",
        updatedAt: this.now().toISOString(),
        lastExportedAt: this.now().toISOString(),
      });
      this.replaceRevision(index, exported);
      await this.writeIndex(index);
      return exported;
    });
  }

  buildDefaultFileName(document: ApplicationDocumentRevision) {
    const kind = document.kind === "cover_letter" ? "Cover letter" : "Response";
    const title = safeFileSegment(document.job.title);
    const company = safeFileSegment(document.job.company);
    return `${kind} - ${title} - ${company}.txt`;
  }

  private getCurrent(
    index: ApplicationDocumentIndex,
    documentId: string,
    expectedRevision: number,
  ) {
    const latest = index.revisions
      .filter((revision) => revision.id === documentId)
      .sort((left, right) => right.revision - left.revision)[0];
    if (!latest || latest.revision !== expectedRevision) {
      throw new ApplicationDocumentLibraryError(
        "This document changed after it was opened. Reload before continuing.",
      );
    }
    return latest;
  }

  private replaceRevision(
    index: ApplicationDocumentIndex,
    document: ApplicationDocumentRevision,
  ) {
    const position = index.revisions.findIndex(
      (revision) =>
        revision.id === document.id && revision.revision === document.revision,
    );
    if (position < 0) {
      throw new ApplicationDocumentLibraryError(
        "Document revision was not found.",
      );
    }
    index.revisions[position] = document;
  }

  private async readIndex(): Promise<ApplicationDocumentIndex> {
    const indexPath = path.join(this.rootDirectory, "index.json");
    const missing = (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      this.cachedIndex = null;
      return null;
    };
    const info = await stat(indexPath, { bigint: true }).catch(missing);
    if (!info) return { version: 1, revisions: [] };
    const key = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    if (this.cachedIndex?.key === key) {
      // Writers append or replace whole revisions, never edit them in place.
      return { version: 1, revisions: [...this.cachedIndex.index.revisions] };
    }
    const raw = await readFile(indexPath, "utf8").catch(missing);
    if (raw === null) return { version: 1, revisions: [] };
    try {
      const index = parseIndex(JSON.parse(raw));
      this.cachedIndex = { key, index };
      return { version: 1, revisions: [...index.revisions] };
    } catch {
      this.cachedIndex = null;
      throw new ApplicationDocumentLibraryError(
        "The application document index is invalid.",
      );
    }
  }

  private async writeIndex(index: ApplicationDocumentIndex) {
    const parsed = parseIndex(index);
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 });
    const temporaryPath = path.join(
      this.rootDirectory,
      `index.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(temporaryPath, JSON.stringify(parsed, null, 2), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, path.join(this.rootDirectory, "index.json"));
      // A post-rename stat could already belong to another writer's file.
      this.cachedIndex = null;
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation, operation);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
