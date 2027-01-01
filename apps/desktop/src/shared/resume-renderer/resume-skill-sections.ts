import { getResumeSectionBulletTargetId } from "@nestor/contracts";
import type { ResumeRenderDocument } from "@nestor/job-finder";
import {
  type RenderSection,
  type ResumeRenderHtmlOptions,
  withPreviewSelection,
  escapeHtml,
  renderPreviewAttributes,
} from "./resume-markup";
import { renderStructuredSection } from "./resume-sections";

import type { SectionCatalog } from "./resume-section-catalog";
export type SkillGroup = {
  label?: string;
  values: ReadonlyArray<{ id: string; text: string }>;
  sectionId?: string | null;
};

export function renderSkillMatrixSection(input: {
  title: string;
  className?: string;
  mode?: "catalog" | "export" | "preview";
  groups: ReadonlyArray<{
    label?: string;
    values: ReadonlyArray<{ id: string; text: string }>;
    sectionId?: string | null;
  }>;
}): string {
  const groups = input.groups.filter((group) => group.values.length > 0);

  if (groups.length === 0) {
    return "";
  }

  const hasLabels = groups.some((group) => Boolean(group.label));
  if (!hasLabels) {
    const mergedValues = groups.flatMap((group) =>
      group.values.map((value) => ({
        value,
        sectionId: group.sectionId ?? null,
      })),
    );
    return `
    <section class="section-block skill-matrix${input.className ? ` ${input.className}` : ""}">
      <h3>${escapeHtml(input.title)}</h3>
      <div class="skill-groups">
        <div class="skill-group"${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: mergedValues[0]?.sectionId ?? null,
          }),
        })}>
          <ul class="skill-pill-list">${mergedValues
            .map(
              ({ value, sectionId }, index) =>
                `<li${renderPreviewAttributes({
                  ...withPreviewSelection({
                    mode: input.mode ?? "export",
                    sectionId,
                    targetId: sectionId
                      ? getResumeSectionBulletTargetId(sectionId, value.id)
                      : null,
                  }),
                })}>${escapeHtml(value.text)}${index < mergedValues.length - 1 ? "," : ""}</li>`,
            )
            .join(" ")}</ul>
        </div>
      </div>
    </section>
  `;
  }

  return `
    <section class="section-block skill-matrix${input.className ? ` ${input.className}` : ""}">
      <h3>${escapeHtml(input.title)}</h3>
      <div class="skill-groups">
        ${groups
          .map(
            (group) => `
              <div class="skill-group"${renderPreviewAttributes({
                ...withPreviewSelection({
                  mode: input.mode ?? "export",
                  sectionId: group.sectionId ?? null,
                }),
              })}>
                ${group.label ? `<p class="skill-group-label">${escapeHtml(group.label)}</p>` : ""}
                <ul class="skill-pill-list">${group.values
                  .map(
                    (value, index) =>
                      `<li${renderPreviewAttributes({
                        ...withPreviewSelection({
                          mode: input.mode ?? "export",
                          sectionId: group.sectionId ?? null,
                          targetId: group.sectionId
                            ? getResumeSectionBulletTargetId(
                                group.sectionId,
                                value.id,
                              )
                            : null,
                        }),
                      })}>${escapeHtml(value.text)}${index < group.values.length - 1 ? "," : ""}</li>`,
                  )
                  .join(" ")}</ul>
              </div>
            `,
          )
          .join("")}
      </div>
    </section>
  `;
}

export function renderSummaryCallout(
  section: RenderSection | null,
  className?: string,
  mode: ResumeRenderHtmlOptions["mode"] = "export",
): string {
  if (!section) {
    return "";
  }

  return renderStructuredSection({
    sectionId: section.id,
    title: section.label,
    className: `section-summary-callout${className ? ` ${className}` : ""}`,
    mode,
    text: section.text,
    bullets: section.bullets,
    entries: section.entries,
  });
}

export function renderSkillGroups(
  document: ResumeRenderDocument,
  catalog: SectionCatalog,
): SkillGroup[] {
  // The template places one Skills block. Keep the saved order and edit
  // targets of the groups inside it, even when other sections separate them.
  return document.sections
    .filter(
      (section) =>
        section === catalog.coreSkillsSection ||
        section === catalog.additionalSkillsSection,
    )
    .map((section) => ({ values: section.bullets, sectionId: section.id }))
    .filter((group) => group.values.length > 0);
}
