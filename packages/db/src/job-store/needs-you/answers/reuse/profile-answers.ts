import {
  PROFILE_ANSWER_TARGETS,
  cleanFormQuestionPrompt,
  type ProfileAnswerTarget,
  type ProfileFields,
} from "@nestor/contracts";
import { createProfileStore } from "../../../profile/profile-store";
import type { JobStore } from "../../../shared/store";
import type { Task } from "../../cards/task";
import { sanitizePromptForCompanies } from "../../employers/employer-prompts";
import { taskLinkedCompanies } from "../../cards/card-queries";
import {
  type NeedsYouBulkDeps,
  STANDING_FACTS,
} from "../../workbench/workbench-context";
import type { Journal } from "../../workbench/journal";
export function createProfileAnswers(context: {
  store: JobStore;
  deps: NeedsYouBulkDeps;
}) {
  const { store, deps } = context;

  /** Writes the answer to the typed Profile field, or adds it as a standing fact. */
  function saveToProfile(
    entry: Journal,
    lead: Task,
    answer: string,
    target: ProfileAnswerTarget | undefined,
  ) {
    entry.capture("profile", { id: 1 });
    const profile = createProfileStore(store);
    const kind = target ? PROFILE_ANSWER_TARGETS[target].value : "list";
    if (target && kind !== "list") {
      let value: string | number | boolean;
      if (kind === "boolean") {
        const lower = answer.trim().toLowerCase();
        if (lower !== "yes" && lower !== "no")
          throw new Error(
            `${PROFILE_ANSWER_TARGETS[target].label} takes Yes or No.`,
          );
        value = lower === "yes";
      } else if (kind === "number") {
        value = Number(answer);
        if (!Number.isInteger(value) || value < 0)
          throw new Error(
            `${PROFILE_ANSWER_TARGETS[target].label} takes a whole number.`,
          );
      } else value = answer;
      profile.patch({ fields: { [target]: value } as ProfileFields });
      return;
    }
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const linkedCompanies =
      taskLinkedCompanies(store, [lead.id]).get(lead.id) ?? [];
    const safeLeadPrompt = sanitizePromptForCompanies(
      lead.prompt,
      linkedCompanies,
      [],
    );
    const baseQuestion =
      cleanFormQuestionPrompt(safeLeadPrompt) || safeLeadPrompt;
    const country =
      deps.toTask(lead).askReason?.eligibilityContext?.country || lead.country;
    const question =
      country && !baseQuestion.includes(`(${country})`)
        ? `${baseQuestion} (${country})`
        : baseQuestion;
    let shown = answer;
    if (deps.inputOf(lead) === "multi_choice")
      try {
        shown = (JSON.parse(answer) as string[]).join(", ");
      } catch {
        /* Stored as given. */
      }
    const fact = `${question}: ${shown}`;
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    // One line per question: a newer answer replaces the older one.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter((line) => !line.startsWith(`${question}: `)),
          fact,
        ],
      },
    });
  }

  /**
   * Keeps an answer the asking model never labeled as the person's everywhere
   * as a Profile fact that names where it was given: the employer, the roles,
   * the question's own words and choices. Each later form's model reads it and
   * decides whether it is equally true there; no code reuses it elsewhere.
   */
  function saveEmployerFact(
    entry: Journal,
    lead: Task,
    answer: string,
    roles: readonly { company: string; title: string }[],
  ) {
    const company = roles[0]?.company.trim();
    if (!company) return;
    entry.capture("profile", { id: 1 });
    entry.captureWhere(
      "profile_items",
      "scope = 'profile' AND owner = '1' AND field = ?",
      [STANDING_FACTS],
    );
    const question = cleanFormQuestionPrompt(lead.prompt) || lead.prompt;
    const titles = [...new Set(roles.map((role) => role.title.trim()))]
      .filter(Boolean)
      .join("; ");
    const where = `Asked by ${company}${titles ? ` for ${titles}` : ""}: "${question}"`;
    const options = JSON.parse(lead.options_json) as string[];
    let shown = answer;
    if (deps.inputOf(lead) === "multi_choice")
      try {
        shown = (JSON.parse(answer) as string[]).join(", ");
      } catch {
        /* Stored as given. */
      }
    const fact = `${where}${options.length ? ` (choices: ${options.join(" | ")})` : ""} — answered: ${shown}`;
    const profile = createProfileStore(store);
    const facts = profile.read().applicationFacts?.standingFacts ?? [];
    // One line per question and employer: a newer answer replaces the older.
    profile.patch({
      lists: {
        [STANDING_FACTS]: [
          ...facts.filter((line) => !line.startsWith(where)),
          fact,
        ],
      },
    });
  }
  return { saveToProfile, saveEmployerFact };
}
