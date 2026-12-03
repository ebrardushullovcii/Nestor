import { describe, expect, it } from "vitest";
import {
  ApplicationResumeArtifactSchema,
  ApplicationTargetSchema,
  SentResumeSchema,
  ResumeExportArtifactSchema,
  ResumeExportArtifactSummarySchema,
  ResumeSourceDocumentSchema,
} from "./index";

const sha256 = "a".repeat(64);

describe("resume byte integrity contracts", () => {
  it("exposes sent PDF metadata and accepts only an application id as its target", () => {
    const resume = {
      provenance: "unavailable",
      fileName: "resume.pdf",
      available: false,
      level: null,
      textContent: null,
    };
    expect(SentResumeSchema.parse(resume)).toEqual(resume);
    expect(
      SentResumeSchema.safeParse({ ...resume, filePath: "/other.pdf" }).success,
    ).toBe(false);
    expect(
      ApplicationTargetSchema.safeParse({ id: 3, path: "/other.pdf" }).success,
    ).toBe(false);
  });

  it("requires provenance and ties PDF availability to it", () => {
    const metadata = { fileName: "resume.pdf", level: null, textContent: null };
    const verified = {
      ...metadata,
      provenance: "verified_sent_pdf",
      available: true,
    };
    const archived = {
      ...metadata,
      provenance: "archived_attachment_unconfirmed",
      available: true,
      matchesPreflightHash: false,
    };
    expect(SentResumeSchema.parse(verified)).toEqual(verified);
    expect(SentResumeSchema.parse(archived)).toEqual(archived);
    expect(
      SentResumeSchema.safeParse({ ...verified, available: false }).success,
    ).toBe(false);
    expect(
      SentResumeSchema.safeParse({ ...metadata, available: true }).success,
    ).toBe(false);
    expect(
      SentResumeSchema.safeParse({
        ...archived,
        provenance: "verified_sent_pdf",
      }).success,
    ).toBe(false);
    expect(
      SentResumeSchema.safeParse({
        ...metadata,
        provenance: "unavailable",
        available: false,
        fileName: null,
      }).success,
    ).toBe(true);
  });

  it.each([
    "archived_attachment_unconfirmed",
    "archived_no_pdf_upload_recorded",
  ])("requires a preflight hash match result for %s", (provenance) => {
    const archive = {
      provenance,
      fileName: "resume.pdf",
      available: true,
      level: null,
      textContent: null,
    };
    expect(SentResumeSchema.safeParse(archive).success).toBe(false);
    expect(
      SentResumeSchema.safeParse({
        ...archive,
        available: false,
        matchesPreflightHash: true,
      }).success,
    ).toBe(false);
    const complete = { ...archive, matchesPreflightHash: true };
    expect(SentResumeSchema.parse(complete)).toEqual(complete);
  });

  it("accepts a nullable SHA-256 while preserving legacy records", () => {
    const sourceBase = {
      id: "resume_1",
      fileName: "resume.pdf",
      uploadedAt: "2026-07-30T12:00:00.000Z",
    };
    expect(ResumeSourceDocumentSchema.parse(sourceBase).sha256).toBeUndefined();
    expect(
      ResumeSourceDocumentSchema.parse({ ...sourceBase, sha256 }).sha256,
    ).toBe(sha256);

    const exportBase = {
      id: "export_1",
      draftId: "draft_1",
      jobId: "job_1",
      format: "pdf",
      filePath: "/tmp/resume.pdf",
      templateId: "classic_ats",
      exportedAt: "2026-07-30T12:00:00.000Z",
    };
    expect(ResumeExportArtifactSchema.parse(exportBase).sha256).toBeUndefined();
    expect(
      ResumeExportArtifactSchema.parse({ ...exportBase, sha256 }).sha256,
    ).toBe(sha256);
  });

  it("keeps saved digests in export summaries and defaults legacy digests to null", () => {
    const artifact = {
      id: "export_1",
      draftId: "draft_1",
      jobId: "job_1",
      format: "pdf",
      filePath: "/synthetic/resume.pdf",
      templateId: "classic_ats",
      exportedAt: "2026-07-30T12:00:00.000Z",
      isApproved: true,
    };
    expect(
      ResumeExportArtifactSummarySchema.parse({ ...artifact, sha256 }).sha256,
    ).toBe(sha256);
    expect(ResumeExportArtifactSummarySchema.parse(artifact).sha256).toBeNull();
    expect(
      ResumeExportArtifactSummarySchema.parse({ ...artifact, sha256: null })
        .sha256,
    ).toBeNull();
  });

  it("rejects malformed digests on source, export, and application artifacts", () => {
    expect(
      ResumeSourceDocumentSchema.safeParse({
        id: "resume_1",
        fileName: "resume.pdf",
        uploadedAt: "2026-07-30T12:00:00.000Z",
        sha256: "bad",
      }).success,
    ).toBe(false);
    expect(
      ResumeExportArtifactSchema.safeParse({
        id: "export_1",
        draftId: "draft_1",
        jobId: "job_1",
        format: "pdf",
        filePath: "/tmp/resume.pdf",
        templateId: "classic_ats",
        exportedAt: "2026-07-30T12:00:00.000Z",
        sha256: "bad",
      }).success,
    ).toBe(false);
    expect(
      ApplicationResumeArtifactSchema.safeParse({
        id: "application_resume_1",
        jobId: "job_1",
        source: "original_upload",
        fileName: "resume.pdf",
        filePath: "/tmp/resume.pdf",
        approvedAt: "2026-07-30T12:00:00.000Z",
        sha256: "bad",
      }).success,
    ).toBe(false);
  });
});
