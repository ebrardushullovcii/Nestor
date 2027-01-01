import type { ResumeRenderDocument } from "@nestor/contracts";
import {
  PAGE_WIDTH_TWIPS,
  PAGE_HEIGHT_TWIPS,
  PAGE_MARGIN_TWIPS,
} from "./resume-docx-theme";
import { renderHeaderParagraphs } from "./resume-docx-header";
import { renderSectionParagraphs } from "./resume-docx-sections";
import {
  buildContentTypesXml,
  buildRootRelsXml,
  buildDocumentRelsXml,
  buildStylesXml,
  buildNumberingXml,
} from "./resume-docx-package-parts";

/**
 * Pure Office Open XML (`.docx`) part map for a rendered resume.
 * Kept free of ZIP/filesystem dependencies so `@nestor/job-finder` stays
 * runtime-agnostic and the desktop host packs it lazily with JSZip.
 */
type ResumeDocxPartPath =
  | "[Content_Types].xml"
  | "_rels/.rels"
  | "word/_rels/document.xml.rels"
  | "word/styles.xml"
  | "word/numbering.xml"
  | "word/document.xml";

type ResumeDocxParts = Record<ResumeDocxPartPath, string>;

export function buildResumeDocxParts(
  document: ResumeRenderDocument,
): ResumeDocxParts {
  const hyperlinks: Array<{ id: string; target: string }> = [];
  const registerHyperlink = (target: string): string => {
    const id = `rId${hyperlinks.length + 3}`;
    hyperlinks.push({ id, target });
    return id;
  };

  const paragraphs = [
    ...renderHeaderParagraphs(document, registerHyperlink),
    ...document.sections.flatMap(renderSectionParagraphs),
  ];

  const bodyContent = paragraphs.length > 0 ? paragraphs.join("") : "<w:p/>";
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>${bodyContent}<w:sectPr><w:pgSz w:w="${PAGE_WIDTH_TWIPS}" w:h="${PAGE_HEIGHT_TWIPS}"/><w:pgMar w:top="${PAGE_MARGIN_TWIPS}" w:right="${PAGE_MARGIN_TWIPS}" w:bottom="${PAGE_MARGIN_TWIPS}" w:left="${PAGE_MARGIN_TWIPS}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>
</w:document>`;

  return {
    "[Content_Types].xml": buildContentTypesXml(),
    "_rels/.rels": buildRootRelsXml(),
    "word/_rels/document.xml.rels": buildDocumentRelsXml(hyperlinks),
    "word/styles.xml": buildStylesXml(),
    "word/numbering.xml": buildNumberingXml(),
    "word/document.xml": documentXml,
  };
}
