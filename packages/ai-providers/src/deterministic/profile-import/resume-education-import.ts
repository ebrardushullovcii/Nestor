import { dateRangePattern } from "../constants";
import {
  cleanLine,
  findSectionBodyLinesByAliases,
  isResumeSectionHeading,
  normalizeLocationLabel,
  splitLines,
  stripBulletPrefix,
} from "../utils";

export function inferEducationEntries(resumeText: string) {
  const allLines = splitLines(resumeText);
  const section = findSectionBodyLinesByAliases(allLines, [
    "EDUCATION AND TRAINING",
    "EDUCATION",
  ]);
  // Several entries are read only inside an Education section. Without one,
  // school names elsewhere (a job at a university) are not education, so the
  // single best match over the whole text is kept, as before.
  if (section.length === 0) return inferEducationEntry(resumeText);
  const lines = section;
  const schoolPattern =
    /\b(?:college|university|school|institute|kolegji|universität|université|universidade|universiteit)\b/i;
  const degreePattern =
    /\b(?:degree|associate|bachelor|master|ph\.?d|b\.?sc|m\.?sc|diploma|bootcamp)\b/i;
  const anchors = lines.flatMap((line, index) =>
    (schoolPattern.test(line) ||
      /^([^,]+),\s*([^,]+)(?:,\s*([^,]+))?,\s*(?:19|20)\d{2}$/.test(line)) &&
    !isResumeSectionHeading(line)
      ? [index]
      : [],
  );
  const starts = anchors.map((index, position) => {
    const previous = lines[index - 1] ?? "";
    const previousAnchor = anchors[position - 1] ?? -10;
    return index - previousAnchor > 2 &&
      degreePattern.test(previous) &&
      !schoolPattern.test(previous)
      ? index - 1
      : index;
  });
  if (starts.length === 0) return inferEducationEntry(resumeText);
  return starts.flatMap((start, index) => {
    const end = starts[index + 1] ?? lines.length;
    // A location before the first qualification belongs to it, not to the header.
    const blockStart = index === 0 ? 0 : start;
    return inferEducationEntry(
      ["EDUCATION", ...lines.slice(blockStart, end)].join("\n"),
    );
  });
}

