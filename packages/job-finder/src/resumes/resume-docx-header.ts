import type { ResumeRenderDocument } from "@nestor/contracts";
import { COLOR_MUTED, COLOR_SEPARATOR } from "./resume-docx-theme";
import {
  escapeXml,
  renderTextRun,
  renderParagraph,
} from "./resume-docx-paragraphs";
function formatContactLabel(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//iu, "")
    .replace(/^www\./iu, "")
    .replace(/\/$/u, "");
}

function parseHttpUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function renderHeaderParagraphs(
  document: ResumeRenderDocument,
  registerHyperlink: (url: string) => string,
): string[] {
  const paragraphs: string[] = [];
  const fullName = document.fullName.trim();
  const headline = document.headline?.trim() || null;
  const location = document.location?.trim() || null;

  const contactRuns: string[] = [];
  const appendContactSeparator = () => {
    if (contactRuns.length > 0) {
      contactRuns.push(
        renderTextRun("  ·  ", { color: COLOR_SEPARATOR, sizeHalfPoints: 19 }),
      );
    }
  };

  if (location) {
    contactRuns.push(
      renderTextRun(location, { color: COLOR_MUTED, sizeHalfPoints: 19 }),
    );
  }

  for (const item of document.contactItems) {
    const raw = item.text.trim();
    if (!raw) continue;
    appendContactSeparator();
    const isLinkField =
      item.field.endsWith("Url") || item.field === "additionalLinks";
    const href = isLinkField ? parseHttpUrl(raw) : null;
    if (href) {
      const rId = registerHyperlink(href);
      contactRuns.push(
        `<w:hyperlink r:id="${escapeXml(rId)}">${renderTextRun(
          formatContactLabel(raw),
          { characterStyle: "Hyperlink", sizeHalfPoints: 19 },
        )}</w:hyperlink>`,
      );
    } else {
      contactRuns.push(
        renderTextRun(isLinkField ? formatContactLabel(raw) : raw, {
          color: COLOR_MUTED,
          sizeHalfPoints: 19,
        }),
      );
    }
  }

  const hasContacts = contactRuns.length > 0;
  if (fullName) {
    paragraphs.push(
      renderParagraph(renderTextRun(fullName), {
        styleId: "ResumeName",
        keepNext: Boolean(headline || hasContacts),
      }),
    );
  }
  if (headline) {
    paragraphs.push(
      renderParagraph(renderTextRun(headline), {
        styleId: "ResumeHeadline",
        keepNext: hasContacts,
      }),
    );
  }
  if (hasContacts) {
    paragraphs.push(
      renderParagraph(contactRuns.join(""), { styleId: "ResumeContact" }),
    );
  }
  return paragraphs;
}
