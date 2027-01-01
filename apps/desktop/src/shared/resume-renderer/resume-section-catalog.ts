import type { ResumeRenderDocument } from "@nestor/job-finder";
import type { RenderSection } from "./resume-markup";

export interface SectionCatalog {
  summarySection: RenderSection | null;
  experienceSection: RenderSection | null;
  projectSection: RenderSection | null;
  educationSection: RenderSection | null;
  certificationSection: RenderSection | null;
  coreSkillsSection: RenderSection | null;
  additionalSkillsSection: RenderSection | null;
  languageSection: RenderSection | null;
  remainingSections: RenderSection[];
}

export function buildSectionCatalog(
  renderDocument: ResumeRenderDocument,
): SectionCatalog {
  const summarySection =
    renderDocument.sections.find((section) => section.kind === "summary") ??
    null;
  const experienceSection =
    renderDocument.sections.find((section) => section.kind === "experience") ??
    null;
  const projectSection =
    renderDocument.sections.find((section) => section.kind === "projects") ??
    null;
  const educationSection =
    renderDocument.sections.find((section) => section.kind === "education") ??
    null;
  const certificationSection =
    renderDocument.sections.find(
      (section) => section.kind === "certifications",
    ) ?? null;
  const coreSkillsSection =
    renderDocument.sections.find(
      (section) =>
        section.id === "section_core_skills" || section.id === "section_skills",
    ) ?? null;
  const additionalSkillsSection =
    renderDocument.sections.find(
      (section) => section.id === "section_additional_skills",
    ) ?? null;
  const languageSection =
    renderDocument.sections.find(
      (section) => section.id === "section_languages",
    ) ?? null;
  const knownSectionIds = new Set(
    [
      summarySection,
      experienceSection,
      projectSection,
      educationSection,
      certificationSection,
      coreSkillsSection,
      additionalSkillsSection,
      languageSection,
    ]
      .filter((section): section is RenderSection => section !== null)
      .map((section) => section.id),
  );

  return {
    summarySection,
    experienceSection,
    projectSection,
    educationSection,
    certificationSection,
    coreSkillsSection,
    additionalSkillsSection,
    languageSection,
    remainingSections: renderDocument.sections.filter(
      (section) =>
        section.kind !== "keywords" && !knownSectionIds.has(section.id),
    ),
  };
}
