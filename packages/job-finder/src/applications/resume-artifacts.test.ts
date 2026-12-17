import { describe, expect, test, vi } from "vitest";
import { createSeed } from "../test-fixtures";
import { seedResumeDraft } from "../internal/resume-workspace-structure";
import {
  applicationResumeSkills,
  applicationResumeText,
  renderApplicationResume,
  renderReadyJobResume,
  originalResumeFileName,
} from "./resume-artifacts";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  ApplicationResumeArtifactSchema,
  ResumeDraftIdentitySchema,
  type ApplicationResumeArtifact,
  type StoredResume,
} from "@nestor/contracts";
import type { JobFinderDocumentManager } from "../internal/workspace-service-contracts";

test.each([
  ["Jane CV.pdf", "1797364790176_private.pdf", "Jane CV.pdf"],
  ["folder\\1793953887560_Jane.pdf", "1797364790176_1793953887560_Jane.pdf", "Jane.pdf"],
  ["", "1797364790176_1793953887560_Jane.docx", "Jane.docx"],
  ["2026_12_Jane.pdf", "1797364790176_2026_12_Jane.pdf", "2026_12_Jane.pdf"],
  ["old.pdf", "1797364790176_original.txt", "original.txt"],
])("uses the original name for %s in %s", (fileName, storagePath, expected) => {
  const base = { ...createSeed().profile.baseResume, fileName, storagePath };
  expect(originalResumeFileName(base)).toBe(expected);
});

function fixture(fileName = "original.txt") {
  const seed = createSeed();
  seed.profile.baseResume.textContent =
    "Jamie Synthetic\nEmail: jamie@example.test\n\nBuilt React tools.\nKept every original line.";
  const artifact = {
    id: "approved",
    source: "original_upload",
    fileName,
    filePath: `/synthetic/${fileName}`,
    sha256: "a".repeat(64),
    approvedAt: "2026-11-06T00:00:00.000Z",
  } as ApplicationResumeArtifact;
  const renderResumeArtifact = vi.fn(
    (
      input: Parameters<JobFinderDocumentManager["renderResumeArtifact"]>[0],
    ) => {
      expect(input.renderDocument.sections.length).toBeGreaterThan(0);
      return Promise.resolve({
        format: "pdf" as const,
        fileName: "jamie-resume.pdf",
        storagePath: "/synthetic/rendered.pdf",
        sha256: "b".repeat(64),
      });
    },
  );
  const renderResumeDocxArtifact = vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      fileName: "jamie-resume.docx",
      storagePath: "/synthetic/rendered.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sha256: "c".repeat(64),
    }),
  );
  return {
    input: {
      artifact,
      resume: { draft: null } as StoredResume,
      profile: seed.profile,
      settings: { ...seed.settings, resumeFormat: "html" as const },
      job: { id: "job", title: "Engineer", company: "Synthetic" } as Parameters<
        typeof renderApplicationResume
      >[0]["job"],
      documentManager: {
        renderResumeArtifact,
        renderResumeDocxArtifact,
      } as unknown as JobFinderDocumentManager,
    },
    renderResumeArtifact,
    renderResumeDocxArtifact,
  };
}

