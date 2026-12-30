/**
 * Bump the scorer version when scoring output changes. Change the fingerprint
 * revision only when its evidence inputs change: a rubric update must not
 * invalidate every stored verdict when Find jobs automatically judges jobs.
 * Search refreshes older rubrics within its existing older-job allowance.
 *
 * Revision 8 (scorer version 9): a saved location that is only an absence
 * placeholder ("Location not stated", "N/A") stopped counting as a geographic
 * constraint, so `hasLocationPreferences`, the preference facet's existence and
 * evidence line, the location requirement, and `getBroadLocationCompatibility`
 * all changed answers for those profiles. Measured against the previous build,
 * an identical placeholder-only input scored 68 before and 71 after.
 *
 * Revision 9 (scorer version 10): the assessment now records `locationReach`,
 * the listing's standing against the saved areas, so Best-match ordering can
 * keep an on-site role outside every saved area below in-area and remote roles
 * of the same title fit. Scores are unchanged; assessments written before this
 * revision carry no reach and must be recalculated to gain one.
 *
 * Revision 10 (scorer version 11): occupation, career-stage, explicit hours,
 * and travel-evidence scoring changed. Returning workspaces must not reuse a
 * version-10 score just because the profile and posting text are unchanged.
 *
 * Revision 11 (scorer version 12): US country aliases now compare as the same
 * place, and explicit occupations take precedence over a shared head noun.
 * Retire cached location conflicts and wrong-family recommendations.
 *
 * Revision 12 (scorer version 13): explicit summary language evidence and
 * customer implementation requirements now participate in assessment.
 */
// Revision 13: country codes, discipline and title-level evidence, and model
// requirement comparisons replace scores written by the previous logic.
// Revision 14 (scorer version 15): the model decides fit (ADR 0041). Rule
// scores written before are retired; a stored model verdict is kept.
// Revision 15 (version 16): country eligibility, availability and full
// listing evidence are explicit inputs; prior verdicts stay until replacement.
// Revision 16 (version 17): both model judges use the same absolute fit anchors
// and the supported Muse route samples at zero. Replace old verdicts on demand.
// Version 18: evidence points within the absolute bands. Revision 15 and 16
// hashed identical evidence; their model verdicts remain current automatically.
// Version 19: distinguish accepted alternatives from cumulative requirements.
export const MATCH_ASSESSMENT_SCORER_VERSION = 19;
