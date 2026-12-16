import { cn } from "@renderer/lib/cn";
import { SETTINGS_MEASURE_CLASS } from "./settings-row";
import { useState, type ReactNode } from "react";
import { SETTINGS_AI_JOB_SEARCH_ANCHOR_ID } from "../../lib/job-finder-route-hrefs";
import {
  AiBehaviorPreferenceSchema,
  JOB_FINDER_SETTINGS_SECTIONS,
  type AiProfileAssistantBehavior,
  type BrowserAgentPermissions,
  type JobFinderSettings,
  type ProfileAssistantInitiative,
  type UpdateAiBehaviorInput,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  ChoiceCards,
  type ChoiceCardOption,
} from "../../components/choice-cards";
import { ToggleField } from "../../components/toggle-field";
import { useAiBehaviorSliceSave } from "./settings-ai-behavior-draft";
import { SettingsSectionSaveControl } from "./settings-section-save-control";

/**
 * How the AI talks and judges, in one place.
 *
 * The groups follow the person's own flow: the side chat, finding jobs,
 * the in-app browser. What it writes while applying lives under Applying,
 * with the send choice it belongs to, and how picky a search is gets chosen
 * per search on Find jobs. The first two change what the model is told
 * and how it talks. The in-app browser group is the only one that widens
 * what the agent may do; a new profile starts with each of its switches on
 * (Guided setup shows them too), and the person turns off any they want to
 * do themselves. Sending an application stays the send choice under
 * Applying (ADR 0012, ADR 0022), and every stretched resume line still
 * needs their confirmation (ADR 0018).
 *
 * A choice saves the moment it is picked, like every other Settings
 * switch, and the saved toast offers Undo. A Save button appears only to
 * retry a failed save.
 */

export const SETTINGS_AI_BEHAVIOR_LABEL =
  JOB_FINDER_SETTINGS_SECTIONS["ai-behavior"].label;

const initiativeOptions: readonly ChoiceCardOption<ProfileAssistantInitiative>[] =
  [
    {
      id: "answer_only",
      label: "Only what I ask",
      detail: "Answers the question. No extra suggestions.",
    },
    {
      id: "suggest",
      label: "Suggest a little",
      detail: "Does what you ask, plus one related idea.",
    },
    {
      id: "proactive",
      label: "Proactive",
      detail: "Also points out gaps and offers fixes.",
    },
  ];

// Title and one line. Each group used to carry an uppercase eyebrow that
// repeated its own title ("RESUMES" over "Resumes").
function GroupHeading(props: { title: string; description: string }) {
  return (
    <div className="grid min-w-0 gap-1">
      <h4 className="font-semibold text-(--text-headline)">{props.title}</h4>
      <p className="max-w-[70ch] text-(length:--text-description) leading-5 text-foreground-soft">
        {props.description}
      </p>
    </div>
  );
}

function ChoiceField(props: { label: string; children: ReactNode }) {
  return (
    <div className={cn("grid min-w-0 gap-1.5", SETTINGS_MEASURE_CLASS)}>
      <p className="text-(length:--text-small) font-medium text-foreground">
        {props.label}
      </p>
      {props.children}
    </div>
  );
}

export const GOOGLE_SIGN_IN_URL = "https://accounts.google.com/";

/**
 * Opens Google sign-in inside Nestor's embedded browser using the existing
 * DesktopBrowserCommand open route so the session lives in Nestor's browser.
 */
