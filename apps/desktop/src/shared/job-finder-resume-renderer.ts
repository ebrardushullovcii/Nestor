import {
  normalizeResumeTokenSpacing,
  presentEntryNarrative,
  stripBulletGlyphs,
} from "./job-finder-resume-narrative";

export {
  normalizeResumeTokenSpacing,
  presentEntryNarrative,
  stripBulletGlyphs,
};

export { listLocalResumeTemplates } from "./job-finder-resume-catalog";
export { renderResumeTemplateCatalogPreviewHtml } from "./resume-renderer/resume-catalog-preview";
export {
  escapeHtml,
  renderCoverLetterHtml,
  sanitizeSegment,
} from "./resume-renderer/resume-markup";
export { renderResumeTemplateHtml } from "./resume-renderer/resume-page";
