import { ProfileToolId } from "./profile-operation-schema";

import { basics } from "./profile-read-sections";

import { z } from "zod";

import { AssistantToolError, defineTool, json } from "../../turns/tool-kit";

import { plural } from "../job-and-tool-display";

export const listDocumentsTool = defineTool({
  name: "list_documents",
  group: "files",
  description:
    "Lists the person's files (resumes, cover letters, portfolios, transcripts) with ids. Refer to files only by these ids, never by path. original_resume is the imported resume (what Original sends); approved_resume_<jobId> is the approved resume for that one job. Follow nextRead until null to see all files; omittedCount counts the remaining tail. Files the person attached in this chat or added under Documents are used by applications: when Job Finder fills a form, it uploads the matching file (portfolio, transcript, cover letter, other) to that form's file field, so no extra step is needed to use them.",
  parameters: json.object({
    offset: json.number("Zero-based file offset, from nextRead; default 0."),
    limit: json.number("Files per page, 1 to 60; default 60."),
  }),
  input: z.object({
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(60).optional(),
  }),
  label: () => "Listing your files",
  effect: "read",
  async execute(input, { ports }) {
    const documents = await ports.listDocuments();
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 60;
    const page = documents.slice(offset, offset + limit);
    const next = Math.min(documents.length, offset + page.length);
    const omittedCount = Math.max(0, documents.length - next);
    return {
      summary: `Showing ${page.length} of ${plural(documents.length, "file")}; ${omittedCount} more. Applications upload the matching one to a form's file field (portfolio, transcript, cover letter), so these can be used for an application without any other step.`,
      data: {
        offset,
        total: documents.length,
        omittedCount,
        nextRead: omittedCount ? { offset: next, limit } : null,
        documents: page.map((document) => ({
          id: document.id,
          kind: document.kind,
          name: document.originalName,
          bytes: document.byteSize,
          addedAt: document.createdAt,
          ...(document.forJob
            ? {
                forJob: `${document.forJob.title} at ${document.forJob.company} (job ${document.forJob.jobId}); only for that job`,
              }
            : {}),
        })),
      },
    };
  },
});

export const readDocumentTool = defineTool({
  name: "read_document",
  group: "files",
  description:
    "Reads the text of one of the person's files by id in character-offset pages. Follow nextRead until null to read the rest; omittedCount counts the remaining tail. Resume import supports PDF, DOCX, TXT and Markdown. Image-only PDFs lack embedded text. Check for OCR text or visual evidence in read_profile section review. Extraction can fail. Standalone PNG/JPG images are not supported resume imports; recommend a text-based file, pasted text or manual entry when unreadable.",
  parameters: json.object(
    {
      documentId: json.string(),
      offset: json.number(
        "Zero-based character offset from nextRead; default 0.",
      ),
      length: json.number("Characters per read, 1 to 12000; default 12000."),
    },
    ["documentId"],
  ),
  input: z.object({
    documentId: ProfileToolId,
    offset: z.number().int().min(0).optional(),
    length: z.number().int().min(1).max(12000).optional(),
  }),
  label: () => "Reading a file",
  effect: "read",
  async execute(input, { ports }) {
    const text = await ports.readDocumentText(input.documentId);
    if (text === null) {
      throw new AssistantToolError(
        "not_found",
        "That file has no readable text. For an imported scanned PDF, inspect read_profile section review for extracted values and visual evidence. Resume import supports PDF, DOCX, TXT and Markdown; standalone PNG/JPG images are unsupported. If no usable extraction exists, use a supported file or pasted text.",
      );
    }
    const offset = input.offset ?? 0;
    const length = input.length ?? 12_000;
    const content = text.slice(offset, offset + length);
    const next = Math.min(text.length, offset + content.length);
    const omittedCount = Math.max(0, text.length - next);
    return {
      summary: `Read ${content.length} of ${text.length} characters; ${omittedCount} remain.`,
      data: {
        text: content,
        offset,
        totalCharacters: text.length,
        omittedCount,
        truncated: omittedCount > 0,
        nextRead: omittedCount
          ? { documentId: input.documentId, offset: next, length }
          : null,
      },
    };
  },
});

export const importResumeTool = defineTool({
  name: "import_resume",
  group: "files",
  description:
    "Imports a PDF, DOCX, TXT or Markdown file by id as the person's resume: usable details fill the profile, with suggestions left for review. Image-only PDFs lack embedded text. OCR or visual extraction may help, but success is not guaranteed. Check the result before claiming anything was extracted. Standalone PNG/JPG images are unsupported resume imports. Empty or unsupported imports need a text-based file, pasted text or manual entry. Only when the person asks to use the file for their profile.",
  parameters: json.object({ documentId: json.string() }, ["documentId"]),
  input: z.object({ documentId: ProfileToolId }),
  label: () => "Importing the resume into your profile",
  effect: "local_write",
  async execute(input, { ports, service, session }) {
    session.assertCurrent();
    const before = await service.getResumeImportState();
    const existingRunIds = new Set(
      before.resumeImportRuns.map((run) => run.id),
    );
    await ports.importResumeDocument(input.documentId, {
      signal: session.signal,
    });
    session.assertCurrent();
    const [snapshot, imported] = await Promise.all([
      ports.readPersonalState(),
      service.getResumeImportState(),
    ]);
    const matchingRun = imported.resumeImportRuns
      .filter(
        (run) =>
          !existingRunIds.has(run.id) &&
          run.sourceResumeId === snapshot.profile.baseResume.id,
      )
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
    const candidates = imported.resumeImportFieldCandidates.filter(
      (candidate) => candidate.runId === matchingRun?.id,
    );
    const saved = candidates.filter(
      (candidate) => candidate.resolution === "auto_applied",
    ).length;
    const review = candidates.filter(
      (candidate) => candidate.resolution === "needs_review",
    ).length;
    ports.publishWorkspaceUpdate();
    const terminal =
      matchingRun &&
      !imported.activeVisionRunIds.includes(matchingRun.id) &&
      (matchingRun.status === "applied" ||
        matchingRun.status === "review_ready");
    if (!terminal || saved + review === 0) {
      return {
        summary:
          "The file was saved, but this import produced no usable new profile details. Existing profile facts were kept. Do not say the profile was filled from this file; offer a PDF, DOCX or TXT file or pasted text.",
        data: { runId: matchingRun?.id ?? null, outcome: "no_usable_details" },
      };
    }
    return {
      summary: `The resume import finished: ${plural(saved, "detail")} saved and ${plural(review, "suggestion")} left for review. Read the profile before describing what was filled or resolving those suggestions.`,
      data: {
        runId: matchingRun.id,
        outcome: "completed",
        savedDetailCount: saved,
        reviewSuggestionCount: review,
        savedIdentity: basics(snapshot.profile),
        savedCollections: {
          experiences: snapshot.profile.experiences.filter(
            (entry) => !entry.isDraft,
          ).length,
          education: snapshot.profile.education.filter(
            (entry) => !entry.isDraft,
          ).length,
          skills: snapshot.profile.skills.length,
          links: snapshot.profile.links.filter((entry) => !entry.isDraft)
            .length,
          spokenLanguages: snapshot.profile.spokenLanguages,
        },
        completenessNote:
          "These are stored facts. Compare the supplied document with read_profile, add any missing languages or other supported records with edit_profile, and read back before claiming all details were imported.",
      },
    };
  },
});