export function GoogleSignInBrowserAction() {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const openGoogleSignIn = async () => {
    const browser =
      typeof window !== "undefined" ? window.nestor?.browser : undefined;
    if (!browser?.command) {
      setNotice(
        "Nestor's browser isn't available here. Open Browser from the top bar and go to accounts.google.com.",
      );
      return;
    }
    setOpening(true);
    setNotice(null);
    try {
      await browser.command({ type: "open", url: GOOGLE_SIGN_IN_URL });
    } catch {
      setNotice(
        "Could not open Google sign-in right now. Open Browser from the top bar and go to accounts.google.com.",
      );
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <Button
        disabled={opening}
        onClick={() => void openGoogleSignIn()}
        pending={opening}
        size="sm"
        type="button"
        variant="outline"
      >
        Open Google sign-in
      </Button>
      <span className="text-(length:--text-tiny) leading-4 text-foreground-muted">
        Opens accounts.google.com in Nestor&apos;s browser.
      </span>
      {notice ? (
        <p
          className="w-full text-(length:--text-tiny) leading-4 text-(--warning-text)"
          role="status"
        >
          {notice}
        </p>
      ) : null}
    </div>
  );
}

export const browserPermissionChoices: readonly {
  key: keyof BrowserAgentPermissions;
  label: string;
  description: string;
  hint: string;
}[] = [
  {
    key: "solveCaptchas",
    label: "Solve CAPTCHAs",
    description: "Attempts the CAPTCHA checks a site puts in the way.",
    hint: "Some checks can't be solved this way. Those still come to you.",
  },
  {
    key: "signIn",
    label: "Sign in to websites",
    description: "Uses saved website logins and existing browser sign-ins.",
    hint: "The vault types saved passwords privately, and the agent can read emailed verification codes in your signed-in mailbox. If no saved login is available or a site asks for a phone or passkey check, it hands you the page and carries on.",
  },
  {
    key: "googleSignIn",
    label: "Use Google to sign in or sign up",
    description:
      "Uses an existing Google sign-in to log in or create accounts on job sites.",
    // ADR 0079: no rule picks the account by the Profile email any more.
    // Each run reads which Google accounts are signed in to this browser
    // and the agent chooses among them for the site.
    hint: "Sign in to Google in Nestor's browser first. The agent sees which Google accounts are signed in here and picks the one that fits the site, and can also read emailed verification codes from your signed-in mailbox. A password you haven't saved, a phone or passkey check, and making a new Google account still come to you.",
  },
  {
    key: "createAccounts",
    label: "Create website accounts",
    description:
      "Makes an account when a site needs one before you can search or apply.",
    hint: "The vault generates, stores, and types a private password for new accounts, and the agent can read emailed verification codes in your signed-in mailbox. Phone checks, passkeys, or email confirmations it cannot reach still come to you.",
  },
];

type AiBehaviorSlice = {
  profileAssistant: AiProfileAssistantBehavior;
  remoteCountsAsAnyLocation: boolean;
  browserPermissions: BrowserAgentPermissions;
};

function seedSlice(settings: JobFinderSettings): AiBehaviorSlice {
  const behavior = AiBehaviorPreferenceSchema.parse(settings.aiBehavior ?? {});
  return {
    profileAssistant: behavior.profileAssistant,
    remoteCountsAsAnyLocation: behavior.jobSearch.remoteCountsAsAnyLocation,
    browserPermissions: behavior.browserPermissions,
  };
}

function toInput(slice: AiBehaviorSlice): UpdateAiBehaviorInput {
  return {
    aiBehavior: {
      profileAssistant: slice.profileAssistant,
      jobSearch: {
        remoteCountsAsAnyLocation: slice.remoteCountsAsAnyLocation,
      },
      browserPermissions: slice.browserPermissions,
    },
  };
}

interface SettingsAiBehaviorSectionProps {
  onUpdateAiBehavior: (
    input: UpdateAiBehaviorInput,
    options?: { undo?: () => void },
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}

export function SettingsAiBehaviorSection({
  onUpdateAiBehavior,
  settings,
}: SettingsAiBehaviorSectionProps) {
  const { draft, edit, hasUnsavedChanges, saveState, sendTypedText } =
    useAiBehaviorSliceSave({
      settings,
      seed: seedSlice,
      toInput,
      onUpdateAiBehavior,
      anchorId: "settings-ai-behavior",
      label: SETTINGS_AI_BEHAVIOR_LABEL,
      order: 1,
      saveLabel: "Save AI behavior",
      failedMessage:
        "AI behavior was not saved. Retry before leaving this page.",
      savedMessage: "AI behavior saved.",
      undoneMessage: "AI behavior change undone.",
    });
  const editAssistant = (next: Partial<AiProfileAssistantBehavior>) =>
    edit((current) => ({
      ...current,
      profileAssistant: { ...current.profileAssistant, ...next },
    }));

  return (
    <section
      className="surface-panel-shell relative grid min-w-0 content-start gap-4 overflow-hidden rounded-(--radius-field) border border-(--surface-panel-border) px-4 py-4"
      data-testid="settings-ai-behavior"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 max-w-[72ch] flex-1 gap-1">
          <h3 className="min-w-0 font-semibold text-(--text-headline)">
            {SETTINGS_AI_BEHAVIOR_LABEL}
          </h3>
          <p className="text-(length:--text-description) leading-5 text-foreground-soft">
            How much the assistant suggests, how locations count when it
            searches, and what it may do by itself in the in-app browser.
          </p>
        </div>
        <SettingsSectionSaveControl
          hasUnsavedChanges={hasUnsavedChanges}
          onSave={() => void sendTypedText()}
          saveState={saveState}
          subject="AI behavior"
          effect="Applies from your next chat, search, application, or resume."
        />
      </div>

      {/* Groups inside a section are plain: a heading and a hairline above,
          never a box inside the section's box. */}
      <article
        className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
        data-testid="settings-ai-profile-assistant"
      >
        <GroupHeading
          title="Assistant"
          description="The assistant in the side chat."
        />
        <ChoiceField label="Suggestions">
          <ChoiceCards
            aria-label="How much the assistant suggests"
            columns={3}
            onChange={(initiative) => editAssistant({ initiative })}
            options={initiativeOptions}
            value={draft.profileAssistant.initiative}
          />
        </ChoiceField>
      </article>

      <article
        className="scroll-mt-(--settings-subnav-offset) grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4 outline-none"
        data-testid="settings-ai-job-search"
        id={SETTINGS_AI_JOB_SEARCH_ANCHOR_ID}
        tabIndex={-1}
      >
        <GroupHeading
          title="Finding jobs"
          description="How locations count when a search judges fit. You choose how picky each search is on Find jobs."
        />
        <ToggleField
          checked={draft.remoteCountsAsAnyLocation}
          description="A remote role for your country or region counts as a match for your locations, even when the office is somewhere else."
          hint="Off means a remote posting still has to fit the places and work modes you listed."
          label="Count remote jobs as any location"
          onCheckedChange={(remoteCountsAsAnyLocation) =>
            edit((current) => ({ ...current, remoteCountsAsAnyLocation }))
          }
        />
      </article>

      <article
        className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
        data-testid="settings-ai-browser"
      >
        <GroupHeading
          title="In-app browser"
          description="What the agent may do by itself in the in-app browser, in searches, applications and any other browser work. A new profile starts with all of them on; turn off any you would rather do yourself. When one is off, or a step needs something only you have, it stops and asks you. Whether an application is sent stays your choice under Applying."
        />
        <div className="grid min-w-0">
          {browserPermissionChoices.map((choice) => (
            <ToggleField
              action={
                choice.key === "googleSignIn" ? (
                  <GoogleSignInBrowserAction />
                ) : undefined
              }
              checked={draft.browserPermissions[choice.key]}
              description={choice.description}
              hint={choice.hint}
              key={choice.key}
              label={choice.label}
              onCheckedChange={(checked) =>
                edit((current) => ({
                  ...current,
                  browserPermissions: {
                    ...current.browserPermissions,
                    [choice.key]: checked,
                  },
                }))
              }
            />
          ))}
        </div>
      </article>
    </section>
  );
}