describe("approved resume application formats", () => {
  test("renders Original TXT as PDF and DOCX from the same complete text without a writer", async () => {
    const f = fixture();
    const result = await renderApplicationResume(f.input);
    expect(result.artifact).toMatchObject({
      fileName: "jamie-resume.pdf",
      sha256: "b".repeat(64),
      approvedAt: f.input.artifact.approvedAt,
    });
    expect(f.renderResumeArtifact.mock.calls[0]![0].settings.resumeFormat).toBe(
      "pdf",
    );
    const pdfDocument = f.renderResumeArtifact.mock.calls[0]![0].renderDocument;
    expect(pdfDocument.sections[0]?.text).toBe(
      f.input.profile.baseResume.textContent,
    );
    expect(f.renderResumeDocxArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ renderDocument: pdfDocument }),
    );
    expect(result.docx).toMatchObject({ fileName: "jamie-resume.docx" });
  });

  test("keeps an already approved PDF's exact file and digest", async () => {
    const f = fixture("approved.pdf");
    expect((await renderApplicationResume(f.input)).artifact).toEqual({
      ...f.input.artifact,
      textContent: f.input.profile.baseResume.textContent,
      docx: {
        fileName: "jamie-resume.docx",
        filePath: "/synthetic/rendered.docx",
        sha256: "c".repeat(64),
      },
    });
    expect(f.renderResumeArtifact).not.toHaveBeenCalled();
  });

  test("fails before attaching when no approved text can be converted", async () => {
    const f = fixture();
    f.input.profile.baseResume.textContent = null;
    await expect(renderApplicationResume(f.input)).rejects.toThrow(
      "no readable content",
    );
    expect(f.renderResumeArtifact).not.toHaveBeenCalled();
  });

  test("refuses an HTML result even if the renderer returned a path", async () => {
    const f = fixture();
    f.renderResumeArtifact.mockResolvedValueOnce({
      format: "html",
      fileName: "wrong.html",
      storagePath: "/synthetic/wrong.html",
      sha256: "b".repeat(64),
    } as never);
    await expect(renderApplicationResume(f.input)).rejects.toThrow(
      "could not be rendered as PDF",
    );
  });
});

