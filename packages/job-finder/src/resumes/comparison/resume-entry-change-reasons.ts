import type {
  CandidateProfile,
  ResumeDraft,
  ResumeDraftBullet,
  ResumeDraftEntry,
  ResumeDraftSection,
  ResumeDraftSourceRef,
} from "@nestor/contracts";
import {
  makeTailorRef,
  stripTailorMetadataRefs,
  TAILOR_REASON_PREFIX,
  TAILOR_BASE_PREFIX,
} from "../content/resume-tailoring-metadata";
import {
  normalizeCompare,
  buildTextChangeReason,
} from "./resume-wording-change-reason";

function baseBulletText(
  bullet: ResumeDraftBullet,
  baseBullets: readonly string[],
  profileRecordId: string | null,
): string {
  const linked = baseBullets.filter((_, index) =>
    bullet.sourceRefs.some(
      (ref) =>
        ref.sourceKind === "profile" &&
        ref.sourceId === `experience:${profileRecordId}:achievement:${index}`,
    ),
  );
  return linked.length
    ? linked.join("\n")
    : (baseBullets.find(
        (text) => normalizeCompare(text) === normalizeCompare(bullet.text),
      ) ?? "");
}

export function annotateEntry(
  entry: ResumeDraftEntry,
  sectionKind: ResumeDraftSection["kind"],
  {
    baseDraft,
    experienceById,
    projectById,
    postingTerms,
  }: {
    baseDraft: ResumeDraft | null | undefined;
    experienceById: ReadonlyMap<
      string,
      CandidateProfile["experiences"][number]
    >;
    projectById: ReadonlyMap<string, CandidateProfile["projects"][number]>;
    postingTerms: readonly string[];
  },
): ResumeDraftEntry {
  const cleanEntryRefs = stripTailorMetadataRefs(entry.sourceRefs);
  const baseExp =
    sectionKind === "experience" && entry.profileRecordId
      ? experienceById.get(entry.profileRecordId)
      : undefined;
  const baseProject =
    sectionKind === "projects" && entry.profileRecordId
      ? projectById.get(entry.profileRecordId)
      : undefined;
  const { baseEntrySummary, baseBullets } = readBaseEntry(
    entry,
    baseDraft,
    baseExp,
    baseProject,
  );
  const extraEntryRefs: ResumeDraftSourceRef[] = [];
  if (baseEntrySummary) {
    extraEntryRefs.push(
      makeTailorRef(`${TAILOR_BASE_PREFIX}entry_summary`, baseEntrySummary),
    );
  }
  if (!entry.included && (baseExp || baseProject)) {
    extraEntryRefs.push(
      makeTailorRef(`${TAILOR_REASON_PREFIX}entry`, "Hidden from this resume."),
    );
  } else if (
    entry.summary?.trim() &&
    normalizeCompare(entry.summary) !== normalizeCompare(baseEntrySummary)
  ) {
    extraEntryRefs.push(
      makeTailorRef(
        `${TAILOR_REASON_PREFIX}entry`,
        buildTextChangeReason(entry.summary, postingTerms),
      ),
    );
  }

  const bullets = entry.bullets.map((bullet): ResumeDraftBullet => {
    const cleanBulletRefs = stripTailorMetadataRefs(bullet.sourceRefs);
    const matched = baseBulletText(bullet, baseBullets, entry.profileRecordId);
    const extraBulletRefs: ResumeDraftSourceRef[] = [];
    if (matched) {
      extraBulletRefs.push(
        makeTailorRef(`${TAILOR_BASE_PREFIX}bullet`, matched),
      );
    }
    if (!bullet.included) {
      extraBulletRefs.push(
        makeTailorRef(
          `${TAILOR_REASON_PREFIX}bullet`,
          "Hidden from this resume.",
        ),
      );
    } else if (
      !matched ||
      normalizeCompare(bullet.text) !== normalizeCompare(matched)
    ) {
      extraBulletRefs.push(
        makeTailorRef(
          `${TAILOR_REASON_PREFIX}bullet`,
          buildTextChangeReason(bullet.text, postingTerms),
        ),
      );
    }
    return {
      ...bullet,
      sourceRefs: [...cleanBulletRefs, ...extraBulletRefs],
    };
  });

  return {
    ...entry,
    sourceRefs: [...cleanEntryRefs, ...extraEntryRefs],
    bullets,
  };
}

function readBaseEntry(
  entry: ResumeDraftEntry,
  baseDraft: ResumeDraft | null | undefined,
  baseExp: CandidateProfile["experiences"][number] | undefined,
  baseProject: CandidateProfile["projects"][number] | undefined,
) {
  const baseEntrySummary = baseProject
    ? (baseDraft?.sections
        .find((section) => section.kind === "projects")
        ?.entries.find((item) => item.profileRecordId === entry.profileRecordId)
        ?.summary?.trim() ?? "")
    : (baseExp?.summary?.trim() ?? "");
  const baseBullets = baseExp?.achievements ?? [];

  return { baseEntrySummary, baseBullets };
}
