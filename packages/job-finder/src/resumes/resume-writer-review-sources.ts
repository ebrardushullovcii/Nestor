import type { CreateResumeDraftInput } from "@nestor/ai-providers";
import type { ResumeWriterReview } from "@nestor/contracts";
import { buildResumeGenerationEvidenceCatalog } from "@nestor/ai-providers";

export function collectWriterReviewSources(
  request: CreateResumeDraftInput,
  lines: ResumeWriterReview["lines"],
) {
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
  return sources;
}

export function carryWriterReviewSources(
  lines: ResumeWriterReview["lines"],
  sources: ResumeWriterReview["sources"],
  previous: ResumeWriterReview,
) {
  // A profile or listing may have been edited between writes. Never
  // silently rebind the old lines to the new wording under the same ID.
  const replaced = new Set(lines.map((line) => line.fieldId));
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
