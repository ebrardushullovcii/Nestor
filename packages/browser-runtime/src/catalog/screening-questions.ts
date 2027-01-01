import type { ApplicationAttemptQuestion } from "@nestor/contracts";
import type { ExecuteApplicationFlowInput } from "../shared/runtime-types";

function buildProfileAnswerQuestion(input: {
  id: string;
  prompt: string;
  kind: ApplicationAttemptQuestion["kind"];
  answerText: string | null;
  sourceId: string;
  now: string;
}): ApplicationAttemptQuestion {
  return {
    id: input.id,
    prompt: input.prompt,
    kind: input.kind,
    isRequired: true,
    detectedAt: input.now,
    answerOptions: [],
    suggestedAnswers: input.answerText
      ? [
          {
            id: `suggested_answer_${input.id}`,
            text: input.answerText,
            sourceKind: "profile",
            sourceId: input.sourceId,
            confidenceLabel: "profile default",
            provenance: [
              {
                id: `answer_provenance_${input.id}`,
                sourceKind: "profile",
                sourceId: input.sourceId,
                label: "Profile answer bank",
                snippet: input.answerText,
              },
            ],
          },
        ]
      : [],
    submittedAnswer: null,
    status: "detected",
  };
}

export function buildScreeningQuestions(input: {
  job: ExecuteApplicationFlowInput["job"];
  profile: ExecuteApplicationFlowInput["profile"];
  now: string;
}): ApplicationAttemptQuestion[] {
  const normalizedDescription = input.job.description.toLowerCase();
  const questions: ApplicationAttemptQuestion[] = [];

  if (
    normalizedDescription.includes("work authorization") ||
    normalizedDescription.includes("visa sponsorship")
  ) {
    const questionId = `question_${input.job.id}_work_auth`;
    const suggestedAnswerTexts: string[] = [];

    questions.push({
      id: questionId,
      prompt:
        "Can you confirm your work authorization or visa sponsorship status?",
      kind: "work_authorization",
      isRequired: true,
      detectedAt: input.now,
      answerOptions: [],
      suggestedAnswers: suggestedAnswerTexts.map((text, index) => ({
        id: `suggested_answer_${questionId}_${index + 1}`,
        text,
        sourceKind: "profile",
        sourceId: input.profile.id,
        confidenceLabel: "profile default",
        provenance: [
          {
            id: `answer_provenance_${questionId}_${index + 1}`,
            sourceKind: "profile",
            sourceId: input.profile.id,
            label: "Profile answer bank",
            snippet: text,
          },
        ],
      })),
      submittedAnswer: null,
      status: "detected",
    });
  }

  if (normalizedDescription.includes("salary expectation")) {
    questions.push(
      buildProfileAnswerQuestion({
        id: `question_${input.job.id}_salary`,
        prompt: "What are your salary expectations for this role?",
        kind: "salary_expectation",
        answerText: null,
        sourceId: input.profile.id,
        now: input.now,
      }),
    );
  }

  if (normalizedDescription.includes("portfolio")) {
    questions.push(
      buildProfileAnswerQuestion({
        id: `question_${input.job.id}_portfolio`,
        prompt: "Please share a portfolio, case study, or public work sample.",
        kind: "portfolio",
        answerText: input.profile.portfolioUrl,
        sourceId: input.profile.id,
        now: input.now,
      }),
    );
  }

  return questions;
}
