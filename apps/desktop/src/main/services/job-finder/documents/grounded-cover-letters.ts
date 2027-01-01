import {
  resolveProofBankProvenance,
  type ApplicationDocumentKind,
  type ApplicationDocumentRevision,
  type ApplicationQuestionRecord,
  type CandidateProfile,
  type SavedJob,
} from "@nestor/contracts";
import {
  type JobCoverLetterJob,
  ApplicationDocumentLibraryError,
} from "../application-document-library";

export function clipEvidenceField(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

export function collectGroundedEvidence(profile: CandidateProfile) {
  const evidence: ApplicationDocumentRevision["evidence"] = [];
  const summary =
    profile.professionalSummary.fullSummary ??
    profile.professionalSummary.shortValueProposition ??
    profile.summary;
  if (summary?.trim()) {
    evidence.push({
      id: "profile.summary",
      source: "profile_summary",
      label: "Approved profile summary",
      text: clipEvidenceField(summary, 20_000),
    });
  }

  for (const { entry, provenance } of resolveProofBankProvenance(profile)) {
    const text = [entry.claim, entry.heroMetric, entry.supportingContext]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" ");
    if (!text) continue;
    evidence.push({
      id: `proof.${entry.id}`,
      source: "proof_bank",
      label: clipEvidenceField(
        provenance.attribution === "unattributed"
          ? `${entry.title} (unattributed — no employer or project linked)`
          : `${entry.title} (${provenance.label})`,
        240,
      ),
      text: clipEvidenceField(text, 20_000),
    });
  }

  for (const experience of profile.experiences) {
    const text = [experience.summary, ...experience.achievements]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" ");
    if (!text) continue;
    evidence.push({
      id: `experience.${experience.id}`,
      source: "experience",
      label: clipEvidenceField(
        [experience.title, experience.companyName]
          .filter((value): value is string => Boolean(value?.trim()))
          .join(" at ") || "Approved experience",
        240,
      ),
      text: clipEvidenceField(text, 20_000),
    });
  }

  for (const project of profile.projects) {
    const text = [project.summary, project.outcome]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" ");
    if (!text) continue;
    evidence.push({
      id: `project.${project.id}`,
      source: "project",
      label: clipEvidenceField(project.name, 240),
      text: clipEvidenceField(text, 20_000),
    });
  }

  if (evidence.length === 0 && profile.skills.length > 0) {
    evidence.push({
      id: "profile.skills",
      source: "skill",
      label: "Approved profile skills",
      text: clipEvidenceField(profile.skills.join(", "), 20_000),
    });
  }

  if (evidence.length === 0) {
    throw new ApplicationDocumentLibraryError(
      "Add an approved profile summary, experience, project, proof, or skill before generating a document.",
    );
  }
  return evidence;
}

const relevanceStopWords = new Set([
  "and",
  "are",
  "for",
  "from",
  "have",
  "role",
  "that",
  "the",
  "this",
  "with",
  "your",
]);