function inferEducationEntry(resumeText: string) {
  const lines = splitLines(resumeText);
  const educationLines = findSectionBodyLinesByAliases(lines, [
    "EDUCATION AND TRAINING",
    "EDUCATION",
  ] as const);
  const candidatePool = educationLines.length > 0 ? educationLines : lines;
  const delimitedQualification = parseDelimitedQualification(educationLines);
  if (delimitedQualification) return delimitedQualification;

  // A qualification, institution and graduation year are structural fields;
  const educationDegreePattern =
    /\b(?:degree|associate|bachelor|master|ph\.?d|b\.?sc|m\.?sc|b\.?a|m\.?a|b\.?s|m\.?s|mba|btech|mtech|diploma)\b/i;
  const educationSchoolPattern =
    /(college|university|school|institute|kolegji|polytechnic|academy|\beth\b|\bepfl\b|\bmit\b)/i;

  // their wording need not belong to an English degree vocabulary.
  const inline = educationLines
    .map((line) =>
      stripBulletPrefix(line).match(
        /^([^,]+),\s*([^,]+)(?:,\s*([^,]+))?,\s*((?:19|20)\d{2})$/,
      ),
    )
    .find(Boolean);
  if (inline) {
    const first = cleanLine(inline[1] ?? "");
    const second = cleanLine(inline[2] ?? "");
    const firstIsSchool =
      educationSchoolPattern.test(first) && !educationDegreePattern.test(first);
    const secondIsDegree = educationDegreePattern.test(second);
    const schoolPart = firstIsSchool && secondIsDegree ? first : second;
    const degreePart = firstIsSchool && secondIsDegree ? second : first;
    const qualification = degreePart.match(/^(.+?)\s+in\s+(.+)$/i);
    return [
      {
        schoolName: schoolPart || null,
        degree: qualification?.[1] ?? (degreePart || null),
        fieldOfStudy: qualification?.[2] ?? null,
        location: inline[3] ?? null,
        startDate: null,
        endDate: inline[4] ?? null,
        summary: null,
      },
    ];
  }

  const directEducationLineIndex = candidatePool.findIndex(
    (line) =>
      educationDegreePattern.test(line) &&
      educationSchoolPattern.test(line) &&
      !isResumeSectionHeading(line),
  );
  const schoolOnlyLineIndex = candidatePool.findIndex(
    (line, index) =>
      educationSchoolPattern.test(line) &&
      !isResumeSectionHeading(line) &&
      [
        candidatePool[index - 1],
        candidatePool[index + 1],
        candidatePool[index + 2],
      ].some((nearbyLine) => educationDegreePattern.test(nearbyLine ?? "")),
  );
  const degreeOnlyLineIndex = candidatePool.findIndex(
    (line, index) =>
      educationDegreePattern.test(line) &&
      !isResumeSectionHeading(line) &&
      [
        candidatePool[index - 2],
        candidatePool[index - 1],
        candidatePool[index + 1],
      ].some((nearbyLine) => educationSchoolPattern.test(nearbyLine ?? "")),
  );
  const sectionDegreeFallbackIndex =
    educationLines.length > 0
      ? candidatePool.findIndex(
          (line) =>
            educationDegreePattern.test(line) && !isResumeSectionHeading(line),
        )
      : -1;
  const educationLineIndex =
    directEducationLineIndex !== -1
      ? directEducationLineIndex
      : schoolOnlyLineIndex !== -1
        ? schoolOnlyLineIndex
        : degreeOnlyLineIndex !== -1
          ? degreeOnlyLineIndex
          : sectionDegreeFallbackIndex;

  if (educationLineIndex === -1) {
    return [];
  }

  const educationLine = candidatePool[educationLineIndex] ?? "";
  const educationLineForParsing = cleanLine(
    educationLine
      .replace(dateRangePattern, "")
      .replace(/[,\s–—-]+(?:19|20)\d{2}\s*$/, "")
      .replace(/\s*\(([^)]*)\)/g, (match, content: string) =>
        dateRangePattern.test(content) ? "" : match,
      ),
  );
  const parsedEducationLine = educationLineForParsing
    .replace(/\(\s*\)/g, "")
    .trim();
  const nearbyEducationLines = [
    candidatePool[educationLineIndex - 2],
    candidatePool[educationLineIndex - 1],
    parsedEducationLine || educationLine,
    candidatePool[educationLineIndex + 1],
    candidatePool[educationLineIndex + 2],
  ]
    .map((line) => cleanLine(line ?? ""))
    .filter(Boolean);
  const combinedEducationLine = cleanLine(nearbyEducationLines.join(" "));
  const schoolMatch =
    (parsedEducationLine || educationLine).match(
      /((?:[A-Z][A-Za-z'().&-]*\s+){0,6}(?:College|University|School|Institute|Kolegji)(?:\s+(?:[A-Z][A-Za-z'().&-]*|of|the|and)){0,8}(?:\s*\([^)]*\))?)/i,
    ) ??
    combinedEducationLine.match(
      /((?:[A-Z][A-Za-z'().&-]*\s+){0,6}(?:College|University|School|Institute|Kolegji)(?:\s+(?:[A-Z][A-Za-z'().&-]*|of|the|and)){0,8}(?:\s*\([^)]*\))?)/i,
    );

  let schoolName: string | null = null;
  let degree: string | null = null;
  let fieldOfStudy: string | null = null;

  const splitParts = (parsedEducationLine || educationLine)
    .split(/\s+[–—-]\s+/)
    .map((part) => cleanLine(part))
    .filter(Boolean);

  if (splitParts.length >= 2) {
    const [left, right] = splitParts;
    const leftHasSchool = educationSchoolPattern.test(left ?? "");
    const rightHasSchool = educationSchoolPattern.test(right ?? "");
    const leftHasDegree = educationDegreePattern.test(left ?? "");
    const rightHasDegree = educationDegreePattern.test(right ?? "");

    if (leftHasSchool && !rightHasSchool) {
      schoolName = left ?? null;
      degree = right ?? null;
    } else if (!leftHasSchool && rightHasSchool) {
      degree = left ?? null;
      schoolName = right?.replace(/,\s*(?:19|20)\d{2}\s*$/, "") ?? null;
    } else if (!leftHasDegree && rightHasDegree) {
      schoolName = left ?? null;
      degree = right ?? null;
    } else if (leftHasDegree && !rightHasDegree) {
      degree = left ?? null;
      schoolName = right?.replace(/,\s*(?:19|20)\d{2}\s*$/, "") ?? null;
    }
  }

  if (!degree) {
    const degreeLine = nearbyEducationLines.find(
      (line) =>
        educationDegreePattern.test(line) &&
        !/(college|university|school|institute|kolegji)/i.test(line),
    );
    degree = degreeLine ?? null;
  }

  const schoolKeywordIndex = (parsedEducationLine || educationLine).search(
    /\b(?:College|University|School|Institute|Kolegji)\b/i,
  );

  if (
    !schoolName &&
    schoolKeywordIndex !== -1 &&
    educationDegreePattern.test(
      (parsedEducationLine || educationLine).slice(0, schoolKeywordIndex),
    )
  ) {
    const beforeSchool = (parsedEducationLine || educationLine).slice(
      0,
      schoolKeywordIndex,
    );
    const separator = Math.max(
      beforeSchool.lastIndexOf(","),
      beforeSchool.lastIndexOf("—"),
      beforeSchool.lastIndexOf("–"),
    );
    const schoolStart =
      separator >= 0 && /\bin\s+.+/i.test(beforeSchool.slice(0, separator))
        ? separator + 1
        : schoolKeywordIndex;
    schoolName = cleanLine(
      (parsedEducationLine || educationLine).slice(schoolStart),
    );
    const detailParts = cleanLine(
      (parsedEducationLine || educationLine).slice(0, schoolStart),
    ).replace(/^[,\s–—-]+|[,\s–—-]+$/g, "");

    if (detailParts) {
      const segments = detailParts
        .split(",")
        .map((part) => cleanLine(part))
        .filter(Boolean);
      degree = segments[0] ?? detailParts;
      fieldOfStudy = segments.length > 1 ? segments.slice(1).join(", ") : null;
    }
  }

  if (!schoolName && schoolMatch?.[1]) {
    schoolName = cleanLine(schoolMatch[1]);
    const detailParts = cleanLine(
      (parsedEducationLine || educationLine).replace(schoolMatch[1], ""),
    ).replace(/^[,\s–—-]+|[,\s–—-]+$/g, "");

    if (detailParts) {
      const segments = detailParts
        .split(",")
        .map((part) => cleanLine(part))
        .filter(Boolean);
      degree = segments[0] ?? detailParts;
      fieldOfStudy = segments.length > 1 ? segments.slice(1).join(", ") : null;
    }
  }

  if (degree) {
    const degreeWithFieldMatch = degree.match(
      /^(.*?(?:degree|associate of (?:applied science|arts|science)|bachelor(?:\s+of\s+[A-Za-z]+)?|master(?:\s+of\s+[A-Za-z]+)?|b\.?sc\.?|m\.?sc\.?|b\.?a\.?|m\.?a\.?|b\.?s\.?|m\.?s\.?|ph\.?d\.?))(?:\s+in\s+|,\s+)(.+)$/i,
    );

    if (degreeWithFieldMatch) {
      degree = cleanLine(degreeWithFieldMatch[1] ?? degree);
      fieldOfStudy =
        fieldOfStudy ?? (cleanLine(degreeWithFieldMatch[2] ?? "") || null);
    }

    const parenthesizedDegreeMatch = degree.match(
      /^(.*?\([^)]*\))\s*,\s*(.+)$/i,
    );
    if (parenthesizedDegreeMatch && !fieldOfStudy) {
      degree = cleanLine(parenthesizedDegreeMatch[1] ?? degree);
      fieldOfStudy = cleanLine(parenthesizedDegreeMatch[2] ?? "") || null;
    }
  }

  const dateLine =
    [
      educationLine,
      candidatePool[educationLineIndex + 1],
      candidatePool[educationLineIndex - 1],
      candidatePool[educationLineIndex + 2],
      candidatePool[educationLineIndex - 2],
    ]
      .map((line) => cleanLine(line ?? ""))
      .find((line) => dateRangePattern.test(line)) ?? null;
  const dateMatch = dateLine?.match(dateRangePattern) ?? null;
  const graduationYearMatch = dateMatch
    ? null
    : (educationLine.match(/(?:,\s*|\b)((?:19|20)\d{2})\s*$/) ??
      nearbyEducationLines
        .map((line) => line.match(/(?:,\s*|\b)((?:19|20)\d{2})\s*$/))
        .find((match) => match !== null));
  const locationLine =
    [
      candidatePool[educationLineIndex - 1],
      candidatePool[educationLineIndex + 1],
    ]
      .map((line) => cleanLine(line ?? ""))
      .find(
        (line) =>
          line.length > 0 &&
          line !== dateLine &&
          !educationDegreePattern.test(line) &&
          !/(college|university|school|institute|kolegji)/i.test(line) &&
          /^[A-Za-z][A-Za-z\s.'-]+,\s*(?:[A-Z]{2}|[A-Za-z][A-Za-z\s.'-]+)$/.test(
            line,
          ),
      ) ?? null;

  return [
    {
      schoolName: schoolName || null,
      degree: degree?.replace(/[,\s]+(?:19|20)\d{2}\s*$/, "").trim() || null,
      fieldOfStudy:
        fieldOfStudy?.replace(/[,\s]+(?:19|20)\d{2}\s*$/, "").trim() || null,
      location: normalizeLocationLabel(locationLine ?? null),
      startDate: dateMatch?.[1] ? cleanLine(dateMatch[1]) : null,
      endDate: dateMatch?.[2]
        ? cleanLine(dateMatch[2])
        : (graduationYearMatch?.[1] ?? null),
      summary: null,
    },
  ].filter((entry) => entry.schoolName || entry.degree || entry.fieldOfStudy);
}

