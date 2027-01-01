import { renderSection } from "./resume-sections";
import { renderSummaryCallout } from "./resume-skill-sections";
import {
  type TemplateLayout,
  type TemplateRenderContext,
  joinRenderedSections,
  renderSectionCluster,
  renderCareerSnapshotSection,
  renderTechnicalSkillsInlineSection,
  renderTechnicalSkillsMatrixSection,
  renderLanguagesSection,
} from "./resume-template-context";
import {
  renderEngineeringSpecHeader,
  renderPortfolioHeader,
  renderLongformHeader,
  renderCareerPivotHeader,
} from "./resume-headers";

export function buildEngineeringSpecLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-technical_matrix",
    pageClassName: "page page-technical",
    bodyClassName: "body-grid body-grid-technical",
    headerMarkup: renderEngineeringSpecHeader(
      context.renderDocument,
      context.mode,
    ),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-spec-lead", [
        renderTechnicalSkillsMatrixSection(
          context,
          "section-technical-matrix section-spec-shell",
        ),
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-summary-tight section-spec-shell",
          context.mode,
        ),
      ]),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline section-spec-chronology",
        context.mode,
      ),
      renderSection(
        context.catalog.projectSection,
        "section-proof-led section-spec-projects",
        context.mode,
      ),
      renderSectionCluster("section-cluster section-spec-supporting", [
        renderSection(
          context.catalog.certificationSection,
          "section-credential-grid section-spec-shell",
          context.mode,
        ),
        renderSection(
          context.catalog.educationSection,
          "section-subtle-card section-spec-shell",
          context.mode,
        ),
        ...context.remainingSectionContent,
        renderLanguagesSection(context.catalog.languageSection, context.mode),
      ]),
    ]),
  };
}

export function buildPortfolioNarrativeLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-project_showcase",
    pageClassName: "page page-projects",
    bodyClassName: "body-grid body-grid-projects",
    headerMarkup: renderPortfolioHeader(context.renderDocument, context.mode),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-portfolio-hero", [
        renderSection(
          context.catalog.projectSection,
          "section-project-accent section-proof-led section-project-spotlight section-portfolio-highlight",
          context.mode,
        ),
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-portfolio-narrative",
          context.mode,
        ),
      ]),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline section-portfolio-chronology",
        context.mode,
      ),
      renderTechnicalSkillsMatrixSection(
        context,
        "section-surface-block section-portfolio-skills",
      ),
      renderSectionCluster("section-cluster section-portfolio-supporting", [
        renderSection(
          context.catalog.educationSection,
          "section-subtle-card",
          context.mode,
        ),
        renderSection(
          context.catalog.certificationSection,
          "section-subtle-card",
          context.mode,
        ),
        ...context.remainingSectionContent,
        renderLanguagesSection(context.catalog.languageSection, context.mode),
      ]),
    ]),
  };
}

export function buildLongformTimelineLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-timeline_longform",
    pageClassName: "page page-longform",
    bodyClassName: "body-grid body-grid-longform",
    headerMarkup: renderLongformHeader(context.renderDocument, context.mode),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-longform-orientation", [
        context.renderDocument.sectionOrder
          ? ""
          : renderCareerSnapshotSection(context),
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-summary-tight section-longform-summary",
          context.mode,
        ),
        renderTechnicalSkillsInlineSection(context, "section-longform-skills"),
      ]),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline section-longform-chronology",
        context.mode,
      ),
      renderSectionCluster("section-cluster section-longform-proof", [
        renderSection(
          context.catalog.projectSection,
          "section-proof-led section-proof-compact",
          context.mode,
        ),
        renderSection(
          context.catalog.certificationSection,
          "section-subtle-card section-subtle-card-tight",
          context.mode,
        ),
        renderSection(
          context.catalog.educationSection,
          "section-subtle-card section-subtle-card-tight",
          context.mode,
        ),
        ...context.remainingSectionContent,
        renderLanguagesSection(context.catalog.languageSection, context.mode),
      ]),
    ]),
  };
}

export function buildCareerPivotLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-career_pivot",
    pageClassName: "page page-pivot",
    bodyClassName: "body-grid body-grid-pivot",
    headerMarkup: renderCareerPivotHeader(context.renderDocument, context.mode),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-pivot-bridge", [
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-pivot-summary",
          context.mode,
        ),
        renderTechnicalSkillsMatrixSection(
          context,
          "section-surface-block section-pivot-skills",
        ),
      ]),
      renderSection(
        context.catalog.projectSection,
        "section-project-accent section-proof-led section-pivot-proof",
        context.mode,
      ),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline section-pivot-chronology",
        context.mode,
      ),
      renderSectionCluster("section-cluster section-pivot-supporting", [
        renderSection(
          context.catalog.certificationSection,
          "section-subtle-card",
          context.mode,
        ),
        renderSection(
          context.catalog.educationSection,
          "section-subtle-card",
          context.mode,
        ),
        ...context.remainingSectionContent,
        renderLanguagesSection(context.catalog.languageSection, context.mode),
      ]),
    ]),
  };
}
