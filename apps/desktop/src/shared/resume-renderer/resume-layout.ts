import type { ResumeTemplateId } from "@nestor/contracts";
import type { ResumeRenderDocument } from "@nestor/job-finder";
import type { RenderSection } from "./resume-markup";
import { renderSection } from "./resume-sections";
import {
  type TemplateLayout,
  joinRenderedSections,
  renderCareerSnapshotSection,
  createTemplateRenderContext,
} from "./resume-template-context";
import {
  buildSwissMinimalStandardLayout,
  buildSwissMinimalAccentLayout,
  buildExecutiveBriefDenseLayout,
  buildExecutiveBriefCredentialsLayout,
} from "./resume-column-layouts";
import {
  buildEngineeringSpecLayout,
  buildPortfolioNarrativeLayout,
  buildLongformTimelineLayout,
  buildCareerPivotLayout,
} from "./resume-narrative-layouts";

export function buildTemplateLayout(input: {
  renderDocument: ResumeRenderDocument;
  templateId: ResumeTemplateId;
  mode?: "catalog" | "export" | "preview";
}): TemplateLayout {
  const context = createTemplateRenderContext({
    renderDocument: input.renderDocument,
    mode: input.mode ?? "export",
  });

  const layout = templateBuilder(input.templateId);
  if (input.renderDocument.sectionOrder !== "manual") return layout(context);

  // Use each template's own section treatment, but let the editor place
  // the blocks. Only adjacent skill lists can share a heading in this mode.
  const groups: RenderSection[][] = [];
  const isSkillList = (section: RenderSection) =>
    section === context.catalog.coreSkillsSection ||
    section === context.catalog.additionalSkillsSection;
  for (const section of input.renderDocument.sections) {
    const previous = groups.at(-1);
    if (previous?.[0] && isSkillList(previous[0]) && isSkillList(section))
      previous.push(section);
    else groups.push([section]);
  }
  const renderGroup = (sections: RenderSection[]) => {
    if (sections[0]?.kind === "keywords")
      return renderSection(sections[0], undefined, context.mode);
    const part = createTemplateRenderContext({
      renderDocument: { ...input.renderDocument, sections },
      mode: context.mode,
    });
    return layout(part).bodyContent;
  };
  const shell = layout(
    createTemplateRenderContext({
      renderDocument: { ...input.renderDocument, sections: [] },
      mode: context.mode,
    }),
  );
  return {
    ...shell,
    bodyContent: joinRenderedSections([
      input.templateId === "timeline_longform"
        ? renderCareerSnapshotSection(context)
        : "",
      ...groups.map(renderGroup),
    ]),
  };
}

function templateBuilder(templateId: ResumeTemplateId) {
  switch (templateId) {
    case "compact_exec":
      return buildExecutiveBriefDenseLayout;
    case "modern_split":
      return buildSwissMinimalAccentLayout;
    case "technical_matrix":
      return buildEngineeringSpecLayout;
    case "project_showcase":
      return buildPortfolioNarrativeLayout;
    case "credentials_focus":
      return buildExecutiveBriefCredentialsLayout;
    case "timeline_longform":
      return buildLongformTimelineLayout;
    case "career_pivot":
      return buildCareerPivotLayout;
    case "classic_ats":
    default:
      return buildSwissMinimalStandardLayout;
  }
}
