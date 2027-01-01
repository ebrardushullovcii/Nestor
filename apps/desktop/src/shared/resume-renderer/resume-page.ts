import type { JobFinderSettings, ResumeTemplateId } from "@nestor/contracts";
import type { ResumeRenderDocument } from "@nestor/job-finder";
import { getLocalResumeTemplateDefinition } from "../job-finder-resume-catalog";
import {
  type ResumeRenderHtmlOptions,
  escapeHtml,
  formatFontFamily,
} from "./resume-markup";
import { buildTemplateLayout } from "./resume-layout";
import { renderResumePageStyles } from "./resume-page-styles";

export function renderResumeTemplateHtml(
  input: {
    renderDocument: ResumeRenderDocument;
    settings: JobFinderSettings;
    templateId: ResumeTemplateId;
  },
  options?: ResumeRenderHtmlOptions,
): string {
  const mode = options?.mode ?? "export";
  const catalogLayout = options?.catalogLayout ?? "thumbnail";
  const fontFamily = formatFontFamily(input.settings.fontPreset);
  const layout = buildTemplateLayout({
    ...input,
    mode,
  });
  const templateDefinition = getLocalResumeTemplateDefinition(input.templateId);
  const sharedStyles = renderResumePageStyles(fontFamily, mode, catalogLayout);

  const articleMarkup = `<article class="${layout.pageClassName} ${layout.templateClassName}" data-ats-safe="true">
      ${layout.headerMarkup}
      <div class="${layout.bodyClassName}">
        ${layout.bodyContent}
      </div>
    </article>`;

  const bodyClassName = [
    mode === "preview" ? "preview-body" : null,
    mode === "catalog" ? "catalog-body" : null,
    mode === "catalog" ? `catalog-body-${catalogLayout}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const catalogShellClassName = `catalog-shell catalog-shell-${catalogLayout}`;

  // The studio preview and the template catalog render this document inside a
  // srcdoc iframe. The renderer emits no script of its own, and this policy
  // makes that a guarantee the browser enforces: nothing in a resume - not
  // imported text, not a model rewrite - can execute in the frame, and the
  // frame loads no network resource. Blocking script here (rather than with a
  // `sandbox` attribute that has to keep `allow-same-origin` for the studio's
  // click-to-edit binding) also keeps the renderer console free of Chromium's
  // "Blocked script execution in 'about:srcdoc'" notice, which the host
  // emitted on every preview reload. The exported/print document is unchanged.
  const framedDocumentPolicy =
    mode === "preview" || mode === "catalog"
      ? `\n    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:;" />`
      : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />${framedDocumentPolicy}
    <title>${escapeHtml(input.renderDocument.fullName)} Resume</title>
    <meta name="resume-template" content="${escapeHtml(templateDefinition.label)}" />
    <style>
      ${sharedStyles}
    </style>
  </head>
  <body${bodyClassName ? ` class="${bodyClassName}"` : ""}>
    ${mode === "catalog" ? `<div class="${catalogShellClassName}">${articleMarkup}</div>` : mode === "preview" ? `<div class="preview-shell">${articleMarkup}</div>` : articleMarkup}
  </body>
</html>`;
}
