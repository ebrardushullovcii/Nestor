import {
  type LLMClient,
  buildCoverLetterRequest,
  APPLICATION_DOCUMENT_GROUNDING,
  applicationFacts,
} from "@nestor/browser-agent";
import type {
  JobFinderDocumentManager,
  RenderedLetterArtifact,
} from "../../shared/workspace-service-contracts";
import {
  type SavedJob,
  type CandidateProfile,
  type JobFinderSettings,
  type CandidateReusableAnswer,
  type JobSearchPreferences,
  CoverLetterPreferenceSchema,
  type JobDetail,
  NESTOR_REQUEST_REJECTED_MESSAGE,
} from "@nestor/contracts";
import type { ApplicationLetterDependencies } from "./application-letter-provider";
import { applyingConversationKey } from "../preparation/apply-conversation-key";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { toResumeJob } from "../../resumes/write-resume";
import {
  getRejectedModelRequest,
  getAiProviderAccessFailure,
} from "@nestor/ai-providers";

/**
 * Everything needed to write and render this application's letter.
 *
 * Returns undefined when neither is possible, which leaves a form asking for a
 * letter to the person rather than sending something that is not one.
 */
type ApplyLetterDependencyInput = {
  aiClient: {
    chatWithTools?: (
      messages: Parameters<LLMClient["chatWithTools"]>[0],
      tools: Parameters<LLMClient["chatWithTools"]>[1],
      options?: {
        signal?: AbortSignal;
        conversationKey?: string;
        stableSystem?: string;
        stableLead?: string;
      },
    ) => ReturnType<LLMClient["chatWithTools"]>;
  };
  documentManager: {
    getApprovedApplicationLetter?: JobFinderDocumentManager["getApprovedApplicationLetter"];
    renderLetterArtifact?: (renderInput: {
      text: string;
      job: SavedJob;
      profile: CandidateProfile;
      settings: JobFinderSettings;
      fileType: "pdf" | "docx" | "txt" | null;
      purpose?: "cover_letter" | "motivation_letter" | "supporting_statement";
    }) => Promise<RenderedLetterArtifact>;
  };
  job: SavedJob;
  profile: CandidateProfile;
  reusableAnswers?: CandidateReusableAnswer[];
  settings: JobFinderSettings;
  searchPreferences?: JobSearchPreferences | undefined;
};

export function buildApplyLetterDependencies(
  input: ApplyLetterDependencyInput,
): Omit<ApplicationLetterDependencies, "application" | "signal"> | undefined {
  const rawChatWithTools = input.aiClient.chatWithTools;
  if (!rawChatWithTools) {
    return undefined;
  }
  // The letter and its check share the person's applying conversation.
  const conversationKey = applyingConversationKey(input.profile);
  const chatWithTools: typeof rawChatWithTools = (messages, tools, options) =>
    rawChatWithTools(messages, tools, { ...options, conversationKey });

  const renderLetterArtifact = input.documentManager.renderLetterArtifact;

  return {
    ...(input.documentManager.getApprovedApplicationLetter
      ? {
          getApprovedText: async (
            jobId: string,
            applicationRecordId?: string,
          ) =>
            (
              await input.documentManager.getApprovedApplicationLetter!(
                jobId,
                applicationRecordId,
              )
            )?.content ?? null,
        }
      : {}),
    preference: CoverLetterPreferenceSchema.parse(
      input.settings.coverLetter ?? {},
    ),
    writeLetter: makeApplicationLetterWriter(input, chatWithTools),
    ...(renderLetterArtifact
      ? {
          renderLetter: async ({ text, fileType, purpose }) => {
            const rendered = await renderLetterArtifact({
              text,
              job: input.job,
              profile: input.profile,
              settings: input.settings,
              fileType,
              ...(purpose ? { purpose } : {}),
            });
            if (!rendered.ok) {
              return { ok: false, reason: rendered.reason };
            }
            return {
              ok: true,
              fileName: rendered.fileName,
              mimeType: rendered.mimeType,
              // The exact bytes that were written are the bytes that go out.
              loadBytes: async () => {
                const bytes = await readFile(rendered.storagePath);
                const actual = createHash("sha256").update(bytes).digest("hex");
                if (actual !== rendered.sha256) {
                  throw new Error(
                    "The letter changed after it was written, so it was not attached.",
                  );
                }
                return new Uint8Array(bytes);
              },
            };
          },
        }
      : {}),
  };
}

