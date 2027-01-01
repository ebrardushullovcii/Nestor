import {
  createContextParts,
  isModelInputLimit,
  type AgentLoopMessage,
} from "@nestor/agent-runtime";
import { JobPostingSchema, type JobPosting } from "@nestor/contracts";
import type { LLMClient } from "../../agent/contracts";
import { withWarmSearchCache } from "../model/warm-search-cache";
import {
  type StructuredPostingVerificationInput,
  structuredVerificationSchema,
  type StructuredVerdict,
  STRUCTURED_VERIFICATION_JSON_SCHEMA,
  buildPersonFacts,
  VERIFICATION_SYSTEM_PROMPT,
  verificationPayload,
} from "./verify-posting-request";

function toIsoDateTimeOrNull(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** The posting as it is saved, once the live record settled it. */
function verifiedPosting(
  input: StructuredPostingVerificationInput,
  verdict: StructuredVerdict,
): JobPosting {
  const nowIso = new Date().toISOString();
  const description =
    input.livePosting.description.trim() || input.livePosting.title.trim();
  const location =
    verdict.location?.trim() ||
    input.livePosting.location.trim() ||
    input.requestedListing.location.trim() ||
    "Location not stated";
  const company =
    input.livePosting.company?.trim() ||
    input.requestedListing.company.trim() ||
    "Company not stated";

  return JobPostingSchema.parse({
    source: "target_site",
    sourceJobId:
      input.livePosting.sourceJobId ?? input.livePosting.canonicalUrl,
    canonicalUrl: input.livePosting.canonicalUrl,
    applicationUrl: input.livePosting.applicationUrl,
    producingPageUrl: input.livePosting.observedUrl,
    ...(verdict.employerPageLocation
      ? {
          employerPageLocation: {
            ...verdict.employerPageLocation,
            pageUrl: input.livePosting.observedUrl,
          },
        }
      : {}),
    title: input.livePosting.title,
    company,
    location,
    workMode: input.livePosting.workModes,
    applyPath: "unknown",
    easyApplyEligible: false,
    postedAt: toIsoDateTimeOrNull(input.livePosting.postedAt),
    discoveredAt: nowIso,
    salaryText: input.livePosting.salaryText,
    detailQuality: "detail_enriched",
    summary: null,
    description,
    keySkills: verdict.keySkills,
    responsibilities: verdict.responsibilities,
    minimumQualifications: verdict.minimumQualifications,
    preferredQualifications: verdict.preferredQualifications,
    seniority: null,
    employmentType: input.livePosting.employmentType,
    department: input.livePosting.department,
    team: input.livePosting.team,
    atsProvider: input.livePosting.provider,
    requestedListingMatch: {
      same: verdict.same,
      reason: verdict.sameReason,
    },
    ...(verdict.rejection ? { searchRejection: verdict.rejection } : {}),
    listingDetailFetch: {
      attemptedAt: nowIso,
      outcome: "enriched",
      method: null,
      detail: "Verified directly from live structured ATS JSON.",
    },
  });
}

/** Asks the model to compare the two records. Null when its answer could not be read. */
async function askForVerdict(
  input: StructuredPostingVerificationInput,
  payload: unknown,
  stableLead: string,
): Promise<StructuredVerdict | null> {
  const parts = createContextParts();
  const tools = [parts.tool.definition];
  const requestChars = Math.max(
    1,
    Math.floor((input.contextWindowTokens ?? 64_000) * 3.6 * 0.8) -
      JSON.stringify(tools).length,
  );
  const messages: AgentLoopMessage[] = [
    { role: "system", content: VERIFICATION_SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify(payload) },
  ];

  try {
    while (true) {
      input.signal?.throwIfAborted();
      const modelMessages = parts.prepare(messages, requestChars);
      const opening = modelMessages[1]?.content;
      const cachedLead = opening?.startsWith(stableLead)
        ? stableLead
        : undefined;
      const sendRequest = () =>
        input.client.chatWithTools(modelMessages, tools, {
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.conversationKey
            ? { conversationKey: input.conversationKey }
            : {}),
          ...(input.onStreamEvent
            ? { onStreamEvent: input.onStreamEvent }
            : {}),
          reasoningTask: "listing_read",
          includeUsage: true,
          oneShot: true,
          stableSystem: VERIFICATION_SYSTEM_PROMPT,
          ...(cachedLead ? { stableLead: cachedLead } : {}),
          jsonSchema: STRUCTURED_VERIFICATION_JSON_SCHEMA,
        });

      const systemKey = JSON.stringify([
        input.conversationKey,
        VERIFICATION_SYSTEM_PROMPT,
      ]);
      const fullKey = cachedLead
        ? JSON.stringify([
            input.conversationKey,
            VERIFICATION_SYSTEM_PROMPT,
            cachedLead,
          ])
        : undefined;

      let reply: Awaited<ReturnType<LLMClient["chatWithTools"]>>;
      try {
        reply = await withWarmSearchCache(
          input.client,
          input.signal,
          systemKey,
          () =>
            fullKey
              ? withWarmSearchCache(
                  input.client,
                  input.signal,
                  fullKey,
                  sendRequest,
                )
              : sendRequest(),
        );
      } catch (error) {
        input.signal?.throwIfAborted();
        if (isModelInputLimit(error)) {
          parts.recover(
            Math.min(requestChars, JSON.stringify(modelMessages).length),
          );
          if (
            JSON.stringify(parts.prepare(messages, requestChars)) !==
            JSON.stringify(modelMessages)
          ) {
            continue;
          }
        }
        throw error;
      }

      input.signal?.throwIfAborted();
      if (reply.usage) input.onUsage?.(reply.usage, "listing_read");

      if (reply.toolCalls?.length) {
        messages.push({
          role: "assistant",
          content: reply.content ?? "",
          toolCalls: reply.toolCalls,
        });
        for (const call of reply.toolCalls) {
          const outcome =
            call.function.name === parts.tool.definition.function.name
              ? await parts.tool.execute(call.function.arguments, {
                  step: 0,
                  ...(input.signal ? { signal: input.signal } : {}),
                })
              : {
                  kind: "ok" as const,
                  content: `There is no tool called ${call.function.name}. Use read_context_part or return the requested JSON.`,
                };
          if (outcome.kind === "ok") {
            messages.push({
              role: "tool",
              toolCallId: call.id,
              content: outcome.content,
            });
          }
        }
        continue;
      }

      const raw = (reply.content ?? "")
        .trim()
        .replace(/^```(?:json)?\s*/iu, "")
        .replace(/```$/u, "");
      try {
        return structuredVerificationSchema.parse(JSON.parse(raw));
      } catch {
        return null;
      }
    }
  } finally {
    parts.dispose();
  }
}

