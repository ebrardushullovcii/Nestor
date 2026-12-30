import {
  buildResumeGenerationEvidenceCatalog,
  type CreateResumeDraftInput,
  type TailoredResumeDraft,
} from "@nestor/ai-providers";
import type { ResumeDraft, ResumeWriterReview } from "@nestor/contracts";

import { collectResumeRevisionFields } from "./resume-workspace-language";

type Line = NonNullable<TailoredResumeDraft["summarySource"]>;
type ReviewCitation = Omit<Line, "jobRef"> & {
  jobRef?: string | null;
  jobRefs?: readonly string[];
};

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
    ...citations: Array<ReviewCitation | undefined>
  ) => {
    const cited = citations.filter((item): item is ReviewCitation =>
      Boolean(item),
    );
    if (!writtenText || !cited.length) return;
    const assumptions = [
      ...new Set(
        cited.flatMap((item) =>
          item.assumption?.trim() ? [item.assumption.trim()] : [],
        ),
      ),
    ];
    const inferred = cited.some((item) => item.inferred);
    lines.push({
      fieldId,
      writtenText,
      inferred,
      ...(inferred && assumptions.length
        ? { assumption: assumptions.join("; ") }
        : {}),
      evidenceRefs: [...new Set(cited.flatMap((item) => item.evidenceRefs))],
      jobRefs: [
        ...new Set(
          cited.flatMap((item) => [
            ...(item.jobRef ? [item.jobRef] : []),
            ...(item.jobRefs ?? []),
          ]),
        ),
      ],
    });
  };

  const fallbackHeadlineRole =
    request.profile.experiences.find(
      (entry) => !entry.isDraft && entry.isCurrent,
    ) ?? request.profile.experiences.find((entry) => !entry.isDraft);
  const profileHeadline =
    request.profile.headline?.trim() ||
    fallbackHeadlineRole?.title?.trim() ||
    "";
  const fallbackHeadlineEvidenceRefs = request.profile.headline?.trim()
    ? ["profile:headline"]
    : fallbackHeadlineRole
      ? [`experience:${fallbackHeadlineRole.id}:role`]
      : [];
  const titleEvidence = new Map<string, string[]>([
    [profileHeadline.toLowerCase(), fallbackHeadlineEvidenceRefs],
  ]);
  for (const entry of request.profile.experiences) {
    const key = entry.title?.trim().toLowerCase();
    if (!entry.isDraft && key && !titleEvidence.has(key)) {
      titleEvidence.set(key, [`experience:${entry.id}:role`]);
    }
  }
  const recordedRole = (headline: string) =>
    headline ? titleEvidence.get(headline.toLowerCase()) : undefined;
  const fallbackHeadlineAssumption = (headlineText: string) => {
    const targetContext = request.job.company?.trim()
      ? `the ${request.job.company.trim()} listing`
      : "the target listing";
    return profileHeadline
      ? `Target-role headline "${headlineText}" aligned to ${targetContext} (recorded Profile headline: "${profileHeadline}"); any role title or domain framing beyond your Profile is a draft-only alignment.`
      : `Target-role headline "${headlineText}" aligned to ${targetContext}; any role title or domain framing beyond your Profile is a draft-only alignment.`;
  };

  const previousReview = previousDraft?.writerReview ?? draft.writerReview;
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
    const previousLinesByFieldId = new Map(
      (previousReview?.lines ?? []).map((line) => [line.fieldId, line]),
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
      const previousLine = previousLinesByFieldId.get(edit.fieldId);
      if (edit.fieldId === "headline") {
        const trimmedHeadline = edit.text.trim();
        const recorded = recordedRole(trimmedHeadline);
        const matchesRecordedHeadline = Boolean(recorded);
        const trimmedAssumption = edit.assumption?.trim() || null;
        const changedFromPrevious =
          !previousLine ||
          previousLine.writtenText.trim().toLowerCase() !==
            trimmedHeadline.toLowerCase();
        if (
          edit.evidenceRefs === undefined &&
          edit.jobRef === undefined &&
          edit.inferred === undefined &&
          edit.assumption === undefined &&
          previousLine &&
          !changedFromPrevious
        )
          continue;
        const inferred =
          edit.inferred === false
            ? false
            : edit.inferred === true || Boolean(trimmedAssumption)
              ? true
              : matchesRecordedHeadline
                ? false
                : previousLine
                  ? previousLine.inferred || !matchesRecordedHeadline
                  : request.searchPreferences.tailoringMode === "aggressive" &&
                    !matchesRecordedHeadline;
        const assumption = inferred
          ? (trimmedAssumption ??
            (!changedFromPrevious ? previousLine?.assumption : null) ??
            fallbackHeadlineAssumption(trimmedHeadline))
          : null;
        const evidenceRefs =
          edit.evidenceRefs ??
          recorded ??
          (previousLine?.evidenceRefs.length
            ? previousLine.evidenceRefs
            : inferred
              ? fallbackHeadlineEvidenceRefs
              : []);
        const jobRefs =
          edit.jobRef !== undefined
            ? [edit.jobRef]
            : previousLine?.jobRefs.length
              ? previousLine.jobRefs
              : inferred
                ? ["description"]
                : [];
        record(edit.fieldId, edit.text, {
          text: edit.text,
          inferred,
          assumption,
          evidenceRefs,
          jobRefs,
        });
        continue;
      }
      // Wording-only edits supply no new attribution. Keep the earlier line
      // with its own writtenText so the UI can identify its sources as historical.
      if (
        edit.evidenceRefs === undefined &&
        edit.jobRef === undefined &&
        edit.inferred === undefined &&
        edit.assumption === undefined &&
        previousLine
      )
        continue;
      const trimmedAssumption = edit.assumption?.trim() || null;
      const inferred =
        edit.inferred === false
          ? false
          : edit.inferred === true || Boolean(trimmedAssumption)
            ? true
            : (previousLine?.inferred ?? false);
      const assumption = inferred
        ? (trimmedAssumption ?? previousLine?.assumption ?? null)
        : null;
      record(edit.fieldId, edit.text, {
        text: edit.text,
        inferred,
        assumption,
        evidenceRefs: edit.evidenceRefs ?? previousLine?.evidenceRefs ?? [],
        jobRefs:
          edit.jobRef !== undefined
            ? [edit.jobRef]
            : (previousLine?.jobRefs ?? []),
      });
    }
  } else {
    const coreSkillSourcesByKey = new Map(
      (written.coreSkillSources ?? []).map((source) => [
        source.text.trim().toLowerCase(),
        source,
      ]),
    );
    const additionalSkillSourcesByKey = new Map(
      (written.additionalSkillSources ?? []).map((source) => [
        source.text.trim().toLowerCase(),
        source,
      ]),
    );
    for (const section of draft.sections) {
      if (section.kind === "summary") {
        record(`${section.id}:text`, section.text, written.summarySource);
      }
      if (
        (section.kind === "skills" || section.kind === "keywords") &&
        section.id !== "section_languages"
      ) {
        const isAdditional = section.id === "section_additional_skills";
        const preLocalized = isAdditional
          ? written.additionalSkills
          : written.coreSkills;
        const primarySources = isAdditional
          ? additionalSkillSourcesByKey
          : coreSkillSourcesByKey;
        const fallbackSources = isAdditional
          ? coreSkillSourcesByKey
          : additionalSkillSourcesByKey;
        section.bullets.forEach((bullet, index) => {
          if (!bullet.included) return;
          const preLocalizedKey = preLocalized[index]?.trim().toLowerCase();
          const currentKey = bullet.text.trim().toLowerCase();
          const matched =
            (preLocalizedKey
              ? primarySources.get(preLocalizedKey)
              : undefined) ??
            primarySources.get(currentKey) ??
            (preLocalizedKey
              ? fallbackSources.get(preLocalizedKey)
              : undefined) ??
            fallbackSources.get(currentKey);
          if (matched) {
            record(bullet.id, bullet.text, matched);
          }
        });
        continue;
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
    const writtenHeadline = draft.identity?.headline?.trim() ?? "";
    const recorded = recordedRole(writtenHeadline);
    const headlineChanged = Boolean(writtenHeadline) && !recorded;
    const writerHeadline = written.headlineSource;
    if (
      writtenHeadline &&
      writerHeadline &&
      writerHeadline.text.trim().toLowerCase() === writtenHeadline.toLowerCase()
    ) {
      const inferred =
        writerHeadline.inferred ||
        (request.searchPreferences.tailoringMode === "aggressive" &&
          headlineChanged);
      record("headline", writtenHeadline, {
        ...writerHeadline,
        inferred,
        assumption: inferred
          ? writerHeadline.assumption?.trim() ||
            fallbackHeadlineAssumption(writtenHeadline)
          : null,
        evidenceRefs:
          writerHeadline.evidenceRefs.length > 0
            ? writerHeadline.evidenceRefs
            : (recorded ?? fallbackHeadlineEvidenceRefs),
        jobRef:
          writerHeadline.jobRef ?? (headlineChanged ? "description" : null),
      });
    } else if (
      headlineChanged &&
      (request.searchPreferences.tailoringMode === "aggressive" ||
        Boolean(written.headline) ||
        Boolean(
          written.languagePresentation?.translations.some(
            (entry) => entry.id === "headline",
          ),
        ))
    ) {
      record("headline", writtenHeadline, {
        text: writtenHeadline,
        inferred: true,
        assumption: fallbackHeadlineAssumption(writtenHeadline),
        evidenceRefs: fallbackHeadlineEvidenceRefs,
        jobRef: "description",
      });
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
      ? [
          role.title,
          role.companyName,
          item.id === `experience:${role.id}:role` ? "Role dates" : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : project
        ? project.name
        : proof
          ? proof.title
          : item.id === "baseResume:text"
            ? "Base resume"
            : item.id === "profile:yearsExperience"
              ? "Profile · Career tenure"
              : item.id === "profile:headline"
                ? "Profile · Headline"
                : item.id === "profile:summary"
                  ? "Profile · Summary"
                  : item.id === "profile:skills"
                    ? "Profile · Skills"
                    : item.id.startsWith("language:")
                      ? "Profile · Language"
                      : item.id.startsWith("education:")
                        ? "Profile · Education"
                        : item.id.startsWith("certification:")
                          ? "Profile · Certification"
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
  if (written.revision && previousReview) {
    // A profile or listing may have been edited between writes. Never
    // silently rebind the old lines to the new wording under the same ID.
    const replaced = new Set(lines.map((line) => line.fieldId));
    const previous = previousReview;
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
    const ensureCarriedSource = (id: string, prefix: string) => {
      if (sources.some((item) => item.id === prefix + id)) return;
      const before = previous.sources.find((item) => item.id === prefix + id);
      if (before) sources.push(before);
    };
    for (const line of lines) {
      for (const id of line.evidenceRefs) ensureCarriedSource(id, "");
      for (const id of line.jobRefs) ensureCarriedSource(id, "job:");
    }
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
