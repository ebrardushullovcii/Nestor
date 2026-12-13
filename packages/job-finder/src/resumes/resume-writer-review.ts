import {
  buildResumeGenerationEvidenceCatalog,
  type CreateResumeDraftInput,
  type TailoredResumeDraft,
} from "@nestor/ai-providers";
import type { ResumeDraft, ResumeWriterReview } from "@nestor/contracts";

import { collectResumeRevisionFields } from "../internal/resume-workspace-language";

type Line = NonNullable<TailoredResumeDraft["summarySource"]>;

/** Keep the sources the writer actually named, once per draft. The linkage
 * follows stable field IDs through translation and never enters the PDF. */
export function buildResumeWriterReview(
  request: CreateResumeDraftInput,
  written: TailoredResumeDraft,
  draft: ResumeDraft,
  previousDraft?: ResumeDraft | null,
): ResumeWriterReview {
  const lines: ResumeWriterReview["lines"] = [];
  const record = (
    fieldId: string,
    writtenText: string | null,
    ...citations: Array<Line | undefined>
  ) => {
    const cited = citations.filter((item): item is Line => Boolean(item));
    if (!writtenText || !cited.length) return;
    lines.push({
      fieldId,
      writtenText,
      inferred: cited.some((item) => item.inferred),
      evidenceRefs: [...new Set(cited.flatMap((item) => item.evidenceRefs))],
      jobRefs: [
        ...new Set(cited.flatMap((item) => (item.jobRef ? [item.jobRef] : []))),
      ],
    });
  };

  let lastRevision: ResumeWriterReview["lastRevision"];
  if (written.revision) {
    const before = new Map(
      previousDraft
        ? collectResumeRevisionFields(previousDraft).map((field) => [
            field.id,
            field.text,
          ])
        : [],
    );
    const edits = new Map(
      written.revision.edits.map((edit) => [edit.fieldId, edit]),
    );
    lastRevision = [];
    for (const edit of edits.values()) {
      const originalText = before.get(edit.fieldId);
      if (originalText !== undefined && originalText !== edit.text)
        lastRevision.push({
          fieldId: edit.fieldId,
          before: originalText || "(empty)",
          after: edit.text,
        });
      // Wording-only edits supply no new attribution. Keep the earlier line
      // with its own writtenText so the UI can identify its sources as historical.
      if (
        edit.evidenceRefs === undefined &&
        edit.jobRef === undefined &&
        edit.inferred === undefined &&
        previousDraft?.writerReview?.lines.some(
          (line) => line.fieldId === edit.fieldId,
        )
      )
        continue;
      record(edit.fieldId, edit.text, {
        text: edit.text,
        inferred: edit.inferred ?? false,
        evidenceRefs: edit.evidenceRefs ?? [],
        jobRef: edit.jobRef ?? null,
      });
    }
  } else {
    for (const section of draft.sections) {
      if (section.kind === "summary") {
        record(`${section.id}:text`, section.text, written.summarySource);
      }
      if (section.kind !== "experience" && section.kind !== "projects")
        continue;
      for (const entry of section.entries) {
        const original =
          section.kind === "experience"
            ? written.experienceEntries.find(
                (item) => item.profileRecordId === entry.profileRecordId,
              )
            : written.projectEntries.find(
                (item) => item.profileRecordId === entry.profileRecordId,
              );
        if (!original) continue;
        record(
          `${entry.id}:summary`,
          entry.summary,
          original.summarySource,
          "outcomeSource" in original ? original.outcomeSource : undefined,
        );
        // The writer's selected lines are first. Hidden originals follow them.
        entry.bullets.forEach((bullet, index) => {
          if (index >= original.bullets.length) return;
          record(
            bullet.id,
            bullet.text,
            ...(original.bulletSources?.filter(
              (source) => source.text === original.bullets[index],
            ) ?? []),
          );
        });
      }
    }
  }
  const { job, profile } = request;
  const sources: ResumeWriterReview["sources"] = [];
  const evidenceIds = new Set(lines.flatMap((line) => line.evidenceRefs));
  for (const item of buildResumeGenerationEvidenceCatalog(request)) {
    if (!evidenceIds.has(item.id)) continue;
    const role =
      item.scope === "experience" &&
      profile.experiences.find((entry) => entry.id === item.profileRecordId);
    const project =
      item.scope === "project" &&
      profile.projects.find((entry) => entry.id === item.profileRecordId);
    const proof =
      item.scope === "proof" &&
      profile.proofBank.find((entry) => entry.id === item.profileRecordId);
    const label = role
      ? [role.title, role.companyName].filter(Boolean).join(" · ")
      : project
        ? project.name
        : proof
          ? proof.title
          : item.id === "baseResume:text"
            ? "Base resume"
            : "Profile";
    sources.push({ id: item.id, label: label || "Profile", text: item.text });
  }
  const jobIds = new Set(lines.flatMap((line) => line.jobRefs));
  const addJob = (id: string, label: string, text: string | null) => {
    if (jobIds.has(id) && text?.trim())
      sources.push({ id: `job:${id}`, label, text });
  };
  addJob("description", "Job description", job.description);
  addJob("summary", "Job summary", job.summary);
  for (const [field, label] of [
    ["responsibilities", "Responsibility"],
    ["minimumQualifications", "Minimum qualification"],
    ["preferredQualifications", "Preferred qualification"],
    ["keySkills", "Listed skill"],
  ] as const) {
    job[field].forEach((text, index) =>
      addJob(`${field}:${index}`, label, text),
    );
  }
  if (written.revision && draft.writerReview) {
    // A profile or listing may have been edited between writes. Never
    // silently rebind the old lines to the new wording under the same ID.
    const replaced = new Set(lines.map((line) => line.fieldId));
    const previous = draft.writerReview;
    const retain = (id: string, prefix: string) => {
      const before = previous.sources.find((item) => item.id === prefix + id);
      let local = id;
      for (;;) {
        const existing = sources.find((item) => item.id === prefix + local);
        if (!existing) {
          if (before) sources.push({ ...before, id: prefix + local });
          return local;
        }
        if (existing.text === before?.text && existing.label === before.label)
          return local;
        local = `previous:${local}`;
      }
    };
    for (const line of previous.lines) {
      if (!replaced.has(line.fieldId))
        lines.push({
          ...line,
          evidenceRefs: line.evidenceRefs.map((id) => retain(id, "")),
          jobRefs: line.jobRefs.map((id) => retain(id, "job:")),
        });
    }
  }
  return { lines, sources, ...(lastRevision ? { lastRevision } : {}) };
}