/**
 * Verifies one live structured ATS posting with a single prompt-cached model
 * decision turn (zero browser tabs, zero browser tool schemas).
 *
 * Returns a schema-validated `JobPosting` when decisive, or `null` when the
 * model requests browser verification (`needsBrowserVerification: true`),
 * reports `unreadable`, or returns an unusable response (so the caller falls
 * back cleanly to the browser reader).
 */
export async function verifyStructuredAtsPosting(
  input: StructuredPostingVerificationInput,
): Promise<JobPosting | null> {
  input.signal?.throwIfAborted();
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const stablePerson = buildPersonFacts(input);
  const stableLead = JSON.stringify({ person: stablePerson, today }).slice(
    0,
    -1,
  );
  const payload = verificationPayload(stablePerson, today, input);
  const verdict = await askForVerdict(input, payload, stableLead);

  if (!verdict) return null;

  // Fall back to the live browser whenever the model explicitly asks for live
  // browser verification or reports unreadable (regardless of `same`), or when
  // an open non-rejected matching posting lacks description text.
  if (
    verdict.needsBrowserVerification ||
    verdict.rejection?.category === "unreadable" ||
    (verdict.same &&
      !verdict.rejection &&
      !input.livePosting.description.trim())
  ) {
    return null;
  }
  return verifiedPosting(input, verdict);
}
