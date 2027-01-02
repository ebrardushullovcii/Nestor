import type { AgentLoopTool } from "@nestor/agent-runtime";
import { employerLocationQuoteProperty } from "./requested-listing-verification";
import type { SearchRun } from "./search-run";
import { remainingWorkProperty, deferredWorkProperty } from "./finish-search";
import {
  postingTextListProperty,
  createDataJobSchema,
  saveJobsFromData,
} from "./save-from-data";

/** Saves postings the model read from page data instead of the page. */
export function createSaveJobsFromDataTool(run: SearchRun): AgentLoopTool {
  const dataJobSchema = createDataJobSchema(run);
  return {
    definition: {
      type: "function",
      function: {
        name: "save_jobs_from_data",
        description:
          (run.isSourceCheck
            ? "Record structured posting samples from observed API JSON, feeds or other page data to verify that the site guidance supports extraction."
            : "Save listings you read from API JSON, feeds or other page data. A card or summary is read from its own URL before it is judged.") +
          " Give each listing its own URL and its published description. Say with fullPostingText whether that description is the posting's complete text. Include the published pay wording and any skills, duties, qualifications or benefits stated by the employer. For unknown company or location use 'Company not stated' or 'Location not stated'. Omit optional unknown fields. This records your decisions; it does not reread the rendered page or assess fit.",
        parameters: {
          type: "object",
          properties: {
            ...(run.config.inventoryOnly
              ? {
                  remainingWork: remainingWorkProperty,
                  deferredWork: deferredWorkProperty,
                }
              : {}),
            jobs: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  canonicalUrl: { type: "string", format: "uri" },
                  title: { type: "string", minLength: 1, pattern: "\\S" },
                  company: { type: "string", minLength: 1, pattern: "\\S" },
                  location: {
                    type: "string",
                    minLength: 1,
                    pattern: "\\S",
                    description:
                      "Where the job can be done, as a short label the person reads on the job card, such as 'Remote, Europe' or 'Berlin, hybrid'. Put field names, country counts and quoted wording in description.",
                  },
                  description: {
                    anyOf: [
                      { type: "string", minLength: 1, pattern: "\\S" },
                      {
                        type: "object",
                        description:
                          "Exact published description from a large read_page_api response. Supply the context id and a JSON Pointer such as /jobs/3/description.",
                        properties: {
                          id: { type: "string" },
                          pointer: { type: "string" },
                        },
                        required: ["id", "pointer"],
                      },
                    ],
                  },
                  fullPostingText: {
                    type: "boolean",
                    description:
                      "true when description is this posting's complete published text from the data, with its duties and requirements; false when it is a card, snippet or summary.",
                  },
                  applicationUrl: { type: ["string", "null"], format: "uri" },
                  workMode: {
                    type: "array",
                    items: {
                      type: "string",
                      enum: ["remote", "hybrid", "onsite", "flexible"],
                    },
                  },
                  sourceJobId: {
                    type: ["string", "null"],
                    minLength: 1,
                    pattern: "\\S",
                  },
                  salaryText: {
                    type: ["string", "null"],
                    minLength: 1,
                    pattern: "\\S",
                  },
                  keySkills: postingTextListProperty,
                  responsibilities: postingTextListProperty,
                  minimumQualifications: postingTextListProperty,
                  preferredQualifications: postingTextListProperty,
                  benefits: postingTextListProperty,
                  postedAt: {
                    type: ["string", "null"],
                    format: "date-time",
                    pattern: "Z$",
                    description:
                      "Explicit publication date only. Leave null for relative ages, updates, first sightings and expiry.",
                  },
                  postedAtText: {
                    type: ["string", "null"],
                    minLength: 1,
                    pattern: "\\S",
                    description:
                      "Quote the vacancy’s publication label exactly, including a relative age. Never calculate a timestamp from it.",
                  },
                  ...(!run.isPreWriterVerification
                    ? {
                        closedReason: {
                          type: "string",
                          minLength: 1,
                          pattern: "\\S",
                          description:
                            "ONLY when the posting itself is proven closed, expired, filled, or removed. Never use for an open posting that excludes the candidate by location, residence, or work authorization (use rejection with category 'place' instead), and do not pass alongside a non-closed rejection.",
                        },
                      }
                    : {}),
                  rejection: {
                    type: "object",
                    description: run.isPreWriterVerification
                      ? run.verificationRules
                      : "Hard unavailability or ineligibility observed on this posting: 'closed' ONLY when the posting itself is proven closed, expired, filled, or removed; 'place' when the posting is live/open but excludes this candidate by an explicit country, region, physical-residence, or work-authorization restriction; 'not_a_listing' for a waitlist/closed-intake/talent pool; 'person_exclusion' for an already-submitted same posting, active employer cooldown or cap, or explicit required spoken/written language above the candidate's recorded proficiency (an unlisted language is unknown, never a rejection); 'unreadable' when the live posting cannot be loaded or verified. Never use rejection solely for posting age on an open live posting.",
                    properties: {
                      category: {
                        type: "string",
                        enum: run.rejectionCategories.options,
                      },
                      reason: {
                        type: "string",
                        minLength: 1,
                        pattern: "\\S",
                      },
                      exclusionKind: {
                        type: "string",
                        enum: ["duplicate", "cooldown", "language"],
                      },
                    },
                    required: ["category", "reason"],
                  },
                  ...(run.isPreWriterVerification
                    ? {
                        employerPageLocation: {
                          ...employerLocationQuoteProperty,
                          properties: {
                            ...employerLocationQuoteProperty.properties,
                            apiUrl: {
                              type: "string",
                              description:
                                "If quoting read_page_api, give its observed endpoint URL. Otherwise the current page is used.",
                            },
                          },
                        },
                      }
                    : {}),
                  ...(run.config.requestedListing
                    ? {
                        requestedListingMatch: {
                          type: "object",
                          description:
                            "Whether this is the requested listing, however its title is worded, and why.",
                          properties: {
                            same: { type: "boolean" },
                            reason: {
                              type: "string",
                              minLength: 1,
                              pattern: "\\S",
                            },
                          },
                          required: ["same", "reason"],
                        },
                      }
                    : {}),
                },
                required: [
                  "canonicalUrl",
                  "title",
                  "company",
                  "location",
                  "description",
                  "fullPostingText",
                ],
              },
            },
          },
          required: ["jobs"],
        },
      },
    },
    execute: (raw, context) =>
      saveJobsFromData(run, raw, context, dataJobSchema),
  };
}
