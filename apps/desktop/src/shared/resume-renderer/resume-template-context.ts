import type { ResumeRenderDocument } from "@nestor/job-finder";
import type { RenderMode, RenderSection } from "./resume-markup";
import type { SectionCatalog } from "./resume-section-catalog";
import { escapeHtml } from "./resume-markup";
import { renderSection, renderInlineSection } from "./resume-sections";
import {
  renderSkillMatrixSection,
  renderSkillGroups,
} from "./resume-skill-sections";
import { buildSectionCatalog } from "./resume-section-catalog";

export interface TemplateLayout {
  templateClassName: string;
  pageClassName: string;
  bodyClassName: string;
  headerMarkup: string;
  bodyContent: string;
}

export type SkillGroup = {
  label?: string;
  values: ReadonlyArray<{ id: string; text: string }>;
  sectionId?: string | null;
};

export interface TemplateRenderContext {
  renderDocument: ResumeRenderDocument;
  catalog: SectionCatalog;
  mode: RenderMode;
  skillGroups: SkillGroup[];
  remainingSectionContent: string[];
}

export function joinRenderedSections(sections: readonly string[]): string {
  return sections.filter((section) => section.trim().length > 0).join("");
}

export function renderSectionCluster(
  className: string,
  sections: readonly string[],
): string {
  const content = joinRenderedSections(sections);

  if (!content) {
    return "";
  }

  return `<div class="${className}">${content}</div>`;
}

function countSectionEntries(section: RenderSection | null): number {
  return section?.entries.length ?? 0;
}

function countSectionBullets(section: RenderSection | null): number {
  return section?.bullets.length ?? 0;
}

export function renderCareerSnapshotSection(
  context: TemplateRenderContext,
): string {
  const formatSnapshotLabel = (
    singular: string,
    plural: string,
    value: number,
  ) => (value === 1 ? singular : plural);
  const snapshotValues = [
    {
      value: countSectionEntries(context.catalog.experienceSection),
      singularLabel: "Role",
      pluralLabel: "Roles",
    },
    {
      value: countSectionEntries(context.catalog.projectSection),
      singularLabel: "Project",
      pluralLabel: "Projects",
    },
    {
      value:
        countSectionBullets(context.catalog.coreSkillsSection) +
        countSectionBullets(context.catalog.additionalSkillsSection),
      singularLabel: "Skill signal",
      pluralLabel: "Skill signals",
    },
  ].filter((item) => item.value > 0);

  if (snapshotValues.length === 0) {
    return "";
  }

  return `
    <section class="section-block career-snapshot">
      <h3>Career Snapshot</h3>
      <ul class="snapshot-list">
        ${snapshotValues.map((item) => `<li><strong>${escapeHtml(String(item.value))}</strong><span>${escapeHtml(formatSnapshotLabel(item.singularLabel, item.pluralLabel, item.value))}</span></li>`).join("")}
      </ul>
    </section>
  `;
}

function skillsHeading(catalog: SectionCatalog): string {
  const label = (catalog.coreSkillsSection ?? catalog.additionalSkillsSection)
    ?.label;
  return !label || label === "Core Skills" || label === "Additional Skills"
    ? "Skills"
    : label;
}

export function renderTechnicalSkillsInlineSection(
  context: TemplateRenderContext,
  className?: string,
): string {
  return renderInlineSection({
    title: skillsHeading(context.catalog),
    mode: context.mode,
    groups: context.skillGroups,
    ...(className ? { className } : {}),
  });
}

export function renderTechnicalSkillsMatrixSection(
  context: TemplateRenderContext,
  className?: string,
): string {
  return renderSkillMatrixSection({
    title: skillsHeading(context.catalog),
    mode: context.mode,
    groups: context.skillGroups,
    ...(className ? { className } : {}),
  });
}

export function renderLanguagesSection(
  section: RenderSection | null,
  mode: RenderMode,
  className?: string,
): string {
  if (!section) {
    return "";
  }

  return renderInlineSection({
    title: section.label,
    mode,
    separator: " · ",
    groups: [{ values: section.bullets, sectionId: section.id }],
    ...(className ? { className } : {}),
  });
}

export function createTemplateRenderContext(input: {
  renderDocument: ResumeRenderDocument;
  mode: RenderMode;
}): TemplateRenderContext {
  const catalog = buildSectionCatalog(input.renderDocument);

  return {
    renderDocument: input.renderDocument,
    catalog,
    mode: input.mode,
    skillGroups: renderSkillGroups(input.renderDocument, catalog),
    remainingSectionContent: catalog.remainingSections.map((section) =>
      renderSection(section, undefined, input.mode),
    ),
  };
}
