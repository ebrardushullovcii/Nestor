import type { ResumeTemplateId } from "@nestor/contracts";
import type { ResumeRenderDocument } from "@nestor/job-finder";
import { renderResumeTemplateHtml } from "./resume-page";

const catalogPreviewDocument: ResumeRenderDocument = {
  fullName: "John Doe",
  headline: "Senior platform engineer",
  location: "Austin, TX",
  contactItems: [{ field: "email", text: "john@example.com | john-doe.dev" }],
  sections: [
    {
      id: "section_summary",
      kind: "summary",
      label: "Summary",
      text: "Builds reliable developer platforms and internal hiring tools that remove manual operational drag.",
      bullets: [],
      entries: [],
    },
    {
      id: "section_core_skills",
      kind: "skills",
      label: "Core Skills",
      text: null,
      bullets: [
        { id: "preview_skill_1", text: "TypeScript" },
        { id: "preview_skill_2", text: "Distributed Systems" },
        { id: "preview_skill_3", text: "AWS" },
        { id: "preview_skill_4", text: "React" },
      ],
      entries: [],
    },
    {
      id: "section_additional_skills",
      kind: "skills",
      label: "Additional Skills",
      text: null,
      bullets: [
        { id: "preview_add_skill_1", text: "Playwright" },
        { id: "preview_add_skill_2", text: "CI/CD" },
      ],
      entries: [],
    },
    {
      id: "section_experience",
      kind: "experience",
      label: "Experience",
      text: null,
      bullets: [],
      entries: [
        {
          id: "entry_preview_experience",
          title: "Senior platform engineer",
          subtitle: "Northstar",
          location: null,
          dateRange: "2021 - Present",
          startDate: "2021",
          endDate: null,
          isCurrent: true,
          heading: "Senior platform engineer | Northstar | 2021 - Present",
          summary:
            "Leads platform reliability, workflow automation, and internal developer tooling.",
          bullets: [
            {
              id: "preview_exp_bullet_1",
              text: "Cut deployment rollback time by 43% through safer release automation.",
            },
          ],
        },
        {
          id: "entry_preview_experience_previous",
          title: "Software engineer",
          subtitle: "Beacon Labs",
          location: null,
          dateRange: "2018 - 2021",
          startDate: "2018",
          endDate: "2021",
          isCurrent: false,
          heading: "Software engineer | Beacon Labs | 2018 - 2021",
          summary:
            "Shipped customer-facing product workflows and API integrations for growth teams.",
          bullets: [],
        },
      ],
    },
    {
      id: "section_projects",
      kind: "projects",
      label: "Projects",
      text: null,
      bullets: [],
      entries: [
        {
          id: "entry_preview_project",
          title: "Interview copilot",
          subtitle: "Technical lead",
          location: null,
          dateRange: null,
          startDate: null,
          endDate: null,
          isCurrent: false,
          heading: "Interview copilot | Technical lead",
          summary:
            "Built an interview prep workspace with typed prompts, scoring, and export flows.",
          bullets: [
            {
              id: "preview_project_bullet_1",
              text: "Increased weekly returning users by 28%.",
            },
          ],
        },
        {
          id: "entry_preview_project_second",
          title: "Hiring pipeline analytics",
          subtitle: "Builder",
          location: null,
          dateRange: null,
          startDate: null,
          endDate: null,
          isCurrent: false,
          heading: "Hiring pipeline analytics | Builder",
          summary:
            "Created dashboards that surfaced interview bottlenecks and approval lag.",
          bullets: [],
        },
      ],
    },
    {
      id: "section_certifications",
      kind: "certifications",
      label: "Certifications",
      text: null,
      bullets: [],
      entries: [
        {
          id: "entry_preview_certification",
          title: "AWS Certified Developer",
          subtitle: "Amazon Web Services",
          location: null,
          dateRange: "2024",
          startDate: "2024",
          endDate: null,
          isCurrent: false,
          heading: "AWS Certified Developer | Amazon Web Services | 2024",
          summary: null,
          bullets: [
            {
              id: "preview_cert_bullet_1",
              text: "Validated cloud delivery and systems operations depth.",
            },
          ],
        },
      ],
    },
    {
      id: "section_education",
      kind: "education",
      label: "Education",
      text: null,
      bullets: [],
      entries: [
        {
          id: "entry_preview_education",
          title: "BSc Computer Science",
          subtitle: "University of Texas",
          location: null,
          dateRange: "2018",
          startDate: "2018",
          endDate: null,
          isCurrent: false,
          heading: "BSc Computer Science | University of Texas | 2018",
          summary: null,
          bullets: [
            {
              id: "preview_edu_bullet_1",
              text: "Focused on distributed systems and human-centered tooling.",
            },
          ],
        },
      ],
    },
    {
      id: "section_languages",
      kind: "skills",
      label: "Languages",
      text: null,
      bullets: [
        { id: "preview_lang_1", text: "English - Native" },
        { id: "preview_lang_2", text: "Spanish - Professional" },
      ],
      entries: [],
    },
  ],
};

export function renderResumeTemplateCatalogPreviewHtml(
  templateId: ResumeTemplateId,
  options?: { layout?: "thumbnail" | "panel" },
): string {
  return renderResumeTemplateHtml(
    {
      renderDocument: catalogPreviewDocument,
      templateId,
      settings: {
        resumeFormat: "pdf",
        resumeTemplateId: templateId,
        fontPreset: "inter_requisite",
        appearanceTheme: "system",
        humanReviewRequired: true,
        allowAutoSubmitOverride: false,
      },
    },
    { mode: "catalog", catalogLayout: options?.layout ?? "thumbnail" },
  );
}