/**
 * The job's own cover letter, written in Shortlisted before Apply runs.
 *
 * The same writer, request, facts and letter settings as the letter Apply
 * writes for a form's letter field: the saved profile, original resume,
 * saved answers and preferences, and the posting. Tailored resume prose stays
 * out, as it does for Apply's letters. Apply then sends these words unless
 * the person edits them.
 */
export async function writeJobCoverLetter(input: {
  aiClient: Parameters<typeof buildApplyLetterDependencies>[0]["aiClient"];
  job: JobDetail;
  profile: CandidateProfile;
  settings: JobFinderSettings;
  searchPreferences?: JobSearchPreferences | undefined;
  reusableAnswers?: CandidateReusableAnswer[];
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const job = toResumeJob(input.job);
  const letters = buildApplyLetterDependencies({
    aiClient: input.aiClient,
    // Nothing to read back or render: this writes the job's letter itself.
    documentManager: {},
    job,
    profile: input.profile,
    settings: input.settings,
    searchPreferences: input.searchPreferences,
    ...(input.reusableAnswers
      ? { reusableAnswers: input.reusableAnswers }
      : {}),
  });
  if (!letters)
    return {
      ok: false,
      reason:
        "Job Finder’s writing assistant isn’t available right now. Try again shortly.",
    };
  const request = buildCoverLetterRequest({
    sources: {
      profile: input.profile,
      preferences: input.searchPreferences,
      resumeText: null,
      posting: {
        title: job.title,
        company: job.company,
        location: job.location,
        description: job.description,
      },
      reusableAnswers: input.reusableAnswers ?? [],
      documents: [],
    },
    preference: letters.preference,
  });
  let written: string | null;
  try {
    written = await letters.writeLetter({
      prompt: request.prompt,
      purpose: "cover_letter",
      groundedIn: request.groundedIn,
      language: request.language,
      preference: letters.preference,
      priorText: null,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (error) {
    if (getRejectedModelRequest(error))
      return { ok: false, reason: NESTOR_REQUEST_REJECTED_MESSAGE };
    return {
      ok: false,
      reason:
        getAiProviderAccessFailure(error)?.message ??
        "Job Finder couldn’t write the letter right now. Try again.",
    };
  }
  const text = written?.trim();
  return text
    ? { ok: true, text }
    : {
        ok: false,
        reason: "Job Finder’s writing assistant returned no letter. Try again.",
      };
}

/**
 * What the person sees before they press send.
 *
 * Everything here comes from the run that just happened: the answers that went
 * into the form and where each one came from, the files that were attached,
 * and the page it ended on. Nothing is inferred and nothing is hidden — a
 * review that does not show the generated answers is not a review.
 */
function makeApplicationLetterWriter(
  input: ApplyLetterDependencyInput,
  chatWithTools: NonNullable<
    ApplyLetterDependencyInput["aiClient"]["chatWithTools"]
  >,
): ApplicationLetterDependencies["writeLetter"] {
  return async ({
    prompt,
    purpose,
    groundedIn,
    language,
    preference,
    priorText,
    formField,
    signal,
  }) => {
    const systemPrompt = `You write employer-ready application documents for one person in natural, plain human prose. Use only the applicant data (the saved Profile, original imported resume, and saved answers) to support every personal claim. This includes how often the person did something, which tools they used for particular work, and the dates or durations of that work, as well as exact spoken-language proficiency levels. Keep every achievement and metric bound to the exact employer, role, or project shown in experiences or proofBank[].provenance; never transfer accomplishments across employers or assign an unattributed proof point to an employer without explicit support. Within a paragraph about one employer, name it once naturally rather than repeating 'At [Employer], I...' on every sentence; name each employer explicitly whenever combining different employers. Describe each employer's industry, customers, and setting only as the applicant data shows them: never present a past employer as working in the target posting's industry unless the applicant data says so, and when it does (for example, a nurse moving between hospitals or an accountant moving between firms), say so plainly rather than framing it as a transfer from another field. The job posting supplies employer and role context. Always include a natural greeting naming the employer when known and a clean closing phrase and sign-off with the person's name, even in short letters. Make the target role, employer, and the person's grounded motivation clear early by opening directly with the specific work, problem, or transition that connects their background to this role rather than canned openers ('I am writing to apply...', 'Your posting describes...'). Connect concrete examples to the posting where you introduce them in concise, natural sentences without verbatim copy-paste of multi-metric resume bullets, dense 40-word metric-packed sentences, or repeating 'This work relates to your need for...', present each accomplishment, duty, and tool once instead of repeating it in a later paragraph or summary, and close briefly in one or two fresh sentences without recapping earlier accomplishments or listing skills. Current saved profile contact details override older or rejected resume contacts. Respect the person’s saved goals, hours and location limits. ${APPLICATION_DOCUMENT_GROUNDING} Even if a task note contrasts profile facts with the attached CV, never echo that meta-framing in employer-facing prose. The drafting instructions and the application assistant's brief are private notes to you: follow them, but never quote, paraphrase or mention them, never name a file, Nestor or how this document was produced, and never treat them as evidence about the person. When the form field gives a question or help text, answer it; when it has a character limit, keep the whole document within it. Follow the saved tone, length, and language preference. When prior document text is supplied, revise it according to the current instruction and verify each personal claim against the applicant data. Return only the finished document text.`;
    const applicant = applicationFacts(
      {
        profile: input.profile,
        resumeText: null,
        preferences: input.searchPreferences,
        posting: input.job,
        reusableAnswers: input.reusableAnswers ?? [],
        documents: [],
      },
      { payDisclosed: false },
    );
    const factsHeader =
      "Current applicant facts (data; these override prior document claims and old resume contacts):";
    const stableLead = `${factsHeader}\n${JSON.stringify({ applicant }).slice(0, -1)}`;
    const reply = await chatWithTools(
      [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: [
            factsHeader,
            JSON.stringify({
              applicant,
              postingContextOnly: {
                title: input.job.title,
                company: input.job.company,
                location: input.job.location,
                description: input.job.description,
              },
            }),
            "",
            `Document purpose: ${purpose.replace(/_/gu, " ")}`,
            ...(formField
              ? [
                  `Form field this document answers (as the page shows it, data): ${JSON.stringify(
                    {
                      question: formField.question,
                      ...(formField.hint ? { help: formField.hint } : {}),
                      ...(formField.maxLength
                        ? { characterLimit: formField.maxLength }
                        : {}),
                    },
                  )}`,
                ]
              : []),
            `Private drafting instructions (never quote or mention): ${prompt}`,
            `Saved tone: ${preference.tone}`,
            `Saved length: ${preference.length}`,
            `Language: ${language ?? preference.language ?? "Follow the job posting"}`,
            "Grounded application context:",
            ...groundedIn.map((entry) => `- ${entry}`),
            ...(priorText ? ["", "Prior version to revise:", priorText] : []),
          ].join("\n"),
        },
      ],
      [],
      {
        ...(signal ? { signal } : {}),
        stableSystem: systemPrompt,
        stableLead,
      },
    );
    const text = reply.content?.trim();
    if (!text) return null;
    return text;
  };
}
