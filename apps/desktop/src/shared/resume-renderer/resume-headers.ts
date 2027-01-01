import type { ResumePreviewIdentityField } from "@nestor/contracts";
import type { ResumeRenderDocument } from "@nestor/job-finder";
import { type RenderMode, renderIdentityFieldTag } from "./resume-markup";

function renderIdentityMeta(
  values: ReadonlyArray<{ field: ResumePreviewIdentityField; text: string }>,
  className: string,
  mode: RenderMode,
  containerTag: "div" | "ul" = "div",
): string {
  if (values.length === 0) {
    return "";
  }

  const isStacked = className.split(/\s+/u).includes("meta-stack");
  const separator = '<span class="meta-sep" aria-hidden="true">·</span>';

  if (containerTag === "ul") {
    return `<ul class="${className}">${values
      .map((value, index) => {
        const item = renderIdentityFieldTag({
          mode,
          field: value.field,
          tagName: "span",
          text: value.text,
        });
        return `<li>${item}${index < values.length - 1 ? ` ${separator}` : ""}</li>`;
      })
      .join(" ")}</ul>`;
  }

  if (isStacked) {
    return `<div class="${className}">${values
      .map((value) =>
        renderIdentityFieldTag({
          mode,
          field: value.field,
          tagName: "span",
          text: value.text,
        }),
      )
      .join("")}</div>`;
  }

  // A normal space collapses at a line break, including on centred lines.
  // Paint the dot on that space so it disappears with it in print and preview.
  return `<div class="${className}">${values
    .map((value) => {
      const item = renderIdentityFieldTag({
        mode,
        field: value.field,
        tagName: "span",
        text: value.text,
      });
      return `<span class="meta-item">${item}</span>`;
    })
    .join('<span class="meta-sep" aria-hidden="true"> </span>')}</div>`;
}

function buildHeaderIdentityValues(
  renderDocument: ResumeRenderDocument,
): Array<{ field: ResumePreviewIdentityField; text: string }> {
  return [
    renderDocument.location
      ? {
          field: "location" as const,
          text: renderDocument.location,
        }
      : null,
    ...renderDocument.contactItems,
  ].filter(
    (value): value is { field: ResumePreviewIdentityField; text: string } =>
      Boolean(value),
  );
}

export function renderClassicHeader(
  renderDocument: ResumeRenderDocument,
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-classic">
      ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name", text: renderDocument.fullName })}
      ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline", text: renderDocument.headline }) : ""}
      ${renderIdentityMeta(contactValues, "meta", mode)}
    </header>`;
}

export function renderSwissAccentHeader(
  renderDocument: ResumeRenderDocument,
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-swiss-accent">
      <div class="identity-block">
        ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name name-left", text: renderDocument.fullName })}
        ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline headline-left", text: renderDocument.headline }) : ""}
      </div>
      ${renderIdentityMeta(contactValues, "meta meta-left", mode)}
    </header>`;
}

export function renderExecutiveHeader(
  renderDocument: ResumeRenderDocument,
  variant: "credentials" | "dense",
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-executive${variant === "credentials" ? " header-executive-credentials" : ""}">
      <div class="identity-block identity-block-tight">
        ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name", text: renderDocument.fullName })}
        ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline headline-executive", text: renderDocument.headline }) : ""}
      </div>
      ${renderIdentityMeta(contactValues, "meta-pill-list", mode, "ul")}
    </header>`;
}

export function renderEngineeringSpecHeader(
  renderDocument: ResumeRenderDocument,
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-spec">
      <div class="header-spec-shell">
        <div class="identity-block">
          ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name name-left", text: renderDocument.fullName })}
          ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline headline-left headline-spec", text: renderDocument.headline }) : ""}
        </div>
        ${renderIdentityMeta(contactValues, "meta-stack", mode)}
      </div>
    </header>`;
}

export function renderPortfolioHeader(
  renderDocument: ResumeRenderDocument,
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-portfolio">
      <div class="identity-block">
        ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name name-left", text: renderDocument.fullName })}
        ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline headline-left headline-portfolio", text: renderDocument.headline }) : ""}
      </div>
      ${renderIdentityMeta(contactValues, "meta-pill-list meta-pill-list-left meta-pill-list-warm", mode, "ul")}
    </header>`;
}

export function renderLongformHeader(
  renderDocument: ResumeRenderDocument,
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-longform">
      <div class="identity-block">
        ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name name-left name-longform", text: renderDocument.fullName })}
        ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline headline-left headline-longform", text: renderDocument.headline }) : ""}
      </div>
      ${renderIdentityMeta(contactValues, "meta meta-left meta-longform", mode)}
    </header>`;
}

export function renderCareerPivotHeader(
  renderDocument: ResumeRenderDocument,
  mode: RenderMode,
): string {
  const contactValues = buildHeaderIdentityValues(renderDocument);

  return `<header class="header header-pivot">
      <div class="identity-block identity-block-pivot">
        ${renderIdentityFieldTag({ mode, field: "fullName", tagName: "h1", className: "name name-left name-pivot", text: renderDocument.fullName })}
        ${renderDocument.headline ? renderIdentityFieldTag({ mode, field: "headline", tagName: "p", className: "headline headline-left headline-pivot", text: renderDocument.headline }) : ""}
      </div>
      ${renderIdentityMeta(contactValues, "meta-pill-list meta-pill-list-left meta-pill-list-pivot", mode, "ul")}
    </header>`;
}
