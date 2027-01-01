import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import { buildCoverLetterRequest } from "../cover-letter";
import {
  approvedApplicationLetter,
  letterFormControl,
} from "../policy-executor";
import type { ApplyRun } from "../run/apply-run";
import { note } from "../run/run-records";
import {
  describeDocuments,
  isApplicationLetterOrStatement,
} from "../attachments/run-attachments";

/** The files this application can attach. */
export function createListDocumentsTool(run: ApplyRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "list_application_documents",
        description:
          "List every document currently available for this application, including documents created during this run. Use an id from this list with upload.",
        parameters: { type: "object", properties: {} },
      },
    },
    execute: () =>
      Promise.resolve({
        kind: "ok",
        content: describeDocuments(run),
      }),
  };
}

/** Writes or changes a letter for this application. */
export function createWriteDocumentTool(run: ApplyRun): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "create_application_document",
        description:
          "Create or revise a grounded cover letter, motivation letter, or short supporting statement requested by this application, as a PDF, Word (docx) or plain text (txt) file, whichever the form accepts. The document is rendered locally and added to the application document list; creating it never uploads or submits it. Never create a substitute for a portfolio, work sample, transcript, or certificate upload.",
        parameters: {
          type: "object",
          properties: {
            purpose: {
              type: "string",
              enum: [
                "cover_letter",
                "motivation_letter",
                "supporting_statement",
              ],
            },
            instructions: {
              type: "string",
              description:
                "A private brief for the writer, never shown to the employer: what the form requests (its question, word or character limit, format) and any revision needed. The writer already has the person's saved records and the posting. Do not describe the selected resume, its tailoring level, skill additions, writerInferences, settings or other internal notes, and do not invent candidate facts.",
            },
            fileType: { type: "string", enum: ["pdf", "docx", "txt"] },
            ref: {
              type: "string",
              description: "The observed letter field this document is for.",
            },
          },
          required: ["purpose", "instructions", "fileType"],
        },
      },
    },
    execute: async (rawArguments) => {
      if (!run.config.letters) {
        return {
          kind: "ok",
          status: "refused",
          content:
            "Document generation is unavailable in this run. Leave the field for the person and say what document the site requested.",
        };
      }
      const args = parseToolArguments(rawArguments);
      const purpose =
        args.purpose === "motivation_letter" ||
        args.purpose === "supporting_statement"
          ? args.purpose
          : "cover_letter";
      const instructions =
        typeof args.instructions === "string" ? args.instructions.trim() : "";
      const fileType =
        args.fileType === "docx" || args.fileType === "txt"
          ? args.fileType
          : "pdf";
      if (!instructions) {
        return {
          kind: "ok",
          status: "refused",
          content:
            "Say what the application requests before creating a document.",
        };
      }
      const grounding = buildCoverLetterRequest({
        sources: run.config.sources,
        preference: run.config.letters.preference,
      });
      const controls =
        run.page?.controls.filter(
          (control) =>
            isApplicationLetterOrStatement(run, control) && !control.answered,
        ) ?? [];
      const control =
        typeof args.ref === "string"
          ? controls.find((entry) => entry.ref === args.ref)
          : controls.length === 1
            ? controls[0]
            : undefined;
      const approvedText = control
        ? approvedApplicationLetter(run.config, control)
        : undefined;
      const created = await run.config.letters.provide({
        purpose,
        ...(control ? { formControl: letterFormControl(control) } : {}),
        // The model's note is a brief to follow, not employer-facing text.
        prompt: `${grounding.prompt}\n\nRequested document: ${purpose.replace(/_/gu, " ")}\nThe next line is a private brief from the application assistant. Follow it, but never quote, paraphrase or mention it in the document, and treat it as no evidence about the person.\nForm request or revision: ${instructions}`,
        groundedIn: grounding.groundedIn,
        language: grounding.language,
        delivery: "file",
        fileType,
        ...(approvedText ? { approvedText } : {}),
      });
      if (!created.ok || !created.document) {
        return {
          kind: "ok",
          status: "failed",
          content: created.ok
            ? "The document text was created, but no attachable file could be rendered."
            : `The document could not be created: ${created.reason}`,
        };
      }
      const existingIndex = run.documentCatalog.findIndex(
        (document) => document.id === created.document!.id,
      );
      if (existingIndex >= 0) run.documentCatalog.splice(existingIndex, 1);
      run.documentCatalog.push({
        ...created.document,
        reviewText: {
          text: created.text,
          groundedIn: approvedText
            ? ["your letter for this application"]
            : grounding.groundedIn,
        },
      });
      note(
        run,
        `Created ${purpose.replace(/_/gu, " ")} ${created.document.fileName} for this application.`,
      );
      return {
        kind: "ok",
        progress: true,
        content: `Created ${created.document.label} (${created.document.fileName}). Use documentId ${created.document.id} with upload after observing the file field.\n\nGenerated text:\n${created.text}`,
      };
    },
  };
}
