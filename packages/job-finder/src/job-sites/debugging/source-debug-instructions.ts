import type {
  JobDiscoveryTarget,
  SourceDebugPhase,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import type { ResolvedDiscoveryAdapter } from "../../shared/workspace-defaults";
import { splitCustomDiscoveryInstructions } from "../instructions/source-instruction-filtering";
import { buildInstructionGuidance } from "../instructions/source-instruction-versions";
import type { buildSourceDebugPhasePacket } from "./workspace-source-debug-helpers";

export function composeSourceDebugInstructions({
  target,
  adapter,
  phase,
  instructionArtifact,
  phasePacket,
}: {
  target: JobDiscoveryTarget;
  adapter: ResolvedDiscoveryAdapter;
  phase: SourceDebugPhase;
  instructionArtifact: SourceInstructionArtifact | null;
  phasePacket: ReturnType<typeof buildSourceDebugPhasePacket>;
}): string[] {
  const phaseInstructionsByPhase: Record<SourceDebugPhase, string[]> = {
    access_auth_probe: [
      "Determine whether the site can be accessed normally or whether login, consent, or a manual prerequisite blocks progress.",
      "Do not guess credentials or attempt to bypass protected flows.",
    ],
    site_structure_mapping: [
      "Favor finding the main jobs landing page, results list, and detail path over collecting a large set of postings.",
      "If the starting page already lists jobs directly, treat that landing page as a valid jobs surface before assuming a separate jobs route is required.",
      "If the starting page is more general than a jobs page, first look for visible jobs, careers, openings, vacancies, or show-all entry paths.",
      "Inspect the first visible landing surface for top-of-page controls before using extracted jobs as proof of the best route.",
      "Record stable route patterns and navigation anchors.",
      "On jobs hubs that open on recommendation modules first, follow a reusable Show all or collection route before deciding the landing page is the best entry path.",
      "If the homepage or jobs route exposes recommendation rows, curated collections, or show-all links, check whether they lead to a reusable list path and record the best one.",
      "Before finishing, capture the best repeatable entry path to the jobs list, especially if it is not the homepage.",
    ],
    search_filter_probe: [
      "Prefer actions that change the result set in observable ways.",
      "Inspect the visible controls on the current landing surface before using extracted jobs as evidence that no search/filter UI exists.",
      "If the visible search or filter controls are likely above the current scroll position, return to the top of the page and probe them before concluding they are missing.",
      "Explicitly test the obvious search box and the first visible location, industry, category, or work-mode filters when they are present.",
      "On jobs landing pages that start with recommendation cards, follow Show all or a reusable collection first if that reveals the fuller search/filter surface.",
      "Prefer visible search boxes, buttons, chips, dropdowns, and filter bars over inventing URL parameter recipes. Only keep a direct URL pattern if the visible UI is blocked or genuinely less reliable.",
      "If the jobs page exposes recommendation chips, curated collections, or show-all links, test whether they open reusable preselected result lists.",
      "Record which search inputs, recommendation routes, filters, pagination controls, or infinite-scroll behaviors appear reliable.",
      "If a filter is hidden, locale-specific, resets unexpectedly, or appears not to affect results, record that as a site-specific gotcha.",
      "If a visible control looks promising but does not change jobs, say that explicitly instead of omitting it.",
      "Before finishing, either prove one reliable search/filter control or state clearly that no reliable control could be confirmed after trying alternatives.",
    ],
    job_detail_validation: [
      "Open multiple job detail pages and confirm stable identity hints before trusting extraction.",
      "Prefer canonical URLs over transient result-card state.",
      "Record whether job cards open inline, in-place, in a new page, or require a second click to reach the canonical detail view.",
    ],
    apply_path_validation: [
      "Focus on whether the source exposes an inline apply button, external apply link, or no usable apply path.",
      "Do not submit an application; only capture safe apply-entry guidance and blockers.",
      "If apply requires a specific button, modal, or redirect pattern, record that exact entry behavior.",
    ],
    replay_verification: [
      "Follow the draft guidance to the listings. Use extract_jobs to record structured posting samples, or use save_jobs_from_data for postings in observed API data.",
      "Open a posting detail page before calling finish. If extraction or the detail path fails, explain what you reached and which step failed.",
    ],
  };

  return uniqueStrings([
    ...adapter.siteInstructions,
    ...buildInstructionGuidance(instructionArtifact),
    ...phaseInstructionsByPhase[phase],
    ...splitCustomDiscoveryInstructions(target.customInstructions),
    ...phasePacket.knownFacts.map((fact) => `Known fact: ${fact}`),
  ]);
}
