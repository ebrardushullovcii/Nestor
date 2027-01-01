import {
  getResumeEntryBulletTargetId,
  getResumeEntryFieldTargetId,
  getResumeSectionBulletTargetId,
  getResumeSectionTextTargetId,
  normalizeEmployerKey,
} from "@nestor/contracts";
import { extractProjectStatusFromSummary } from "../job-finder-resume-project-status";
import {
  ensureTerminalPunctuation,
  normalizeResumeTokenSpacing,
  presentEntryNarrative,
  stripBulletGlyphs,
} from "../job-finder-resume-narrative";
import {
  type RenderSection,
  type ResumeRenderHtmlOptions,
  withPreviewSelection,
  escapeHtml,
  renderPreviewAttributes,
} from "./resume-markup";
import { renderEntryHeading } from "./resume-entry-heading";

export function renderStructuredSection(input: {
  sectionId?: string;
  sectionKind?: RenderSection["kind"];
  title: string;
  proseBullets?: boolean;
  className?: string;
  mode?: "catalog" | "export" | "preview";
  text?: string | null;
  bullets?: ReadonlyArray<{ id: string; text: string }>;
  entries?: ReadonlyArray<{
    id: string;
    title: string | null;
    subtitle: string | null;
    location: string | null;
    dateRange: string | null;
    startDate?: string | null;
    endDate?: string | null;
    isCurrent?: boolean;
    heading: string | null;
    summary: string | null;
    bullets: Array<{ id: string; text: string }>;
  }>;
}): string {
  const bullets = (input.bullets ?? [])
    .map((bullet) => ({
      ...bullet,
      text:
        input.proseBullets === false
          ? stripBulletGlyphs(bullet.text)
          : ensureTerminalPunctuation(stripBulletGlyphs(bullet.text)),
    }))
    .filter((bullet) => bullet.text.length > 0);
  const isProjectSection = input.sectionKind === "projects";
  const isExperienceSection = input.sectionKind === "experience";
  const rawEntries = input.entries ?? [];
  const employerKeys = isExperienceSection
    ? rawEntries.map((entry) =>
        entry.subtitle?.trim() ? normalizeEmployerKey(entry.subtitle) : "",
      )
    : [];
  const entries = rawEntries.map((entry, index) => {
    const projectStatus = isProjectSection
      ? extractProjectStatusFromSummary(entry.summary, entry.bullets.length > 0)
      : { status: null, summary: entry.summary };
    const narrative = presentEntryNarrative(
      { ...entry, summary: projectStatus.summary },
      { isProject: isProjectSection },
    );
    const groupedWithPrevious = Boolean(
      isExperienceSection &&
      index > 0 &&
      employerKeys[index] &&
      employerKeys[index] === employerKeys[index - 1] &&
      entry.title?.trim(),
    );
    const headingOnly =
      !narrative.summary &&
      narrative.bullets.length === 0 &&
      !narrative.techStack;
    return {
      ...entry,
      ...narrative,
      projectStatus: projectStatus.status,
      groupedWithPrevious,
      headingOnly,
    };
  });
  const hasContent =
    Boolean(input.text) || bullets.length > 0 || entries.length > 0;

  if (!hasContent) {
    return "";
  }

  return `
    <section class="section-block${input.className ? ` ${input.className}` : ""}"${renderPreviewAttributes(
      {
        ...withPreviewSelection({
          mode: input.mode ?? "export",
          sectionId: input.sectionId ?? null,
        }),
      },
    )}>
      <h3>${escapeHtml(input.title)}</h3>
      ${
        input.text
          ? `<p${renderPreviewAttributes({
              ...withPreviewSelection({
                mode: input.mode ?? "export",
                sectionId: input.sectionId ?? null,
                targetId: input.sectionId
                  ? getResumeSectionTextTargetId(input.sectionId)
                  : null,
              }),
            })}>${escapeHtml(
              ensureTerminalPunctuation(
                normalizeResumeTokenSpacing(input.text).trim(),
              ),
            )}</p>`
          : ""
      }
      ${entries
        .map(
          (entry) => `
            <article class="entry-block${entry.groupedWithPrevious ? " entry-grouped-role" : ""}${entry.headingOnly ? " entry-heading-only" : ""}"${renderPreviewAttributes(
              {
                ...withPreviewSelection({
                  mode: input.mode ?? "export",
                  sectionId: input.sectionId ?? null,
                  entryId: entry.id,
                }),
              },
            )}>
              ${
                input.sectionId
                  ? renderEntryHeading({
                      title: entry.title,
                      subtitle: entry.subtitle,
                      suppressSubtitle: entry.groupedWithPrevious,
                      location: entry.location,
                      dateRange: entry.dateRange,
                      status: entry.projectStatus,
                      startDate: entry.startDate,
                      endDate: entry.endDate,
                      isCurrent: entry.isCurrent,
                      heading: entry.heading,
                      mode: input.mode ?? "export",
                      sectionId: input.sectionId,
                      entryId: entry.id,
                    })
                  : ""
              }
              ${
                entry.summary && input.sectionId
                  ? `<p class="entry-summary"${renderPreviewAttributes({
                      ...withPreviewSelection({
                        mode: input.mode ?? "export",
                        sectionId: input.sectionId,
                        entryId: entry.id,
                        targetId: getResumeEntryFieldTargetId(
                          input.sectionId,
                          entry.id,
                          "summary",
                        ),
                      }),
                    })}>${escapeHtml(entry.summary).replace(/\n/gu, "<br />")}</p>`
                  : ""
              }
              ${
                entry.bullets.length > 0
                  ? `<ul class="resume-bullet-list">${entry.bullets
                      .map(
                        (bullet) =>
                          `<li${renderPreviewAttributes({
                            ...withPreviewSelection({
                              mode: input.mode ?? "export",
                              sectionId: input.sectionId ?? null,
                              entryId: entry.id,
                              targetId: input.sectionId
                                ? bullet.derivedFromSummary
                                  ? getResumeEntryFieldTargetId(
                                      input.sectionId,
                                      entry.id,
                                      "summary",
                                    )
                                  : getResumeEntryBulletTargetId(
                                      input.sectionId,
                                      entry.id,
                                      bullet.id,
                                    )
                                : null,
                            }),
                          })}>${escapeHtml(bullet.text)}</li>`,
                      )
                      .join("")}</ul>`
                  : ""
              }
              ${
                entry.techStack && input.sectionId
                  ? `<p class="entry-tech-stack"${renderPreviewAttributes({
                      ...withPreviewSelection({
                        mode: input.mode ?? "export",
                        sectionId: input.sectionId,
                        entryId: entry.id,
                        targetId: getResumeEntryFieldTargetId(
                          input.sectionId,
                          entry.id,
                          "summary",
                        ),
                      }),
                    })}>${
                      entry.techStack.label
                        ? `<span class="entry-tech-stack-label">${escapeHtml(entry.techStack.label)}:</span> `
                        : ""
                    }${escapeHtml(entry.techStack.text)}</p>`
                  : ""
              }
            </article>
          `,
        )
        .join("\n")}
      ${
        bullets.length > 0
          ? `<ul class="resume-bullet-list">${bullets
              .map(
                (bullet) =>
                  `<li${renderPreviewAttributes({
                    ...withPreviewSelection({
                      mode: input.mode ?? "export",
                      sectionId: input.sectionId ?? null,
                      targetId: input.sectionId
                        ? getResumeSectionBulletTargetId(
                            input.sectionId,
                            bullet.id,
                          )
                        : null,
                    }),
                  })}>${escapeHtml(bullet.text)}</li>`,
              )
              .join("")}</ul>`
          : ""
      }
    </section>
  `;
}