test("a continuation reuses the verified PDF and regenerates it if the approved content or file changes", async () => {
  const f = fixture();
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-resume-copy-"));
  try {
    const storagePath = path.join(directory, "resume.pdf");
    const bytes = Buffer.from("%PDF-1.4 synthetic approved copy");
    await writeFile(storagePath, bytes);
    f.renderResumeArtifact.mockResolvedValue({
      format: "pdf",
      fileName: "resume.pdf",
      storagePath,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    const first = await renderApplicationResume(f.input);
    const second = await renderApplicationResume({
      ...f.input,
      existingArtifact: first.artifact,
    });
    expect(second.artifact).toEqual(first.artifact);
    expect(f.renderResumeArtifact).toHaveBeenCalledTimes(1);
    await writeFile(storagePath, "corrupt synthetic copy");
    await renderApplicationResume({
      ...f.input,
      existingArtifact: first.artifact,
    });
    expect(f.renderResumeArtifact).toHaveBeenCalledTimes(2);
    await writeFile(storagePath, bytes);
    f.input.profile.baseResume.textContent += "\nAnother approved line.";
    const changed = await renderApplicationResume({
      ...f.input,
      existingArtifact: first.artifact,
    });
    expect(changed.artifact.id).not.toBe(first.artifact.id);
    expect(f.renderResumeArtifact).toHaveBeenCalledTimes(3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a ready resume nobody approved is rendered once, recorded as unapproved, and reused while its words match", async () => {
  const f = fixture();
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-ready-resume-"));
  try {
    const storagePath = path.join(directory, "resume.pdf");
    const bytes = Buffer.from("%PDF-1.4 synthetic ready resume");
    await writeFile(storagePath, bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    f.renderResumeArtifact.mockResolvedValue({
      format: "pdf",
      fileName: "resume.pdf",
      storagePath,
      sha256,
    });
    const seed = createSeed();
    const resume = {
      jobId: 7,
      level: "aggressive",
      state: "ready",
      approvedAt: null,
      draft: seedResumeDraft({
        profile: f.input.profile,
        job: seed.savedJobs[0]!,
        templateId: "classic_ats",
      }),
      pdfPath: null,
    } as unknown as StoredResume;
    const input = {
      resume,
      profile: f.input.profile,
      job: f.input.job,
      settings: f.input.settings,
      documentManager: f.input.documentManager,
    };
    const first = await renderReadyJobResume(input);
    expect(first.textContent).toContain(input.profile.fullName);
    expect(first).toMatchObject({
      jobId: "7",
      source: "tailored_export",
      filePath: storagePath,
      sha256,
      approvedAt: null,
      level: "aggressive",
      exportArtifactId: `job_resume_draft:7:${sha256}`,
    });
    expect(f.renderResumeArtifact.mock.calls[0]![0].settings.resumeFormat).toBe(
      "pdf",
    );
    expect(
      await renderReadyJobResume({ ...input, existingArtifact: first }),
    ).toEqual(first);
    expect(f.renderResumeArtifact).toHaveBeenCalledTimes(1);
    await expect(
      renderReadyJobResume({
        ...input,
        resume: { ...resume, state: "writing" },
      }),
    ).rejects.toThrow("still being written");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("applicationResumeText entry headings", () => {
  test("emits structured header fields once without duplicating heading, and falls back to heading when title and subtitle are empty", () => {
    const text = applicationResumeText({
      fullName: "Jamie Synthetic",
      headline: "Staff Engineer",
      location: "Berlin",
      contactItems: [{ field: "email", text: "jamie@example.test" }],
      sections: [
        {
          id: "experience",
          kind: "experience",
          label: "Experience",
          text: null,
          bullets: [],
          entries: [
            {
              id: "role-structured",
              title: "Senior Engineer",
              subtitle: "Northwind Tools",
              location: "Remote",
              dateRange: "2022–2026",
              startDate: "2022",
              endDate: null,
              isCurrent: true,
              heading: "Senior Engineer — Northwind Tools · Remote · 2022–2026",
              summary: "Led workflow architecture.",
              bullets: [{ id: "b1", text: "Shipped reliable releases." }],
            },
            {
              id: "role-heading-only",
              title: null,
              subtitle: "   ",
              location: "Berlin",
              dateRange: "2019–2021",
              startDate: null,
              endDate: null,
              isCurrent: false,
              heading: "Independent Consultant · Berlin · 2019–2021",
              summary: null,
              bullets: [],
            },
          ],
        },
      ],
    });

    const lines = text.split("\n");
    expect(
      lines.filter((line) => line.includes("Senior Engineer")),
    ).toHaveLength(1);
    expect(
      lines.filter((line) => line.includes("Northwind Tools")),
    ).toHaveLength(1);
    expect(text).not.toContain(
      "Senior Engineer — Northwind Tools · Remote · 2022–2026",
    );
    expect(lines).toContain("Independent Consultant · Berlin · 2019–2021");
  });

  test("applicationResumeSkills extracts and deduplicates skills across skills sections for every mode", () => {
    expect(
      applicationResumeSkills({
        fullName: "Jamie Synthetic",
        headline: "Staff Engineer",
        location: "Berlin",
        contactItems: [],
        sections: [
          {
            id: "skills",
            kind: "skills",
            label: "Core Skills",
            text: "Languages: TypeScript, Rust, Go",
            bullets: [{ id: "s1", text: "APIs: GraphQL · PostgreSQL | Rust" }],
            entries: [],
          },
          {
            id: "experience",
            kind: "experience",
            label: "Experience",
            text: "Not a skill section",
            bullets: [],
            entries: [],
          },
        ],
      }),
    ).toEqual(["TypeScript", "Rust", "Go", "GraphQL", "PostgreSQL"]);
  });
});

describe("Word/PDF companion version binding, reuse, and original .docx retention", () => {
  function createDiskDocxManager(directory: string) {
    let docxCount = 0;
    let retainCount = 0;
    const renderResumeArtifact = vi.fn(
      async (
        input: Parameters<JobFinderDocumentManager["renderResumeArtifact"]>[0],
      ) => {
        const filePath = path.join(
          directory,
          `rendered-pdf-${++docxCount}.pdf`,
        );
        const bytes = Buffer.from(
          `%PDF-1.4\n${applicationResumeText(input.renderDocument)}\n`,
          "utf8",
        );
        await writeFile(filePath, bytes);
        return {
          format: "pdf" as const,
          fileName: "jamie-synthetic-resume.pdf",
          storagePath: filePath,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      },
    );
    const renderResumeDocxArtifact = vi.fn(
      async (
        input: Parameters<
          NonNullable<JobFinderDocumentManager["renderResumeDocxArtifact"]>
        >[0],
      ) => {
        const fileName =
          input.fileName ??
          `${(input.renderDocument.fullName || input.profile.fullName || "resume").toLowerCase().replace(/[^a-z0-9]+/gu, "-")}-resume.docx`;
        const storagePath = path.join(
          directory,
          `rendered-docx-${++docxCount}-${fileName}`,
        );
        const bytes = Buffer.from(
          `DOCX:${applicationResumeText(input.renderDocument)}`,
          "utf8",
        );
        await writeFile(storagePath, bytes);
        return {
          ok: true as const,
          fileName,
          storagePath,
          mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      },
    );
    const retainResumeDocxArtifact = vi.fn(
      async (
        input: Parameters<
          NonNullable<JobFinderDocumentManager["retainResumeDocxArtifact"]>
        >[0],
      ) => {
        const storagePath = path.join(
          directory,
          `retained-docx-${++retainCount}-${input.fileName}`,
        );
        const bytes = Buffer.from(input.bytes);
        await writeFile(storagePath, bytes);
        return {
          ok: true as const,
          fileName: input.fileName,
          storagePath,
          mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      },
    );
    return {
      documentManager: {
        renderResumeArtifact,
        renderResumeDocxArtifact,
        retainResumeDocxArtifact,
      } as unknown as JobFinderDocumentManager,
      renderResumeArtifact,
      renderResumeDocxArtifact,
      retainResumeDocxArtifact,
    };
  }

  test("preserves exact original .docx raw bytes and filename, isolates immutable copy, and reuses it across restarts", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nestor-orig-docx-"));
    try {
      const {
        documentManager,
        renderResumeArtifact,
        renderResumeDocxArtifact,
        retainResumeDocxArtifact,
      } = createDiskDocxManager(directory);
      const seed = createSeed();
      const rawBytes = Buffer.from("PK\x03\x04ORIGINAL_DOCX_RAW_BYTES_MARKER");
      const rawSha = createHash("sha256").update(rawBytes).digest("hex");
      const sourcePath = path.join(directory, "original-source-17.docx");
      await writeFile(sourcePath, rawBytes);

      seed.profile.baseResume.id = "base_17";
      seed.profile.baseResume.fileName = "original-source-17.docx";
      seed.profile.baseResume.storagePath = sourcePath;
      seed.profile.baseResume.sha256 = rawSha;
      seed.profile.baseResume.textContent =
        "Jamie Synthetic\nORIGINAL_UPLOADED_WORDS_ALPHA";

      const sourceArtifact: ApplicationResumeArtifact = {
        id: `resume_17_${rawSha}`,
        jobId: "17",
        source: "original_upload",
        sourceDocumentId: "base_17",
        exportArtifactId: null,
        fileName: "original-source-17.docx",
        filePath: sourcePath,
        sha256: rawSha,
        approvedAt: "2026-12-13T10:00:00.000Z",
        level: "original",
      };
      const resume = {
        jobId: 17,
        level: "original",
        state: "ready",
        draft: null,
        approvedAt: "2026-12-13T10:00:00.000Z",
        pdfPath: null,
        pdfSha256: null,
      } as unknown as StoredResume;

      const first = await renderApplicationResume({
        artifact: sourceArtifact,
        resume,
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
      });

      expect(first.artifact.fileName).toMatch(/\.pdf$/u);
      expect(first.artifact.docx).toEqual({
        fileName: "original-source-17.docx",
        filePath: first.docx?.ok ? first.docx.storagePath : "",
        sha256: rawSha,
      });
      expect(first.docx).toMatchObject({
        ok: true,
        fileName: "original-source-17.docx",
        sha256: rawSha,
      });
      expect(first.docx?.ok && first.docx.storagePath).not.toBe(sourcePath);
      expect(renderResumeDocxArtifact).not.toHaveBeenCalled();
      expect(retainResumeDocxArtifact).toHaveBeenCalledTimes(1);

      // Unchanged retry/restart reuses BOTH the converted PDF and retained raw DOCX without re-writing.
      const second = await renderApplicationResume({
        artifact: sourceArtifact,
        resume,
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: first.artifact,
      });
      expect(second.artifact).toEqual(first.artifact);
      expect(second.docx).toEqual(first.docx);
      expect(renderResumeArtifact).toHaveBeenCalledTimes(1);
      expect(retainResumeDocxArtifact).toHaveBeenCalledTimes(1);

      // Even if the source .docx is deleted and baseResume replaced, the retained prepared snapshot still reuses its immutable copy!
      await rm(sourcePath, { force: true });
      seed.profile.baseResume.id = "base_v2";
      seed.profile.baseResume.fileName = "replaced-v2.docx";
      seed.profile.baseResume.sha256 = "f".repeat(64);
      seed.profile.baseResume.textContent = "REPLACED_V2_TEXT";

      const afterReplacement = await renderApplicationResume({
        artifact: first.artifact,
        resume,
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: first.artifact,
      });
      expect(afterReplacement.artifact).toEqual(first.artifact);
      expect(afterReplacement.artifact.textContent).toContain(
        "ORIGINAL_UPLOADED_WORDS_ALPHA",
      );
      expect(afterReplacement.artifact.textContent).not.toContain(
        "REPLACED_V2_TEXT",
      );
      expect(afterReplacement.docx).toEqual(first.docx);
      expect(renderResumeDocxArtifact).not.toHaveBeenCalled();
      expect(retainResumeDocxArtifact).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("S2A: keeps approved PDF stem for DOCX filename when profile fullName changes after approval", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nestor-s2a-"));
    try {
      const { documentManager, renderResumeDocxArtifact } =
        createDiskDocxManager(directory);
      const seed = createSeed();
      const draft = seedResumeDraft({
        profile: { ...seed.profile, fullName: "Jamie Oldname" },
        job: seed.savedJobs[0]!,
        templateId: "classic_ats",
      });
      draft.identity = ResumeDraftIdentitySchema.parse({
        fullName: "Jamie Oldname",
        headline: "Staff Engineer",
        location: "Berlin",
        email: "old@example.test",
        phone: "+1 555-0100",
      });
      const pdfPath = path.join(directory, "jamie-oldname-resume.pdf");
      const pdfBytes = Buffer.from("%PDF-1.4\nJamie Oldname\n", "utf8");
      await writeFile(pdfPath, pdfBytes);
      const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");
      const approvedAt = "2026-12-13T10:00:00.000Z";
      const resume = {
        jobId: 201,
        level: "aggressive",
        state: "ready",
        draft,
        approvedAt,
        pdfPath,
        pdfSha256: pdfSha,
      } as unknown as StoredResume;
      const artifact: ApplicationResumeArtifact = {
        id: `resume_201_${pdfSha}`,
        jobId: "201",
        source: "tailored_export",
        sourceDocumentId: null,
        exportArtifactId: `job_resume:201:${approvedAt}:${pdfSha}`,
        fileName: "jamie-oldname-resume.pdf",
        filePath: pdfPath,
        sha256: pdfSha,
        approvedAt,
        level: "aggressive",
      };

      const renamedProfile = {
        ...seed.profile,
        fullName: "Jamie Newname",
        email: "new@example.test",
      };

      const first = await renderApplicationResume({
        artifact,
        resume,
        profile: renamedProfile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
      });

      expect(first.docx).toMatchObject({
        ok: true,
        fileName: "jamie-oldname-resume.docx",
      });
      expect(first.artifact.docx).toMatchObject({
        fileName: "jamie-oldname-resume.docx",
      });
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(1);
      expect(renderResumeDocxArtifact).toHaveBeenCalledWith(
        expect.objectContaining({ fileName: "jamie-oldname-resume.docx" }),
      );

      // Re-running with freshly built artifact + existingArtifact (unchanged restart) reuses the DOCX file.
      const second = await renderApplicationResume({
        artifact,
        resume,
        profile: renamedProfile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: first.artifact,
      });
      expect(second.docx).toEqual(first.docx);
      expect(second.artifact.docx).toEqual(first.artifact.docx);
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("S2B & S3: reuses retained V1 Word copy across profile contact edit or draft edit and restart", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nestor-s2b-s3-"));
    try {
      const { documentManager, renderResumeDocxArtifact } =
        createDiskDocxManager(directory);
      const seed = createSeed();
      const profileV1 = {
        ...seed.profile,
        fullName: "Jamie Contact",
        email: "old-contact@example.test",
        phone: "+1 555-0111",
        applicationIdentity: {
          ...seed.profile.applicationIdentity,
          preferredEmail: "old-contact@example.test",
          preferredPhone: "+1 555-0111",
        },
      };
      const draftV1 = seedResumeDraft({
        profile: profileV1,
        job: seed.savedJobs[0]!,
        templateId: "classic_ats",
      });
      draftV1.identity = null;
      draftV1.sections[0]!.text = "APPROVED_V1_SUMMARY";
      const inference = {
        writtenText: "APPROVED_V1_SUMMARY",
        assumption: "Elixir came from the listing.",
      };
      draftV1.writerReview = {
        sources: [],
        lines: [
          {
            fieldId: "summary",
            ...inference,
            inferred: true,
            evidenceRefs: [],
            jobRefs: ["listing:skills"],
          },
          {
            fieldId: "headline",
            writtenText: "Platform Engineer",
            inferred: false,
            evidenceRefs: ["profile:headline"],
            jobRefs: [],
          },
        ],
      };

      const pdfPath = path.join(directory, "jamie-contact-resume.pdf");
      const pdfBytes = Buffer.from("%PDF-1.4\nAPPROVED_V1_SUMMARY\n", "utf8");
      await writeFile(pdfPath, pdfBytes);
      const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");
      const approvedAt = "2026-12-13T10:00:00.000Z";
      const resumeV1 = {
        jobId: 202,
        level: "tailored",
        state: "ready",
        draft: draftV1,
        approvedAt,
        pdfPath,
        pdfSha256: pdfSha,
      } as unknown as StoredResume;
      const artifactV1: ApplicationResumeArtifact = {
        id: `resume_202_${pdfSha}`,
        jobId: "202",
        source: "tailored_export",
        sourceDocumentId: null,
        exportArtifactId: `job_resume:202:${approvedAt}:${pdfSha}`,
        fileName: "jamie-contact-resume.pdf",
        filePath: pdfPath,
        sha256: pdfSha,
        approvedAt,
        level: "tailored",
      };

      const prepared = await renderApplicationResume({
        artifact: artifactV1,
        resume: resumeV1,
        profile: profileV1,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
      });
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(1);
      expect(prepared.artifact.docx).toBeDefined();

      const restored = ApplicationResumeArtifactSchema.parse(prepared.artifact);
      expect(restored.writerInferences).toEqual([inference]);
      expect(restored.textContent).not.toContain(inference.assumption);

      // Now simulate profile contact edit + draft V2 edit (unapproved) + restart, sending prepared V1 artifact.
      const profileV2 = {
        ...profileV1,
        email: "new-contact@example.test",
        phone: "+1 555-0999",
        applicationIdentity: {
          ...profileV1.applicationIdentity,
          preferredEmail: "new-contact@example.test",
          preferredPhone: "+1 555-0999",
        },
      };
      const draftV2 = structuredClone(draftV1);
      draftV2.sections[0]!.text = "UNAPPROVED_V2_EDITED_SUMMARY";
      draftV2.writerReview!.lines[0]!.assumption = "New draft assumption.";
      const resumeV2 = {
        ...resumeV1,
        draft: draftV2,
        approvedAt: null,
        pdfPath: null,
        pdfSha256: null,
      } as unknown as StoredResume;

      const sent = await renderApplicationResume({
        artifact: restored,
        resume: resumeV2,
        profile: profileV2,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: prepared.artifact,
      });
      expect(sent.docx).toEqual(prepared.docx);
      expect(sent.artifact.docx).toEqual(prepared.artifact.docx);
      expect(sent.artifact.writerInferences).toEqual([inference]);
      expect(sent.artifact.textContent).toContain("APPROVED_V1_SUMMARY");
      expect(sent.artifact.textContent).toContain("old-contact@example.test");
      expect(sent.artifact.textContent).not.toContain(
        "UNAPPROVED_V2_EDITED_SUMMARY",
      );
      expect(sent.artifact.textContent).not.toContain(
        "new-contact@example.test",
      );
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(1);

      // Legacy prepared snapshot WITHOUT docx field must NEVER mix in newer V2 text!
      const legacyWithText: ApplicationResumeArtifact = {
        ...prepared.artifact,
      };
      delete legacyWithText.docx;
      delete legacyWithText.writerInferences;
      const legacySent = await renderApplicationResume({
        artifact: legacyWithText,
        resume: resumeV2,
        profile: profileV2,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: legacyWithText,
      });
      expect(legacySent.artifact.writerInferences).toBeUndefined();
      expect(legacySent.docx?.ok).toBe(true);
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(2);
      const legacyCall = renderResumeDocxArtifact.mock.calls[1]![0];
      expect(legacyCall.fileName).toBe("jamie-contact-resume.docx");
      expect(applicationResumeText(legacyCall.renderDocument)).toContain(
        "APPROVED_V1_SUMMARY",
      );
      expect(applicationResumeText(legacyCall.renderDocument)).toContain(
        "old-contact@example.test",
      );
      expect(applicationResumeText(legacyCall.renderDocument)).not.toContain(
        "UNAPPROVED_V2_EDITED_SUMMARY",
      );
      expect(applicationResumeText(legacyCall.renderDocument)).not.toContain(
        "new-contact@example.test",
      );

      // Legacy prepared snapshot WITHOUT docx AND WITHOUT textContent must return docx: null (never mix V2!).
      const legacyWithoutText: ApplicationResumeArtifact = {
        ...legacyWithText,
      };
      delete legacyWithoutText.textContent;
      const legacyBareSent = await renderApplicationResume({
        artifact: legacyWithoutText,
        resume: resumeV2,
        profile: profileV2,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: legacyWithoutText,
      });
      expect(legacyBareSent.docx).toBeNull();
      expect(legacyBareSent.artifact.docx).toBeUndefined();
      expect(legacyBareSent.artifact.textContent).toBeNull();
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("S2C: retained original PDF keeps V1 text and V1 Word copy after baseResume replacement (including legacy snapshots)", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nestor-s2c-"));
    try {
      const { documentManager, renderResumeDocxArtifact } =
        createDiskDocxManager(directory);
      const seed = createSeed();
      const v1Path = path.join(directory, "original-v1.pdf");
      const v1Text = "Jamie OriginalV1\nv1@example.test\nORIGINAL_V1_BODY";
      const v1Bytes = Buffer.from(`%PDF-1.4\n${v1Text}\n`, "utf8");
      await writeFile(v1Path, v1Bytes);
      const v1Sha = createHash("sha256").update(v1Bytes).digest("hex");

      const profileV1 = {
        ...seed.profile,
        fullName: "Jamie OriginalV1",
        baseResume: {
          ...seed.profile.baseResume,
          id: "orig_v1",
          fileName: "original-v1.pdf",
          storagePath: v1Path,
          sha256: v1Sha,
          textContent: v1Text,
        },
      };
      const artifactV1: ApplicationResumeArtifact = {
        id: `resume_204_${v1Sha}`,
        jobId: "204",
        source: "original_upload",
        sourceDocumentId: "orig_v1",
        exportArtifactId: null,
        fileName: "original-v1.pdf",
        filePath: v1Path,
        sha256: v1Sha,
        approvedAt: "2026-12-13T10:00:00.000Z",
        level: "original",
      };
      const resume = {
        jobId: 204,
        level: "original",
        state: "ready",
        draft: null,
        approvedAt: null,
        pdfPath: null,
        pdfSha256: null,
      } as unknown as StoredResume;

      const prepared = await renderApplicationResume({
        artifact: artifactV1,
        resume,
        profile: profileV1,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
      });
      expect(prepared.artifact.docx?.fileName).toBe("original-v1.docx");
      expect(prepared.artifact.textContent).toBe(v1Text);

      // Update profile fullName + baseResume to V2.
      const profileV2 = {
        ...seed.profile,
        fullName: "Jamie OriginalV2",
        baseResume: {
          ...seed.profile.baseResume,
          id: "orig_v2",
          fileName: "original-v2.pdf",
          storagePath: path.join(directory, "original-v2.pdf"),
          sha256: "e".repeat(64),
          textContent:
            "Jamie OriginalV2\nv2@example.test\nORIGINAL_V2_REPLACED_BODY",
        },
      };

      const sent = await renderApplicationResume({
        artifact: prepared.artifact,
        resume,
        profile: profileV2,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: prepared.artifact,
      });
      expect(sent.artifact.textContent).toBe(v1Text);
      expect(sent.artifact.docx).toEqual(prepared.artifact.docx);
      expect(sent.docx).toEqual(prepared.docx);
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(1);

      // Legacy original snapshot without docx & without textContent must not pull V2 baseResume text.
      const legacyNoText: ApplicationResumeArtifact = {
        ...artifactV1,
      };
      const legacyResult = await renderApplicationResume({
        artifact: legacyNoText,
        resume,
        profile: profileV2,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: legacyNoText,
      });
      expect(legacyResult.docx).toBeNull();
      expect(legacyResult.artifact.docx).toBeUndefined();
      expect(legacyResult.artifact.textContent).toBeNull();
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("rejects tampered or missing saved DOCX bytes on disk without mixing in newer text", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nestor-tampered-docx-"));
    try {
      const { documentManager, renderResumeDocxArtifact } =
        createDiskDocxManager(directory);
      const seed = createSeed();
      const draftV1 = seedResumeDraft({
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        templateId: "classic_ats",
      });
      draftV1.sections[0]!.text = "TAMPER_TEST_V1_SUMMARY";
      const pdfPath = path.join(directory, "alex-vanguard-resume.pdf");
      const pdfBytes = Buffer.from("%PDF-1.4\nTAMPER_TEST_V1_SUMMARY\n", "utf8");
      await writeFile(pdfPath, pdfBytes);
      const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");
      const approvedAt = "2026-12-13T10:00:00.000Z";
      const resumeV1 = {
        jobId: 301,
        level: "light",
        state: "ready",
        draft: draftV1,
        approvedAt,
        pdfPath,
        pdfSha256: pdfSha,
      } as unknown as StoredResume;
      const artifactV1: ApplicationResumeArtifact = {
        id: `resume_301_${pdfSha}`,
        jobId: "301",
        source: "tailored_export",
        sourceDocumentId: null,
        exportArtifactId: `job_resume:301:${approvedAt}:${pdfSha}`,
        fileName: "alex-vanguard-resume.pdf",
        filePath: pdfPath,
        sha256: pdfSha,
        approvedAt,
        level: "light",
      };

      const first = await renderApplicationResume({
        artifact: artifactV1,
        resume: resumeV1,
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
      });
      expect(first.artifact.docx).toBeDefined();

      // Corrupt the saved DOCX on disk while draft still matches -> regenerates cleanly at a new immutable path.
      await writeFile(first.artifact.docx!.filePath, "corrupted-bytes");
      const recovered = await renderApplicationResume({
        artifact: first.artifact,
        resume: resumeV1,
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: first.artifact,
      });
      expect(recovered.docx?.ok).toBe(true);
      expect(recovered.artifact.docx?.filePath).not.toBe(
        first.artifact.docx?.filePath,
      );
      expect(recovered.artifact.docx?.sha256).toBe(first.artifact.docx?.sha256);
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(2);

      // Corrupt the saved DOCX on disk AFTER draft changed to unapproved V2 -> refuses tampered bytes & refuses V2 text.
      await writeFile(recovered.artifact.docx!.filePath, "corrupted-again");
      const draftV2 = structuredClone(draftV1);
      draftV2.sections[0]!.text = "TAMPER_TEST_V2_NEWER_SUMMARY";
      const resumeV2 = {
        ...resumeV1,
        draft: draftV2,
        approvedAt: null,
        pdfPath: null,
        pdfSha256: null,
      } as unknown as StoredResume;

      const blocked = await renderApplicationResume({
        artifact: recovered.artifact,
        resume: resumeV2,
        profile: seed.profile,
        job: seed.savedJobs[0]!,
        settings: seed.settings,
        documentManager,
        existingArtifact: recovered.artifact,
      });
      expect(blocked.docx).toBeNull();
      expect(blocked.artifact.docx).toBeUndefined();
      expect(blocked.artifact.textContent).toContain("TAMPER_TEST_V1_SUMMARY");
      expect(blocked.artifact.textContent).not.toContain(
        "TAMPER_TEST_V2_NEWER_SUMMARY",
      );
      expect(renderResumeDocxArtifact).toHaveBeenCalledTimes(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