function parseDelimitedQualification(educationLines: string[]) {
  // Delimiters identify these fields without cutting an institution down to
  // its English keyword ("American University" or "Universität Berlin").
  const qualificationLine = educationLines
    .map(stripBulletPrefix)
    .find(
      (line) =>
        /^(?:[bm]\.?sc\.?|[bm]\.?s\.?|[bm]\.?a\.?|bachelor|master|ph\.?d|associate|diploma)\b/i.test(
          line,
        ) && /,|\s[–—]\s/.test(line),
    );
  if (qualificationLine) {
    const parts = qualificationLine.split(/\s+[–—]\s+/);
    const qualification = parts[0] ?? "";
    const degreeParts = qualification.split(",").map(cleanLine);
    const schoolFirst =
      parts.length > 1 &&
      !/^(?:expected|graduat|(?:19|20)\d{2})/i.test(parts[1] ?? "");
    const schoolParts = (
      schoolFirst ? parts.slice(1).join(" — ") : degreeParts.slice(1).join(", ")
    )
      .split(",")
      .map(cleanLine);
    const schoolName = schoolParts[0] ?? "";
    const dates = qualificationLine.match(dateRangePattern);
    const graduation = qualificationLine.match(
      /((?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+)?(?:19|20)\d{2})\s*$/i,
    );
    if (
      !/\b(?:degree|associate)\b|\bin\b/i.test(qualification) &&
      /\b(?:college|university|school|institute|kolegji|universität|université|universidade|universiteit)\b/i.test(
        schoolName,
      )
    ) {
      return [
        {
          schoolName,
          degree: degreeParts[0] ?? null,
          fieldOfStudy: schoolFirst
            ? degreeParts.slice(1).join(", ") || null
            : null,
          location:
            schoolParts
              .slice(1)
              .filter((part) => !/^(?:19|20)\d{2}/.test(part))
              .join(", ") || null,
          startDate: dates?.[1] ?? null,
          endDate: dates?.[2] ?? graduation?.[1] ?? null,
          summary: null,
        },
      ];
    }
  }
}
