import { renderSection } from "./resume-sections";
import { renderSummaryCallout } from "./resume-skill-sections";
import {
  type TemplateLayout,
  type TemplateRenderContext,
  joinRenderedSections,
  renderSectionCluster,
  renderTechnicalSkillsInlineSection,
  renderTechnicalSkillsMatrixSection,
  renderLanguagesSection,
} from "./resume-template-context";
import {
  renderClassicHeader,
  renderSwissAccentHeader,
  renderExecutiveHeader,
} from "./resume-headers";

export function buildSwissMinimalStandardLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-classic_ats",
    pageClassName: "page page-classic",
    bodyClassName: "body-grid body-grid-classic",
    headerMarkup: renderClassicHeader(context.renderDocument, context.mode),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-cluster-classic-intro", [
        renderSection(context.catalog.summarySection, undefined, context.mode),
        renderTechnicalSkillsInlineSection(context),
      ]),
      renderSection(context.catalog.experienceSection, undefined, context.mode),
      renderSection(context.catalog.projectSection, undefined, context.mode),
      renderSectionCluster("section-cluster section-cluster-classic-support", [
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
      ]),
      renderLanguagesSection(context.catalog.languageSection, context.mode),
    ]),
  };
}

export function buildSwissMinimalAccentLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-modern_split",
    pageClassName: "page page-modern",
    bodyClassName: "body-grid body-grid-modern",
    headerMarkup: renderSwissAccentHeader(context.renderDocument, context.mode),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-intro-band", [
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-summary-accent",
          context.mode,
        ),
        renderTechnicalSkillsMatrixSection(context, "section-surface-block"),
      ]),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline",
        context.mode,
      ),
      renderSection(
        context.catalog.projectSection,
        "section-project-accent section-proof-led section-project-spotlight",
        context.mode,
      ),
      renderSectionCluster("section-cluster section-cluster-supporting", [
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

export function buildExecutiveBriefDenseLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-compact_exec",
    pageClassName: "page page-compact",
    bodyClassName: "body-grid body-grid-compact",
    headerMarkup: renderExecutiveHeader(
      context.renderDocument,
      "dense",
      context.mode,
    ),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-executive-intro", [
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-summary-tight section-summary-elevated",
          context.mode,
        ),
        renderTechnicalSkillsInlineSection(
          context,
          "section-executive-rundown",
        ),
      ]),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline section-dense-chronology",
        context.mode,
      ),
      renderSection(
        context.catalog.projectSection,
        "section-proof-led section-proof-compact",
        context.mode,
      ),
      renderSectionCluster("section-cluster section-cluster-compact-support", [
        renderSection(
          context.catalog.educationSection,
          "section-subtle-card section-subtle-card-tight",
          context.mode,
        ),
        renderSection(
          context.catalog.certificationSection,
          "section-subtle-card section-subtle-card-tight",
          context.mode,
        ),
        ...context.remainingSectionContent,
        renderLanguagesSection(context.catalog.languageSection, context.mode),
      ]),
    ]),
  };
}

export function buildExecutiveBriefCredentialsLayout(
  context: TemplateRenderContext,
): TemplateLayout {
  return {
    templateClassName: "theme-credentials_focus",
    pageClassName: "page page-credentials",
    bodyClassName: "body-grid body-grid-credentials",
    headerMarkup: renderExecutiveHeader(
      context.renderDocument,
      "credentials",
      context.mode,
    ),
    bodyContent: joinRenderedSections([
      renderSectionCluster("section-cluster section-credential-spotlight", [
        renderSection(
          context.catalog.certificationSection,
          "section-credential-grid section-credential-spotlight-surface",
          context.mode,
        ),
        renderSection(
          context.catalog.educationSection,
          "section-credential-grid section-credential-spotlight-surface",
          context.mode,
        ),
      ]),
      renderSectionCluster("section-cluster section-executive-intro", [
        renderSummaryCallout(
          context.catalog.summarySection,
          "section-summary-tight section-summary-elevated",
          context.mode,
        ),
        renderTechnicalSkillsInlineSection(
          context,
          "section-executive-rundown",
        ),
      ]),
      renderSection(
        context.catalog.experienceSection,
        "section-timeline",
        context.mode,
      ),
      renderSection(
        context.catalog.projectSection,
        "section-proof-led",
        context.mode,
      ),
      renderSectionCluster("section-cluster section-cluster-supporting", [
        ...context.remainingSectionContent,
        renderLanguagesSection(context.catalog.languageSection, context.mode),
      ]),
    ]),
  };
}
