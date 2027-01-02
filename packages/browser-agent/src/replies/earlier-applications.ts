import { z } from "zod";
import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import {
  EarlierApplicationSchema,
  type EarlierApplication,
  type MailDateRange,
} from "@nestor/contracts";
import { localDay } from "./tracked-applications";

/** What Nestor knows about applications sent outside this copy of it, and where new ones go. */
export interface EarlierApplicationsInput {
  known: readonly EarlierApplication[];
  /** Days whose mail earlier checks read to the end for them. */
  mailRead: readonly MailDateRange[];
  /** Keeps what was found right away, so a stopped check loses nothing. Returns how many were new, and all that are kept now. */
  save: (
    applications: readonly EarlierApplication[],
    mailRead: readonly MailDateRange[],
  ) => { added: number; kept: readonly EarlierApplication[] };
}

/** How far back the first check looks, in days. */
const LOOK_BACK_DAYS = 365;
const DAY_MS = 86_400_000;

export const EARLIER_APPLICATIONS_PROMPT = `
Applications sent elsewhere:
- The person may also have applied from another computer, directly on employers' sites, or by email. Nestor only knows its own applications, so it would apply to those jobs again. Each application missing here can become a second application, so this list should be complete.
- After the replies and receipts, read the mail of every day in earlierApplications.daysToRead and collect each application that is not in trackedApplications: acknowledgements ("we received your application", "thank you for applying"), later replies about a role (rejection, interview, assessment) whose acknowledgement you did not see, and applications the person sent by email themselves (the Sent folder).
- Work through the days in stretches short enough to read every page of results. Search by wording in any place of the mail, for example in Gmail: after:2026/03/01 before:2026/03/08 (application OR applying OR applied OR "your interest"), also in the other languages of the person's mail. Use read_page_text when the page view does not show every row. Open the following pages of results until the last one (in Gmail the address #search/<query>/p2 is the second page). A search that says "1–50 of many" has more pages. In busy weeks take one or two days at a time.
- Call save_earlier_applications after each page, with what that page showed. It keeps them at once, so you do not need to remember them. Go through every row of the page and save it before you open the next page. Give readFrom and readTo only when you have read a stretch to its last page, with resultsShown, the number the last page ends on ("101–137 of 137" is 137). Its answer says how many applications are kept from those days, to compare with the results you saw, and lists the days still to read; continue until none are left.
- For each application give the employer's own name (not the applicant tracking system or the job board), the role as the mail names it, and the day of its first mail. When a row does not show the role, open the message to find it; use null only when the message does not name it either. Leave out applications the person only started or saved, security codes, job alerts and suggestions.`;

const SaveInputSchema = z
  .object({
    applications: z.array(EarlierApplicationSchema).default([]),
    readFrom: z.string().date().nullable().default(null),
    readTo: z.string().date().nullable().default(null),
    resultsShown: z.number().int().min(0).nullable().default(null),
  })
  .strict();

/** Ranges in order, with those that touch or overlap joined. */
function joinRanges(ranges: readonly MailDateRange[]): MailDateRange[] {
  const joined: MailDateRange[] = [];
  for (const range of [...ranges].sort((a, b) =>
    a.from.localeCompare(b.from),
  )) {
    const last = joined.at(-1);
    if (last && range.from <= shiftDay(last.to, 1)) {
      if (range.to > last.to) last.to = range.to;
    } else if (range.from <= range.to) joined.push({ ...range });
  }
  return joined;
}

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The days from `first` to `today` no range covers. Today's mail can still grow. */
function daysToRead(
  read: readonly MailDateRange[],
  first: string,
  today: string,
): MailDateRange[] {
  const gaps: MailDateRange[] = [];
  let next = first;
  for (const { from, to } of joinRanges(read)) {
    if (to < next) continue;
    if (from > next) gaps.push({ from: next, to: shiftDay(from, -1) });
    next = shiftDay(to, 1);
  }
  if (next <= today) gaps.push({ from: next, to: today });
  return gaps;
}

/** The facts and the tool a check needs to collect them. */
export function collectEarlierApplications(
  input: EarlierApplicationsInput,
  nowIso: string,
  timeZone: string,
): { facts: object; tool: AgentLoopTool } {
  const today = localDay(nowIso, timeZone) ?? nowIso.slice(0, 10);
  const first = shiftDay(today, -LOOK_BACK_DAYS);
  let read = joinRanges(input.mailRead);
  // Today is read for this check, but stays open for the next one.
  let readToday = false;
  const left = () =>
    daysToRead(read, first, readToday ? shiftDay(today, -1) : today);
  return {
    facts: {
      daysToRead: left(),
      knownColumns: ["employer", "role", "sentOn"],
      known: input.known.map(({ company, title, appliedOn }) => [
        company,
        title,
        appliedOn,
      ]),
    },
    tool: {
      definition: {
        type: "function",
        function: {
          name: "save_earlier_applications",
          description:
            "Keep applications the mail shows were sent outside Nestor. Call it after each page of results. Applications already kept are counted once. Returns the days whose mail is still to read.",
          parameters: {
            type: "object",
            properties: {
              applications: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    company: { type: "string", minLength: 1, pattern: "\\S" },
                    title: {
                      type: ["string", "null"],
                      description: "The role as the mail names it, or null.",
                    },
                    appliedOn: {
                      type: "string",
                      description: "Day of its first mail, YYYY-MM-DD.",
                    },
                  },
                  required: ["company", "title", "appliedOn"],
                  additionalProperties: false,
                },
              },
              readFrom: {
                type: ["string", "null"],
                description:
                  "First day (YYYY-MM-DD) of a stretch you have now read to its last page of results, or null while pages are left.",
              },
              readTo: {
                type: ["string", "null"],
                description: "Last day of that stretch, or null.",
              },
              resultsShown: {
                type: ["integer", "null"],
                description:
                  "How many search results that stretch had in all pages together, or null.",
              },
            },
            required: ["applications"],
            additionalProperties: false,
          },
        },
      },
      execute: async (raw) => {
        const parsed = await SaveInputSchema.safeParseAsync(
          parseToolArguments(raw),
        );
        if (!parsed.success)
          return {
            kind: "ok",
            status: "failed",
            content: `save_earlier_applications contract: ${parsed.error.message}`,
          };
        const { applications, readFrom, readTo, resultsShown } = parsed.data;
        if (readFrom && readTo) {
          if (readTo >= today) readToday = true;
          const to = readTo >= today ? shiftDay(today, -1) : readTo;
          read = joinRanges([...read, { from: readFrom, to }]);
        }
        const { added, kept } = input.save(
          applications.map(withoutContacts),
          read,
        );
        return {
          kind: "ok",
          content: JSON.stringify({
            added,
            ...(readFrom && readTo
              ? {
                  stretch: {
                    from: readFrom,
                    to: readTo,
                    resultsShown,
                    applicationsKept: kept.filter(
                      ({ appliedOn }) =>
                        readFrom <= appliedOn && appliedOn <= readTo,
                    ).length,
                  },
                }
              : {}),
            daysToRead: left(),
          }),
        };
      },
    },
  };
}

/** A name can carry an address or a link from the mail's row; neither is kept. */
function withoutContacts(entry: EarlierApplication): EarlierApplication {
  const clean = (text: string) =>
    text
      .replace(/\bhttps?:\/\/\S+|\S+@\S+\.\S+/giu, " ")
      .replace(/\s+/gu, " ")
      .trim();
  return {
    company: clean(entry.company) || "Unknown employer",
    title: (entry.title && clean(entry.title)) || null,
    appliedOn: entry.appliedOn,
  };
}
