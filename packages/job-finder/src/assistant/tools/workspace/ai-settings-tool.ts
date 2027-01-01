import {
  AiBehaviorPreferenceSchema,
  ApplicationAttestationKindSchema,
  CoverLetterPolicySchema,
  EligibilityConflictBehaviorSchema,
  ProfileAssistantInitiativeSchema,
  ProfileAssistantReplyStyleSchema,
  UpdateAiBehaviorInputSchema,
  WrittenAnswerLengthSchema,
} from "@nestor/contracts";
import { defineTool, json } from "../../turns/tool-kit";
import { recordSettingsChange } from "./settings-change-receipt";

export const updateAiBehaviorTool = defineTool({
  name: "update_ai_behavior",
  group: "settings",
  description:
    "Changes Settings › AI behavior and Applying writing: how much the assistant volunteers and how long it talks (aiBehavior.profileAssistant), Count remote jobs as any location (aiBehavior.jobSearch.remoteCountsAsAnyLocation: true or false), how applications are written (aiBehavior.applying), cover letters, and the resume approach (original_resume, conservative, balanced, aggressive). How picky a search is is not a setting; it is chosen on Find jobs before each search. Browser permission changes (aiBehavior.browserPermissions: signIn, googleSignIn, solveCaptchas, createAccounts) and enabling expanded representation (aiBehavior.applying.representMe) require the person's explicit request; never turn them on merely to finish another task. Passwords stay in the vault, including generated new-account logins. Browser agents can retrieve emailed verification codes; non-email MFA or a step still failing after a real attempt may need the person on the open website. Send only the fields to change; omitted fields and declaration approvals stay saved.",
  parameters: json.object({
    aiBehavior: json.object({
      profileAssistant: json.object({
        initiative: json.enumOf(ProfileAssistantInitiativeSchema.options),
        replyStyle: json.enumOf(ProfileAssistantReplyStyleSchema.options),
      }),
      jobSearch: json.object({
        remoteCountsAsAnyLocation: json.boolean(
          "Location preference only. True lets reachable remote jobs match any saved place. False requires a saved place match. Neither changes hiring or residence requirements.",
        ),
      }),
      browserPermissions: json.object({
        signIn: json.boolean(
          "Use an existing session or protected saved login when explicitly enabled.",
        ),
        googleSignIn: json.boolean(
          "Use an existing Google session for sign-in or sign-up when explicitly enabled.",
        ),
        solveCaptchas: json.boolean(
          "Attempt browser security checks when explicitly enabled.",
        ),
        createAccounts: json.boolean(
          "Create a required site account when explicitly enabled; missing consent remains with the person.",
        ),
      }),
      applying: json.object({
        representMe: json.boolean(
          'Explicit affirmative opt-in authorizing Nestor to act as the person\'s representative even on "own words / no generic AI" prompts, alongside routine form filling and enabled agreements. Default false (routine filling and enabled declarations remain active when false). Never permits falsely certifying "I did not use AI".',
        ),
        workHistoryComplete: json.boolean(
          'Settings › Applying: "My CV history is complete — answer No for unlisted employers". True tells Apply the original resume and Profile list every employer the person has worked for, so it answers No for an employer absent there instead of asking. Change only when the person asks.',
        ),
        eligibilityConflictBehavior: json.enumOf(
          EligibilityConflictBehaviorSchema.options,
          "What Apply does on explicitly selected jobs with a hard residence, work-permit, or required-language conflict when the form accepts accurate answers: ask_once (confirm once per job), always_apply (apply with real details), or skip. Does not change Daily run selection.",
        ),
        coverLetterPolicy: json.enumOf(CoverLetterPolicySchema.options),
        writtenAnswerLength: json.enumOf(WrittenAnswerLengthSchema.options),
        preApprovedDeclarations: json.array(
          json.enumOf(ApplicationAttestationKindSchema.options),
        ),
        maxApplicationsPerEmployerPerWeek: {
          type: ["integer", "null"],
          minimum: 1,
          maximum: 100,
          description:
            "Optional max applications per employer in a rolling 7-day window (1-100), or null for unlimited.",
        },
      }),
    }),
    coverLetter: json.looseObject(),
    resumeApproach: json.enumOf([
      "original_resume",
      "conservative",
      "balanced",
      "aggressive",
    ]),
  }),
  input: UpdateAiBehaviorInputSchema,
  label: () => "Changing AI behavior settings",
  effect: "local_write",
  async execute(input, context) {
    const before = await context.ports.readPersonalState();
    context.session.assertCurrent();
    await context.service.updateAiBehavior(input);
    const after = await context.ports.readPersonalState();
    const recorded = await recordSettingsChange(
      context,
      before,
      after,
      "Changed AI behavior",
    );
    context.ports.publishWorkspaceUpdate();
    return {
      summary: recorded.receiptId ? "Saved AI behavior." : "Nothing changed.",
      data: {
        receiptId: recorded.receiptId,
        aiBehavior: AiBehaviorPreferenceSchema.parse(
          after.settings.aiBehavior ?? {},
        ),
        resumeApplicationMode: after.settings.resumeApplicationMode,
        resumeApproach:
          after.settings.resumeApplicationMode === "original_resume"
            ? "original_resume"
            : after.searchPreferences.tailoringMode,
      },
      parts: recorded.parts,
    };
  },
});