function tokenize(value: string) {
  return new Set(
    value
      .toLowerCase()
      .match(/[a-z0-9+#.]{3,}/g)
      ?.filter((token) => !relevanceStopWords.has(token)) ?? [],
  );
}

export function selectRelevantEvidence(input: {
  evidence: ApplicationDocumentRevision["evidence"];
  job: JobCoverLetterJob;
  question: ApplicationQuestionRecord | null;
  maxEntries: number;
}) {
  const targetTokens = tokenize(
    [
      input.job.title,
      input.job.summary,
      input.job.description,
      ...input.job.keySkills,
      ...input.job.responsibilities,
      ...input.job.minimumQualifications,
      ...input.job.preferredQualifications,
      input.question?.prompt,
    ]
      .filter((value): value is string => Boolean(value))
      .join(" "),
  );
  const deduplicated = input.evidence.filter((entry, index, all) => {
    const normalized = entry.text.toLowerCase().replace(/\W+/g, " ").trim();
    return (
      all.findIndex(
        (candidate) =>
          candidate.text.toLowerCase().replace(/\W+/g, " ").trim() ===
          normalized,
      ) === index
    );
  });
  const ranked = deduplicated
    .map((entry, index) => ({
      entry,
      index,
      score: [...tokenize(`${entry.label} ${entry.text}`)].reduce(
        (total, token) => total + (targetTokens.has(token) ? 1 : 0),
        0,
      ),
    }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        Number(right.entry.source === "profile_summary") -
          Number(left.entry.source === "profile_summary") ||
        left.index - right.index,
    );
  const summary = ranked.find(
    ({ entry }) => entry.source === "profile_summary",
  );
  const remainingLimit = Math.max(0, input.maxEntries - (summary ? 1 : 0));
  return [
    ...(summary ? [summary.entry] : []),
    ...ranked
      .filter(({ entry }) => entry.id !== summary?.entry.id)
      .slice(0, remainingLimit)
      .map(({ entry }) => entry),
  ];
}

function normalizeSentence(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return /[.!?]$/.test(normalized) ? normalized : `${normalized}.`;
}

function splitSentences(value: string) {
  return (
    value
      .replace(/\s+/g, " ")
      .trim()
      .match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? []
  ).map(normalizeSentence);
}

const firstPersonVerbForms = new Map<string, string>([
  ["built", "built"],
  ["builds", "build"],
  ["created", "created"],
  ["creates", "create"],
  ["delivered", "delivered"],
  ["delivers", "deliver"],
  ["designed", "designed"],
  ["designs", "design"],
  ["developed", "developed"],
  ["develops", "develop"],
  ["drove", "drove"],
  ["drives", "drive"],
  ["implemented", "implemented"],
  ["implements", "implement"],
  ["led", "led"],
  ["leads", "lead"],
  ["maintained", "maintained"],
  ["maintains", "maintain"],
  ["managed", "managed"],
  ["manages", "manage"],
  ["owned", "owned"],
  ["owns", "own"],
  ["supported", "supported"],
  ["supports", "support"],
  ["worked", "worked"],
  ["works", "work"],
]);

function renderInFirstPerson(value: string) {
  if (/^(?:I|I'm|I've|My)\b/i.test(value)) return value;
  const match = value.match(/^([A-Za-z]+)(\b.*)$/);
  if (!match) return value;
  const verb = firstPersonVerbForms.get(match[1]!.toLowerCase());
  if (!verb) return value;
  return normalizeSentence(`I ${verb}${match[2]}`);
}

const sentenceSimilarityStopWords = new Set([
  "across",
  "and",
  "for",
  "from",
  "into",
  "the",
  "their",
  "this",
  "with",
]);

function sentenceTokens(value: string) {
  return new Set(
    (value.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((token) => !sentenceSimilarityStopWords.has(token))
      .map((token) =>
        token.length > 4 && token.endsWith("s") ? token.slice(0, -1) : token,
      ),
  );
}

function isSubstantiallyDuplicate(left: string, right: string) {
  const leftTokens = sentenceTokens(left);
  const rightTokens = sentenceTokens(right);
  const smallerSize = Math.min(leftTokens.size, rightTokens.size);
  if (smallerSize === 0) return false;
  const shared = [...leftTokens].filter((token) =>
    rightTokens.has(token),
  ).length;
  return shared / smallerSize >= 0.72;
}

function composeGroundedSentences(
  evidence: ApplicationDocumentRevision["evidence"],
  limit: number,
) {
  const sentences: string[] = [];
  for (const entry of evidence) {
    for (const rawSentence of splitSentences(entry.text)) {
      const sentence = renderInFirstPerson(rawSentence);
      const duplicateIndex = sentences.findIndex((candidate) =>
        isSubstantiallyDuplicate(candidate, sentence),
      );
      if (duplicateIndex < 0) {
        sentences.push(sentence);
        continue;
      }
      if (
        sentenceTokens(sentence).size >
        sentenceTokens(sentences[duplicateIndex]!).size
      ) {
        sentences[duplicateIndex] = sentence;
      }
    }
  }
  return sentences.slice(0, limit);
}

export function renderDocument(input: {
  kind: ApplicationDocumentKind;
  profile: CandidateProfile;
  job: SavedJob;
  question: ApplicationQuestionRecord | null;
  evidence: ApplicationDocumentRevision["evidence"];
}) {
  const groundedSentences = composeGroundedSentences(
    input.evidence,
    input.kind === "short_response" ? 3 : 4,
  );
  if (input.kind === "short_response") {
    return groundedSentences.join(" ");
  }
  return [
    "Dear Hiring Team,",
    "",
    `I am applying for the ${input.job.title} role at ${input.job.company}.`,
    "",
    groundedSentences.join(" "),
    "",
    "Thank you for your consideration.",
    "",
    input.profile.fullName,
  ].join("\n");
}
