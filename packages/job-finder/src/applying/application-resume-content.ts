import type { ResumeRenderDocument } from "@nestor/contracts";

/** The same included words given to the file renderer, in reading order. */
export function applicationResumeText(document: ResumeRenderDocument): string {
  return [
    document.fullName,
    document.headline,
    document.location,
    ...document.contactItems.map((item) => item.text),
    ...document.sections.flatMap((section) => [
      section.label,
      section.text,
      ...section.bullets.map((bullet) => bullet.text),
      ...section.entries.flatMap((entry) => {
        const hasStructuredHeader = Boolean(
          entry.title?.trim() || entry.subtitle?.trim(),
        );
        return [
          ...(hasStructuredHeader
            ? [entry.title, entry.subtitle, entry.location, entry.dateRange]
            : [entry.heading]),
          entry.summary,
          ...entry.bullets.map((bullet) => bullet.text),
        ];
      }),
    ]),
  ]
    .filter((text): text is string => Boolean(text?.trim()))
    .join("\n");
}

/** Skill tokens listed in the rendered resume's skills sections, deduplicated in order. */
export function applicationResumeSkills(
  document: ResumeRenderDocument,
): string[] {
  const seen = new Set<string>();
  const skills: string[] = [];
  const addLine = (raw: string | null | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    // Strip leading category labels like "Languages:" or "Core Skills:"
    const withoutPrefix = trimmed.replace(/^[A-Za-z0-9 &/+()-]{2,40}:\s*/u, "");
    for (const part of withoutPrefix.split(/[,;•·|\n]+/u)) {
      const cleaned = part.replace(/^[-*–—\s]+|[-*–—\s]+$/gu, "").trim();
      if (!cleaned || cleaned.length > 80) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      skills.push(cleaned);
    }
  };
  for (const section of document.sections) {
    if (section.kind !== "skills") continue;
    addLine(section.text);
    for (const bullet of section.bullets) addLine(bullet.text);
    for (const entry of section.entries) {
      addLine(entry.summary);
      for (const bullet of entry.bullets) addLine(bullet.text);
    }
  }
  return skills;
}