export function renderSection(
  section: RenderSection | null,
  className?: string,
  mode: ResumeRenderHtmlOptions["mode"] = "export",
): string {
  if (!section) {
    return "";
  }

  const payload = {
    sectionId: section.id,
    sectionKind: section.kind,
    title: section.label,
    proseBullets: section.kind !== "skills" && section.kind !== "keywords",
    mode,
    text: section.text,
    bullets: section.bullets,
    entries: section.entries,
  } satisfies {
    sectionId: string;
    sectionKind: RenderSection["kind"];
    title: string;
    proseBullets: boolean;
    mode: "catalog" | "export" | "preview" | undefined;
    text: string | null;
    bullets: Array<{ id: string; text: string }>;
    entries: ReadonlyArray<{
      id: string;
      title: string | null;
      subtitle: string | null;
      location: string | null;
      dateRange: string | null;
      startDate?: string | null;
      endDate?: string | null;
      isCurrent?: boolean;
      heading: string | null;
      summary: string | null;
      bullets: Array<{ id: string; text: string }>;
    }>;
  };

  return renderStructuredSection(
    className
      ? {
          ...payload,
          className,
        }
      : payload,
  );
}

export function renderInlineSection(input: {
  title: string;
  separator?: string;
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

  // One paragraph for the whole line: separate <p> blocks let a PDF parser
  // read the last core skill and the first additional skill as one phrase.
  const values = groups.flatMap((group) =>
    group.values.map((value) => ({
      value,
      sectionId: group.sectionId ?? null,
    })),
  );

  return `
    <section class="section-block inline-section${input.className ? ` ${input.className}` : ""}">
      <h3>${escapeHtml(input.title)}</h3>
      <div class="inline-lines">
        <p${renderPreviewAttributes({
          ...withPreviewSelection({
            mode: input.mode ?? "export",
            sectionId: values[0]?.sectionId ?? null,
          }),
        })}>${values
          .map(
            ({ value, sectionId }) =>
              `<span${renderPreviewAttributes({
                ...withPreviewSelection({
                  mode: input.mode ?? "export",
                  sectionId,
                  targetId: sectionId
                    ? getResumeSectionBulletTargetId(sectionId, value.id)
                    : null,
                }),
              })}>${escapeHtml(value.text)}</span>`,
          )
          .join(input.separator ?? ", ")}</p>
      </div>
    </section>
  `;
}
