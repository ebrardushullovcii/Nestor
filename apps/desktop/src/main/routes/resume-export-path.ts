import path from "node:path";
import { app, type WebContents } from "electron";

import { chooseSavePath } from "../shared/save-path";

function sanitizeFileNameSegment(value: string): string {
  return value
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The name the app already gives this document, leading its exported file.
 *
 * A resume nothing could be tailored for is called "Your original resume"
 * everywhere else; the exported file used to carry no document name at all
 * while the screen around it still said "Tailored Resume". One label, derived
 * from one state, reaches the shortlisted row, the documents list and the
 * file on disk.
 */
export function buildResumeExportDefaultPath(
  documentLabel: string,
  jobTitle: string,
  company: string,
  extension: "pdf" | "docx" = "pdf",
): string {
  const titleSegment = sanitizeFileNameSegment(jobTitle) || "Resume";
  const companySegment = sanitizeFileNameSegment(company);
  const labelSegment = sanitizeFileNameSegment(documentLabel);
  const fileName = [labelSegment, titleSegment, companySegment]
    .filter((segment) => segment.length > 0)
    .join(" - ");

  return path.join(app.getPath("documents"), `${fileName}.${extension}`);
}

/** Download PDF: the resume, named after the job. */
export function chooseResumeExportPath(
  sender: WebContents | null,
  defaultPath: string,
): Promise<string | null> {
  // Not "tailored": the same dialog opens for a document nothing could be
  // tailored for.
  return chooseSavePath(sender, defaultPath, {
    name: "PDF",
    extension: "pdf",
    title: "Export resume PDF",
  });
}

/** Export Word (.docx): the resume, named after the job. */
export function chooseResumeDocxExportPath(
  sender: WebContents | null,
  defaultPath: string,
): Promise<string | null> {
  return chooseSavePath(sender, defaultPath, {
    name: "Word Document",
    extension: "docx",
    title: "Export resume Word document",
  });
}
